// Small HTTP layer: timeouts, abort, Retry-After, single-flight 401 refresh, redacted errors.
import { redact } from "./core/redact";

export class HttpError extends Error {
  constructor(public status: number, message: string, public retryAfterSeconds?: number) { super(message); }
}
export interface TlsOptions { caFile?: string; insecureSkipTlsVerify?: boolean }
/** fetch() options for a private CA or disabled verification; NODE_EXTRA_CA_CERTS is honored when no caFile is set. Shared by the API client and OAuth. */
export function tlsInit(t: TlsOptions | undefined, env: Record<string, string | undefined> = process.env): { tls?: Record<string, unknown> } {
  if (t?.insecureSkipTlsVerify) return { tls: { rejectUnauthorized: false } };
  const ca = t?.caFile ?? env.NODE_EXTRA_CA_CERTS;
  return ca ? { tls: { ca: [require("node:fs").readFileSync(ca, "utf8")] } } : {};
}
export interface HttpOptions {
  baseUrl: string;
  getToken: () => Promise<string | undefined>;
  refresh?: () => Promise<string | undefined>;
  timeoutMs?: number;
  caFile?: string;
  insecureSkipTlsVerify?: boolean;
  log?: (level: "warn" | "debug", msg: string) => void;
  signal?: AbortSignal;
}

export class Http {
  private refreshing?: Promise<string | undefined>;
  private latest?: string; // most recent refreshed token
  private seen = new Set<string>(); // every token this client used, so output shown to the model can be scrubbed of the exact values
  constructor(private o: HttpOptions) {}

  /** Remove the tokens this client used (and anything that looks like a credential) from text that is shown to the model or logged. */
  redactText(text: string): string { return redact(text, [...this.seen]); }

  async request(method: string, path: string, opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown; text?: boolean; headers?: Record<string, string> } = {}): Promise<{ data: any; headers: Headers }> {
    let token = this.latest ?? (await this.o.getToken());
    if (token) this.seen.add(token);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.once(method, path, opts, token);
      if (res.status === 401 && attempt === 0 && this.o.refresh) {
        // Another request may already have refreshed while this one was in flight: reuse that token.
        if (this.latest && this.latest !== token) { token = this.latest; continue; }
        this.refreshing ??= this.o.refresh().finally(() => { this.refreshing = undefined; });
        const fresh = await this.refreshing;
        if (fresh && fresh !== token) { this.latest = fresh; token = fresh; this.seen.add(fresh); continue; }
      }
      if (!res.ok) {
        const ra = Number(res.headers.get("retry-after"));
        const body = redact((await res.text()).slice(0, 300), token ? [token] : []);
        throw new HttpError(res.status, `${method} ${path} -> ${res.status} ${body}`, Number.isFinite(ra) && ra > 0 ? ra : undefined);
      }
      const data = opts.text ? await res.text() : res.status === 204 ? undefined : await res.json();
      return { data, headers: res.headers };
    }
    throw new HttpError(401, `${method} ${path} -> 401 after refresh`);
  }

  private async once(method: string, path: string, opts: { query?: Record<string, any>; body?: unknown; headers?: Record<string, string> }, token?: string) {
    const url = new URL(this.o.baseUrl.replace(/\/+$/, "") + "/api/v4" + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: "application/json", ...opts.headers };
    if (token) headers["authorization"] = `Bearer ${token}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 20_000);
    const onAbort = () => ctl.abort();
    this.o.signal?.addEventListener("abort", onAbort);
    try {
      const init: any = { method, headers, signal: ctl.signal, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) };
      if (this.o.insecureSkipTlsVerify) { init.tls = { rejectUnauthorized: false }; this.o.log?.("warn", `TLS verification disabled for ${url.host}`); }
      else if (this.o.caFile) init.tls = { ca: [require("node:fs").readFileSync(this.o.caFile, "utf8")] };
      return await fetch(url, init);
    } catch (e: any) {
      throw new HttpError(0, redact(`${method} ${path} failed: ${e?.name === "AbortError" ? "timeout or cancelled" : e?.message ?? e}`, token ? [token] : []));
    } finally { clearTimeout(timer); this.o.signal?.removeEventListener("abort", onAbort); }
  }

  /** Follows `x-next-page` pagination. */
  async paginate(path: string, query: Record<string, string | number | boolean | undefined> = {}, maxPages = 20): Promise<any[]> {
    const out: any[] = [];
    let page = 1;
    while (page && page <= maxPages) {
      const { data, headers } = await this.request("GET", path, { query: { per_page: 100, ...query, page } });
      out.push(...data);
      const next = Number(headers.get("x-next-page"));
      page = next > 0 ? next : 0;
    }
    return out;
  }
}
