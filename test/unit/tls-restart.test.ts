import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Http } from "../../src/http";
import { exchangeCode, refreshTokens, deviceStart } from "../../src/auth/oauth";
import { Controller, type Deps, type Resolved } from "../../src/core/controller";

describe("private CA (spec 6/13)", () => {
  const d = mkdtempSync(join(tmpdir(), "ca-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(d, "k.pem"), "-out", join(d, "c.pem"), "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "ignore" });
  const server = Bun.serve({ port: 0, tls: { key: readFileSync(join(d, "k.pem"), "utf8"), cert: readFileSync(join(d, "c.pem"), "utf8") }, fetch: () => Response.json({ ok: true }) });
  const base = `https://localhost:${server.port}`;
  test("untrusted certificate is rejected by default", async () => {
    await expect(new Http({ baseUrl: base, getToken: async () => "t" }).request("GET", "/x")).rejects.toThrow();
  });
  test("OAuth (token exchange, refresh, device flow) honors caFile on a private CA, and fails closed without it", async () => {
    const oauth = Bun.serve({ port: 0, tls: { key: readFileSync(join(d, "k.pem"), "utf8"), cert: readFileSync(join(d, "c.pem"), "utf8") },
      fetch: () => Response.json({ access_token: "a", refresh_token: "r", expires_in: 60, device_code: "d", user_code: "u", verification_uri: "v", interval: 1 }) });
    const b = `https://localhost:${oauth.port}`; const tls = { caFile: join(d, "c.pem") };
    await expect(exchangeCode(b, "cid", "code", "ver", "http://127.0.0.1/cb")).rejects.toThrow(); // no CA: rejected
    expect((await exchangeCode(b, "cid", "code", "ver", "http://127.0.0.1/cb", tls)).access).toBe("a");
    expect((await refreshTokens(b, "cid", "r", tls)).access).toBe("a");
    expect((await deviceStart(b, "cid", tls)).user_code).toBe("u");
    oauth.stop(true);
  });
  test("caFile makes the private CA trusted", async () => {
    const r = await new Http({ baseUrl: base, getToken: async () => "t", caFile: join(d, "c.pem") }).request("GET", "/x");
    expect((r.data as any).ok).toBe(true);
  });
  test("insecureSkipTlsVerify works and warns", async () => {
    const logs: string[] = [];
    const r = await new Http({ baseUrl: base, getToken: async () => "t", insecureSkipTlsVerify: true, log: (_l, m) => logs.push(m) }).request("GET", "/x");
    expect((r.data as any).ok).toBe(true); expect(logs.join()).toContain("TLS verification disabled");
    server.stop(true);
  });
});

describe("restart catch-up (spec 7)", () => {
  const repo = { host: "h", path: "g/p" };
  const mk = (store: any, w: any, delivered: string[]) => {
    const provider: any = {
      capabilities: { detailedMergeStatus: true, headPipeline: true, etag: false, resolveThread: true },
      findRepo: async () => repo, currentUser: async () => "bot", findChangeRequest: async () => ({ ...w.cr }), getChangeRequest: async () => ({ ...w.cr }),
      listPipelines: async () => w.pipes, listJobs: async () => w.jobs, jobLog: async () => "boom", listThreads: async () => [], postComment: async () => {}, reply: async () => {}, resolveThread: async () => {},
    };
    const deps: Deps = {
      host: { deliver: async (_i, _m, text) => { delivered.push(text); }, notify() {}, log() {} },
      resolve: async (): Promise<Resolved> => ({ ok: true, provider, repo, branch: "fix", branchKey: "fix", mrKey: (n) => `h/g/p!${n}` }),
      persist: { getToggle: (s, b) => !!store.t[`${s}|${b}`], setToggle: (s, b, on) => { store.t[`${s}|${b}`] = on; }, getMr: (k) => store.mr[k] ?? { handled: [], failures: { count: 0 }, hadFailure: false }, setMr: (k, v) => { store.mr[k] = v; } },
      autoStart: false,
    };
    return new Controller(deps);
  };
  test("after a restart the handled failure is not replayed, a failure that happened while down is delivered", async () => {
    const store = { t: {} as any, mr: {} as any }; const delivered: string[] = [];
    const w: any = { cr: { repo, number: 1, title: "t", url: "u", state: "open", sourceBranch: "fix", targetBranch: "main", headSha: "h1", updatedAt: "u1", hasConflicts: false, approved: false }, pipes: [{ id: 1, sha: "h1", status: "failed", url: "p1" }], jobs: [{ id: 11, name: "test", stage: "test", url: "j", allowFailure: false, status: "failed" }] };
    const a = mk(store, w, delivered); a.attach("s1", "/x"); await a.enable("s1"); await a.pollNow("s1");
    expect(delivered).toHaveLength(1);
    a.detach("s1"); // "restart": a new controller on the same persisted state
    const b = mk(store, w, delivered); b.attach("s1", "/x"); await b.enable("s1"); await b.pollNow("s1");
    expect(delivered).toHaveLength(1); // same failure: no replay
    // the agent pushed while we were down and the new head failed again
    w.cr.headSha = "h2"; w.cr.updatedAt = "u2"; w.pipes = [{ id: 2, sha: "h2", status: "failed", url: "p2" }, ...w.pipes];
    const c = mk(store, w, delivered); c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    expect(delivered).toHaveLength(2); expect(delivered[1]).toContain("Pipeline #2 failed");
  });
});
