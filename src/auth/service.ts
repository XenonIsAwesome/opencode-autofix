// Login, status and logout (spec section 6). Used by the slash commands and by the terminal CLI.
import type { Config, HostSettings } from "../config";
import type { Exec } from "../git";
import { Http } from "../http";
import { resolveCredential, TokenStore, glabToken } from "./credentials";
import { authorizeUrl, deviceStart, devicePoll, exchangeCode, loopbackListener, pkcePair, refreshTokens } from "./oauth";
import { verifyCredential, type Verification } from "./verify";
import { randomBytes } from "node:crypto";

export interface AuthDeps { env: Record<string, string | undefined>; exec: Exec; store: TokenStore; getConfig: () => Config }
const settingsFor = (c: Config, host: string): HostSettings | undefined => c.hosts[host.toLowerCase()];
const baseFor = (c: Config, host: string) => settingsFor(c, host)?.baseUrl ?? `https://${host}`;
const tlsFor = (c: Config, host: string) => { const s = settingsFor(c, host); return { caFile: s?.caFile, insecureSkipTlsVerify: s?.insecureSkipTlsVerify }; };
const httpFor = (c: Config, host: string, token: string) => { const s = settingsFor(c, host); return new Http({ baseUrl: baseFor(c, host), getToken: async () => token, caFile: s?.caFile, insecureSkipTlsVerify: s?.insecureSkipTlsVerify }); };

/** Which credential sources already work for this host (env variable, glab, stored token), for the status and the login wizard. */
export async function workingMethods(host: string, d: AuthDeps): Promise<string> {
  const env = d.env.OPENCODE_AUTOFIX_GITLAB_TOKEN ? "OPENCODE_AUTOFIX_GITLAB_TOKEN" : d.env.GITLAB_TOKEN ? "GITLAB_TOKEN" : undefined;
  const glab = await glabToken(host, d.exec);
  const stored = d.store.get(host);
  return `methods that work: ${[env && `env (${env})`, glab && "glab", stored && `stored ${stored.method}`].filter(Boolean).join(", ") || "none"}`;
}

export async function authStatus(host: string, d: AuthDeps, projectPath?: string): Promise<string> {
  const cfg = d.getConfig();
  const lines = [`host: ${host} (${baseFor(cfg, host)})`];
  const stored = d.store.get(host);
  lines.push(await workingMethods(host, d));
  if (stored?.expiresAt) lines.push(`stored ${stored.method} token expires: ${new Date(stored.expiresAt).toISOString()}${stored.refresh ? " (refreshed automatically)" : ""}`);
  const cred = await resolveCredential(host, settingsFor(cfg, host), d);
  if (!cred) { lines.push("not authenticated. Run `opencode-autofix login " + host + "` in a terminal, or set OPENCODE_AUTOFIX_GITLAB_TOKEN, or run `glab auth login`."); return lines.join("\n"); }
  const v = await verifyCredential(httpFor(cfg, host, cred.token), projectPath);
  lines.push(`using: ${cred.method} (${cred.source})`, v.user ? `user: ${v.user}` : "user: unknown", v.scopes ? `scopes: ${v.scopes.join(", ")}` : "scopes: unknown (OAuth tokens and old versions do not report them)", v.expiresAt ? `expires: ${v.expiresAt}` : "expires: never or unknown", ...v.problems.map((p) => `problem: ${p}`));
  return lines.join("\n");
}

export async function loginToken(host: string, token: string, d: AuthDeps, projectPath?: string): Promise<Verification> {
  const v = await verifyCredential(httpFor(d.getConfig(), host, token), projectPath);
  if (v.user) d.store.set(host, { method: "token", token }); // stored even with warnings (for example no project given); the caller shows the problems
  return v;
}

/** OAuth with PKCE on a loopback redirect. `show` prints the URL (never the token). Device flow is used when `device` is set. */
export async function loginOAuth(host: string, d: AuthDeps, show: (msg: string) => void, opts: { device?: boolean; clientId?: string; projectPath?: string } = {}): Promise<Verification> {
  const cfg = d.getConfig(); const base = baseFor(cfg, host);
  const clientId = opts.clientId ?? settingsFor(cfg, host)?.oauthClientId;
  if (!clientId) throw new Error(`No OAuth client ID for ${host}. Register a public application with scope "api" (see docs/AUTH.md) and set hosts.${host}.oauthClientId.`);
  let tokens: Awaited<ReturnType<typeof exchangeCode>>;
  if (opts.device) {
    const tls = tlsFor(cfg, host);
    const dv = await deviceStart(base, clientId, tls);
    show(`Open ${dv.verification_uri_complete ?? dv.verification_uri} and enter the code ${dv.user_code}.`);
    tokens = await devicePoll(base, clientId, dv.device_code, dv.interval, undefined, undefined, tls);
  } else {
    const { verifier, challenge } = pkcePair(); const state = randomBytes(16).toString("hex");
    const l = await loopbackListener(state);
    const redirect = `http://127.0.0.1:${l.port}/callback`;
    show(`Open this URL in a browser on this machine to authorize:\n${authorizeUrl(base, clientId, redirect, challenge, state)}\n(the redirect URI ${redirect} must be allowed for the application)`);
    tokens = await exchangeCode(base, clientId, await l.code, verifier, redirect, tlsFor(cfg, host));
  }
  const v = await verifyCredential(httpFor(cfg, host, tokens.access), opts.projectPath); // also checks that the user can push and comment on the project
  if (v.user) d.store.set(host, { method: "oauth", token: tokens.access, refresh: tokens.refresh, expiresAt: tokens.expiresAt });
  return v;
}

/** Called on a 401: refresh a stored OAuth token. Returns the new access token or undefined. */
export async function refreshStored(host: string, d: AuthDeps): Promise<string | undefined> {
  const s = d.store.get(host); const clientId = settingsFor(d.getConfig(), host)?.oauthClientId;
  if (!s || s.method !== "oauth" || !s.refresh || !clientId) return undefined;
  const t = await refreshTokens(baseFor(d.getConfig(), host), clientId, s.refresh, tlsFor(d.getConfig(), host));
  d.store.set(host, { method: "oauth", token: t.access, refresh: t.refresh, expiresAt: t.expiresAt });
  return t.access;
}
export const logout = (host: string, d: AuthDeps) => d.store.remove(host);
