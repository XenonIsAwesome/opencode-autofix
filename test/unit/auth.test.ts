import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Http } from "../../src/http";
import { verifyCredential } from "../../src/auth/verify";
import { authorizeUrl, b64url, deviceStart, devicePoll, exchangeCode, loopbackListener, pkcePair, refreshTokens } from "../../src/auth/oauth";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateConfig } from "../../src/config";
import { defaultExec } from "../../src/git";
import { TokenStore } from "../../src/auth/credentials";
import { authStatus, loginToken, workingMethods } from "../../src/auth/service";
import { projectPathFor } from "../../src/wiring";

let server: ReturnType<typeof Bun.serve>; let base = ""; let level = 30; let scopes = ["api"]; let polls = 0;
beforeAll(() => {
  server = Bun.serve({ port: 0, async fetch(req) {
    const u = new URL(req.url); const p = u.pathname.replace("/api/v4", ""); const j = (o: any, s = 200) => Response.json(o, { status: s });
    if (p === "/user") return req.headers.get("authorization") === "Bearer good" ? j({ username: "bot" }) : j({}, 401);
    if (p === "/personal_access_tokens/self") return j({ scopes, expires_at: "2027-01-01", revoked: false });
    if (p === "/projects/g%2Fp") return j({ permissions: { project_access: { access_level: level } } });
    if (p === "/oauth/token") {
      const b = new URLSearchParams(await req.text());
      if (b.get("grant_type") === "authorization_code") return b.get("code_verifier") ? j({ access_token: "A", refresh_token: "R", expires_in: 7200 }) : j({ error: "invalid_grant" }, 400);
      if (b.get("grant_type") === "refresh_token") return j({ access_token: "A2", refresh_token: "R2", expires_in: 7200 });
      return ++polls < 3 ? j({ error: polls === 1 ? "authorization_pending" : "slow_down" }, 400) : j({ access_token: "DEV", expires_in: 100 });
    }
    if (p === "/oauth/authorize_device") return j({ device_code: "dc", user_code: "ABCD", verification_uri: "http://x/device", expires_in: 300, interval: 1 });
    return j({}, 404);
  } });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));
const http = (t = "good") => new Http({ baseUrl: base, getToken: async () => t });

describe("verifyCredential (spec 6)", () => {
  test("good token with developer access", async () => expect(await verifyCredential(http(), "g/p")).toMatchObject({ ok: true, user: "bot", canWrite: true, scopes: ["api"] }));
  test("rejected token", async () => { const v = await verifyCredential(http("bad")); expect(v.ok).toBe(false); expect(v.problems[0]).toContain("401"); });
  test("missing api scope and reporter access are reported", async () => {
    scopes = ["read_api"]; level = 20;
    const v = await verifyCredential(http(), "g/p");
    scopes = ["api"]; level = 30;
    expect(v.ok).toBe(false); expect(v.problems.join(" ")).toContain('scope "api"'); expect(v.problems.join(" ")).toContain("Developer");
  });
});

describe("oauth (spec 6)", () => {
  test("PKCE challenge is S256 of the verifier; authorize URL carries it", () => {
    const { verifier, challenge } = pkcePair();
    expect(challenge).toBe(b64url(createHash("sha256").update(verifier).digest()));
    const u = new URL(authorizeUrl("http://gl/", "cid", "http://127.0.0.1:5/callback", challenge, "st"));
    expect(u.pathname).toBe("/oauth/authorize"); expect(u.searchParams.get("code_challenge_method")).toBe("S256"); expect(u.searchParams.get("scope")).toBe("api");
  });
  test("code exchange and refresh", async () => {
    expect(await exchangeCode(base, "cid", "code", "ver", "http://127.0.0.1:1/callback")).toMatchObject({ access: "A", refresh: "R" });
    expect(await refreshTokens(base, "cid", "R")).toMatchObject({ access: "A2", refresh: "R2" });
  });
  test("loopback listener checks state and returns the code", async () => {
    const l = await loopbackListener("S2", 5000);
    const bad = await fetch(`http://127.0.0.1:${l.port}/callback?state=nope&code=x`); expect(bad.status).toBe(400); // ignored, does not abort
    await fetch(`http://127.0.0.1:${l.port}/callback?state=S2&code=CODE`);
    expect(await l.code).toBe("CODE");
    const d = await loopbackListener("S3", 5000); const denied = d.code.catch((e) => e.message);
    await fetch(`http://127.0.0.1:${d.port}/callback?state=S3&error=access_denied&error_description=nope`);
    expect(await denied).toBe("nope");
  });
  test("device flow polls through pending and slow_down", async () => {
    polls = 0; const d = await deviceStart(base, "cid"); expect(d.user_code).toBe("ABCD");
    const waits: number[] = [];
    const t = await devicePoll(base, "cid", d.device_code, d.interval, async (ms) => { waits.push(ms); });
    expect(t.access).toBe("DEV"); expect(waits).toEqual([1000, 1000, 6000]);
  });
});

describe("login wizard (spec 6)", () => {
  const deps = (env: Record<string, string> = {}) => {
    const host = new URL(base).host;
    return { env, exec: async () => ({ code: 1, stdout: "" }), store: new TokenStore(mkdtempSync(join(tmpdir(), "tok-"))), getConfig: () => validateConfig({ hosts: { [host]: { baseUrl: base } } }) } as any;
  };
  test("the project check runs when a project path is given: too little access is reported, enough is fine", async () => {
    level = 10; const low = await loginToken(new URL(base).host, "good", deps(), "g/p");
    expect(low.problems.join(" ")).toContain("access level 10");
    level = 30; expect((await loginToken(new URL(base).host, "good", deps(), "g/p")).ok).toBe(true);
  });
  test("it shows which methods already work, and a stored OAuth token's expiry", async () => {
    const d = deps({ GITLAB_TOKEN: "x" }); const host = new URL(base).host;
    expect(await workingMethods(host, d)).toBe("methods that work: env (GITLAB_TOKEN)");
    d.store.set(host, { method: "oauth", token: "good", refresh: "r", expiresAt: Date.parse("2030-01-02T03:04:05Z") });
    const st = await authStatus(host, d, "g/p");
    expect(st).toContain("stored oauth"); expect(st).toContain("expires: 2030-01-02T03:04:05.000Z"); expect(st).toContain("refreshed automatically");
  });
  test("the project path comes from the git remote (scp-style ssh, nested groups)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "repo-"));
    for (const a of [["init", "-q", "-b", "main"], ["remote", "add", "origin", "git@gitlab.com:grp/sub/p.git"]]) execFileSync("git", ["-C", dir, ...a]);
    expect(await projectPathFor(dir, validateConfig({}), defaultExec)).toBe("grp/sub/p");
  });
});
