// Credential discovery (spec section 6): config, env, glab, stored. Tokens are returned, never logged.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "../git";
import type { HostSettings } from "../config";

export type Method = "env" | "glab" | "token" | "oauth";
export interface Credential { method: Method; token: string; source: string }

export class TokenStore {
  constructor(private dir: string) {}
  private file() { return join(this.dir, "credentials.json"); }
  private all(): Record<string, { method: Method; token: string; refresh?: string; expiresAt?: number }> {
    try { return JSON.parse(readFileSync(this.file(), "utf8")); } catch { return {}; }
  }
  get(host: string) { return this.all()[host.toLowerCase()]; }
  set(host: string, v: { method: Method; token: string; refresh?: string; expiresAt?: number }) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 }); try { chmodSync(this.dir, 0o700); } catch {}
    const a = this.all(); a[host.toLowerCase()] = v;
    writeFileSync(this.file(), JSON.stringify(a), { mode: 0o600 }); try { chmodSync(this.file(), 0o600); } catch {}
  }
  remove(host: string) {
    const a = this.all(); delete a[host.toLowerCase()];
    if (Object.keys(a).length) writeFileSync(this.file(), JSON.stringify(a), { mode: 0o600 }); else if (existsSync(this.file())) unlinkSync(this.file());
  }
}

/** Ask the glab CLI rather than parsing its files (works with keyring-backed storage). */
export async function glabToken(host: string, exec: Exec): Promise<string | undefined> {
  const r = await exec("glab", ["config", "get", "token", "--host", host]);
  const t = r.stdout.trim();
  return r.code === 0 && t && !/\s/.test(t) ? t : undefined;
}

export async function resolveCredential(host: string, settings: HostSettings | undefined, deps: { env: Record<string, string | undefined>; exec: Exec; store: TokenStore }): Promise<Credential | undefined> {
  const order: Method[] = settings?.auth ? [settings.auth === "token" ? "token" : settings.auth] : [];
  const tryEnv = () => { const t = deps.env.OPENCODE_AUTOFIX_GITLAB_TOKEN || deps.env.GITLAB_TOKEN; return t ? { method: "env" as const, token: t, source: deps.env.OPENCODE_AUTOFIX_GITLAB_TOKEN ? "OPENCODE_AUTOFIX_GITLAB_TOKEN" : "GITLAB_TOKEN" } : undefined; };
  const tryStored = (m?: Method) => { const s = deps.store.get(host); return s && (!m || s.method === m) ? { method: s.method, token: s.token, source: "stored" } : undefined; };
  const tryGlab = async () => { const t = await glabToken(host, deps.exec); return t ? { method: "glab" as const, token: t, source: "glab" } : undefined; };
  // An explicit method in the host config wins, then the default order env, glab, stored.
  if (order[0] === "glab") { const g = await tryGlab(); if (g) return g; }
  if (order[0] === "token" || order[0] === "oauth") { const s = tryStored(order[0] === "oauth" ? "oauth" : undefined); if (s) return s; }
  return tryEnv() ?? (await tryGlab()) ?? tryStored();
}
