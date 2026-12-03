// OAuth for GitLab (spec section 6): authorization code with PKCE on a loopback redirect, and the device flow.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { tlsInit, type TlsOptions } from "../http";

export const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const pkcePair = () => { const verifier = b64url(randomBytes(48)); return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) }; };

export interface Tokens { access: string; refresh?: string; expiresAt?: number }
const post = async (base: string, path: string, params: Record<string, string>, tls?: TlsOptions) => {
  // Same TLS settings as the API client: a private CA (caFile or NODE_EXTRA_CA_CERTS) must work for the token exchange too.
  const r = await fetch(base.replace(/\/+$/, "") + path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(params), ...tlsInit(tls) } as RequestInit);
  const j: any = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
};
const toTokens = (j: any, now = Date.now()): Tokens => ({ access: j.access_token, refresh: j.refresh_token, expiresAt: j.expires_in ? now + (j.created_at ? 0 : 0) + Number(j.expires_in) * 1000 : undefined });

export function authorizeUrl(base: string, clientId: string, redirectUri: string, challenge: string, state: string) {
  const u = new URL(base.replace(/\/+$/, "") + "/oauth/authorize");
  for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", state, scope: "api", code_challenge: challenge, code_challenge_method: "S256" })) u.searchParams.set(k, v);
  return u.toString();
}
export async function exchangeCode(base: string, clientId: string, code: string, verifier: string, redirectUri: string, tls?: TlsOptions): Promise<Tokens> {
  const r = await post(base, "/oauth/token", { client_id: clientId, code, grant_type: "authorization_code", redirect_uri: redirectUri, code_verifier: verifier }, tls);
  if (!r.ok) throw new Error(`token exchange failed: ${r.status} ${r.j.error_description ?? r.j.error ?? ""}`);
  return toTokens(r.j);
}
export async function refreshTokens(base: string, clientId: string, refresh: string, tls?: TlsOptions): Promise<Tokens> {
  const r = await post(base, "/oauth/token", { client_id: clientId, refresh_token: refresh, grant_type: "refresh_token" }, tls);
  if (!r.ok) throw new Error(`token refresh failed: ${r.status} ${r.j.error_description ?? r.j.error ?? ""}`);
  return { ...toTokens(r.j), refresh: r.j.refresh_token ?? refresh };
}

/** Loopback redirect on a free port. Resolves with the authorization code once the browser comes back. */
export function loopbackListener(expectedState: string, timeoutMs = 5 * 60_000) {
  return new Promise<{ port: number; code: Promise<string>; close: () => void }>((resolve) => {
    let done!: (c: string) => void, fail!: (e: Error) => void;
    const code = new Promise<string>((res, rej) => { done = res; fail = rej; });
    const server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname !== "/callback") { res.writeHead(404).end(); return; }
      // A request with the wrong state is ignored (it must not be able to abort the login); only the right state can finish or fail it.
      const stateOk = u.searchParams.get("state") === expectedState;
      const code = stateOk ? u.searchParams.get("code") : null;
      res.writeHead(code ? 200 : 400, { "content-type": "text/plain" }).end(code ? "opencode-autofix: login complete. You can close this tab." : "opencode-autofix: login failed.");
      if (code) done(code); else if (stateOk) fail(new Error(u.searchParams.get("error_description") ?? "authorization was denied"));
    });
    const timer = setTimeout(() => fail(new Error("timed out waiting for the browser")), timeoutMs);
    server.listen(0, "127.0.0.1", () => resolve({ port: (server.address() as any).port, code: code.finally(() => { clearTimeout(timer); server.close(); }), close: () => { clearTimeout(timer); server.close(); } }));
  });
}

/** Device authorization grant (GitLab 17.9+, to verify per version). */
export async function deviceStart(base: string, clientId: string, tls?: TlsOptions) {
  const r = await post(base, "/oauth/authorize_device", { client_id: clientId, scope: "api" }, tls);
  if (!r.ok) throw new Error(`device flow not available: ${r.status} ${r.j.error_description ?? r.j.error ?? ""}`);
  return r.j as { device_code: string; user_code: string; verification_uri: string; verification_uri_complete?: string; expires_in: number; interval: number };
}
export async function devicePoll(base: string, clientId: string, deviceCode: string, intervalSec: number, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)), maxMs = 10 * 60_000, tls?: TlsOptions): Promise<Tokens> {
  let wait = Math.max(intervalSec, 1) * 1000; const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await sleep(wait);
    const r = await post(base, "/oauth/token", { client_id: clientId, device_code: deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }, tls);
    if (r.ok) return toTokens(r.j);
    if (r.j.error === "slow_down") wait += 5000;
    else if (r.j.error !== "authorization_pending") throw new Error(`device flow failed: ${r.j.error_description ?? r.j.error}`);
  }
  throw new Error("device flow timed out");
}
