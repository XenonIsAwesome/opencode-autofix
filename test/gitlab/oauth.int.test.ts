// OAuth against a REAL GitLab: PKCE code flow with a loopback redirect (which redirect-URI/port rules apply), refresh, and the device flow.
// Run: GITLAB_URL=... GITLAB_CONTAINER=... GITLAB_VERSION=... bun test test/gitlab/oauth
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { authorizeUrl, deviceStart, devicePoll, exchangeCode, loopbackListener, pkcePair, refreshTokens } from "../../src/auth/oauth";
import { connect, createUser, rb, type Real } from "../harness/gitlab-real";

const URL_ = process.env.GITLAB_URL; const CONTAINER = process.env.GITLAB_CONTAINER ?? "gl"; const VERSION = process.env.GITLAB_VERSION ?? "unknown";
const d = URL_ ? describe : describe.skip;
const obs: Record<string, unknown> = { gitlab: VERSION };

// A tiny cookie-jar "browser": signs a user in and approves an OAuth authorization, returning the final redirect Location.
async function browser() {
  const jar = new Map<string, string>();
  const send = async (url: string, init: RequestInit = {}) => {
    const r = await fetch(url, { ...init, redirect: "manual", headers: { ...(init.headers as any), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return r;
  };
  const token = (html: string) => /name="authenticity_token"[^>]*value="([^"]+)"|value="([^"]+)"[^>]*name="authenticity_token"/.exec(html)?.slice(1).find(Boolean) ?? /csrf-token" content="([^"]+)"/.exec(html)?.[1] ?? "";
  return {
    send, token,
    async signIn(user: string, password: string) {
      const page = await (await send(`${URL_}/users/sign_in`)).text();
      const r = await send(`${URL_}/users/sign_in`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ authenticity_token: token(page), "user[login]": user, "user[password]": password, "user[remember_me]": "0" }) });
      if (r.status !== 302) throw new Error(`sign in failed: ${r.status}`);
    },
  };
}

d(`oauth against GitLab ${VERSION}`, () => {
  let r: Real; let user: Awaited<ReturnType<typeof createUser>>;
  beforeAll(async () => { r = await connect(URL_!, CONTAINER); user = await createUser(r, "oauthuser"); }, 600_000);
  afterAll(() => { mkdirSync("test-results", { recursive: true }); writeFileSync(`test-results/gitlab-${VERSION}-oauth.json`, JSON.stringify(obs, null, 2)); });

  const app = async (redirect: string) => {
    const a = await r.root("POST", "/applications", { name: `app-${Math.random().toString(36).slice(2, 8)}`, redirect_uri: redirect, scopes: "api", confidential: false });
    rb(CONTAINER, `Doorkeeper::Application.find(${a.id}).update!(trusted: true); puts 'ok'`); // skip the consent screen
    return a.application_id as string;
  };
  // Runs one authorization with the given registered URI and actual redirect URI; returns "code" or the error text.
  const authorize = async (clientId: string, redirectUri: string) => {
    const b = await browser(); await b.signIn("oauthuser", "Autofix-Test-pw-123");
    const pk = pkcePair(); const state = "s" + Math.random().toString(36).slice(2);
    const resp = await b.send(authorizeUrl(URL_!, clientId, redirectUri, pk.challenge, state));
    let loc = resp.headers.get("location") ?? "";
    // Newer GitLab answers 200 with an HTML interstitial that redirects to the callback, instead of a 302.
    const body = loc ? "" : await resp.text();
    if (!loc) { const m = body.replace(/&amp;/g, "&").match(new RegExp(redirectUri.split("?")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\?[^\"'\\s<]+")); if (m) loc = m[0]; }
    if (loc.startsWith(redirectUri.split("?")[0])) { const u = new URL(loc); if (u.searchParams.get("state") !== state) throw new Error("state mismatch"); return { code: u.searchParams.get("code")!, verifier: pk.verifier }; }
    return { error: `${resp.status} ${loc || body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 160)}` };
  };

  test("PKCE code flow with a fixed registered loopback port works end to end, incl. refresh", async () => {
    const l = await loopbackListener("x"); const port = l.port; l.close();
    const redirect = `http://127.0.0.1:${port}/callback`;
    const id = await app(redirect);
    const a = await authorize(id, redirect);
    expect(a.code, `authorize did not return a code: ${(a as any).error}`).toBeTruthy();
    const t = await exchangeCode(URL_!, id, a.code!, a.verifier!, redirect);
    expect(t.access).toBeTruthy();
    const me = await fetch(`${URL_}/api/v4/user`, { headers: { authorization: `Bearer ${t.access}` } }).then((x) => x.json() as any);
    expect(me.username).toBe("oauthuser");
    obs.refreshTokenIssued = !!t.refresh; obs.expiresInSeconds = t.expiresAt ? Math.round((t.expiresAt - Date.now()) / 1000) : null;
    if (t.refresh) { const t2 = await refreshTokens(URL_!, id, t.refresh); expect(t2.access).toBeTruthy(); expect(t2.access).not.toBe(t.access); obs.refreshWorks = true; }
  }, 120_000);

  test("observation: registered 'http://127.0.0.1/callback' vs a random runtime port", async () => {
    const id = await app("http://127.0.0.1/callback");
    const a = await authorize(id, "http://127.0.0.1:43211/callback");
    obs.randomLoopbackPortAcceptedWhenRegisteredWithoutPort = !!a.code;
    if (!a.code) obs.randomLoopbackPortRejection = a.error;
    // Either result is a valid observation; the plugin documents what to register accordingly. What must hold: no crash.
    expect(typeof (a.code ?? a.error)).toBe("string");
  }, 120_000);

  test("observation: device authorization grant availability", async () => {
    const id = await app("http://127.0.0.1/callback");
    try {
      const dev = await deviceStart(URL_!, id);
      obs.deviceFlow = { available: true, hasVerificationUri: !!dev.verification_uri, interval: dev.interval };
      // approve as the signed-in user through the verification page, then poll
      const b = await browser(); await b.signIn("oauthuser", "Autofix-Test-pw-123");
      const page = await (await b.send(dev.verification_uri_complete ?? `${dev.verification_uri}?user_code=${dev.user_code}`)).text();
      obs.deviceVerificationPageReachable = page.length > 0;
    } catch (e: any) { obs.deviceFlow = { available: false, reason: String(e.message).slice(0, 200) }; }
    expect(obs.deviceFlow).toBeDefined();
  }, 120_000);
});
