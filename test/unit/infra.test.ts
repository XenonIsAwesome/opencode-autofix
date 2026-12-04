import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitContext, defaultExec } from "../../src/git";
import { loadConfig, projectAllowed, validProjectPath, validateConfig } from "../../src/config";
import { JsonStore, Lock, RotatingLog } from "../../src/state";
import { resolveCredential, TokenStore } from "../../src/auth/credentials";

const tmp = () => mkdtempSync(join(tmpdir(), "autofix-"));
const sh = (cwd: string, ...a: string[]) => defaultExec("git", a, cwd);

describe("git context (spec 5)", () => {
  test("branch, origin, worktree, detached HEAD", async () => {
    const d = tmp();
    await sh(d, "init", "-q", "-b", "feat"); await sh(d, "config", "user.email", "a@b"); await sh(d, "config", "user.name", "n");
    await sh(d, "commit", "--allow-empty", "-qm", "x"); await sh(d, "remote", "add", "origin", "git@gl.example:g/p.git");
    const ctx = await gitContext(d);
    expect(ctx).toMatchObject({ branch: "feat", remoteName: "origin", remoteUrl: "git@gl.example:g/p.git" });
    const wt = join(tmp(), "wt");
    await sh(d, "worktree", "add", "-q", "-b", "other", wt);
    expect((await gitContext(wt))?.branch).toBe("other");
    await sh(d, "checkout", "-q", "--detach");
    expect((await gitContext(d))?.branch).toBeUndefined();
    expect(await gitContext(tmp())).toBeUndefined();
  });
  test("single non-origin remote is used", async () => {
    const d = tmp();
    await sh(d, "init", "-q", "-b", "m"); await sh(d, "remote", "add", "up", "https://h/a/b.git");
    expect((await gitContext(d))?.remoteName).toBe("up");
  });
});

describe("config (spec 10)", () => {
  test("defaults and validation errors never throw", () => {
    const errs: string[] = [];
    const c = validateConfig({ polling: { fastSeconds: 1 }, autofix: { maxAttempts: "x" }, hosts: { A: { baseUrl: "nope", auth: "magic" } } }, errs);
    expect(c.polling.fastSeconds).toBe(10);
    expect(errs.length).toBe(4);
    expect(validateConfig("bad", [])).toBeTruthy();
  });
  test("project override beats global, options beat both", () => {
    const g = tmp(), r = tmp();
    writeFileSync(join(g, "opencode-autofix.json"), JSON.stringify({ autofix: { maxAttempts: 5, logTailLines: 50 } }));
    mkdirSync(join(r, ".opencode")); writeFileSync(join(r, ".opencode", "opencode-autofix.json"), JSON.stringify({ autofix: { maxAttempts: 4 } }));
    const { config } = loadConfig(g, r, { autofix: { logTailLines: 7 } });
    expect(config.autofix).toEqual({ maxAttempts: 4, logTailLines: 7, defaultEnabled: false });
    expect(loadConfig(g, undefined).errors).toEqual([]);
  });
  test("autofix.defaultEnabled and watch.allowedProjects: defaults, values, and bad values reported", () => {
    const d = validateConfig(undefined);
    expect(d.autofix.defaultEnabled).toBe(false); expect(d.watch.allowedProjects).toEqual([]);
    const ok = validateConfig({ autofix: { defaultEnabled: true }, watch: { allowedProjects: [" team/api ", "infra/*"] } });
    expect(ok.autofix.defaultEnabled).toBe(true); expect(ok.watch.allowedProjects).toEqual(["team/api", "infra/*"]);
    const errors: string[] = [];
    const bad = validateConfig({ autofix: { defaultEnabled: "yes" }, watch: { allowedProjects: ["a", 3] } }, errors);
    expect(bad.autofix.defaultEnabled).toBe(false); expect(bad.watch.allowedProjects).toEqual([]); expect(errors).toHaveLength(2);
    expect(validateConfig({ watch: "x" }, errors).watch.allowedProjects).toEqual([]); expect(errors).toHaveLength(3);
  });
  test("projectAllowed: exact paths and group/* patterns, case-insensitive, never a prefix of a name", () => {
    expect(projectAllowed(["team/api"], "Team/API")).toBe(true);
    expect(projectAllowed(["team/api"], "team/api2")).toBe(false);
    expect(projectAllowed(["infra/*"], "infra/ci/runner")).toBe(true);
    expect(projectAllowed(["infra/*"], "infra")).toBe(false);
    expect(projectAllowed(["infra/*"], "infrastructure/x")).toBe(false);
    expect(projectAllowed([], "any/thing")).toBe(false);
    for (const bad of ["infra/../x", "infra/./x", "infra//x", "infra/x y", "infra/x%2e%2e", "/infra/x", "infra/"]) expect(projectAllowed(["infra/*"], bad)).toBe(false); // never a prefix match on an unnormalized path
    expect(validProjectPath("g/sub.group/my-proj_1")).toBe(true);
  });
  test("broken JSON is reported", () => {
    const g = tmp(); writeFileSync(join(g, "opencode-autofix.json"), "{oops");
    expect(loadConfig(g, undefined).errors.length).toBe(1);
  });
});

describe("state (spec 7, 10)", () => {
  test("store is private, atomic", () => {
    const s = new JsonStore(join(tmp(), "st"));
    s.write("a.json", { x: 1 });
    expect(s.read<unknown>("a.json", null)).toEqual({ x: 1 });
    expect(statSync(s.dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(s.dir, "a.json")).mode & 0o777).toBe(0o600);
    expect(s.read("missing.json", 5)).toBe(5);
  });
  test("lock: second process is refused until heartbeat is stale", () => {
    const f = join(tmp(), "l.json"); let t = 1000;
    const a = new Lock(f, 30_000, 1, () => t), b = new Lock(f, 30_000, 2, () => t);
    expect(a.acquire()).toBe(true);
    expect(b.acquire()).toBe(false);
    expect(b.holder()).toBe(1);
    t += 31_000;
    expect(b.acquire()).toBe(true);
    a.release(); expect(b.holder()).toBe(2);
  });
  test("log rotates and honors debug flag", () => {
    const f = join(tmp(), "log"); const l = new RotatingLog(f, 50, false);
    l.write("debug", "hidden"); l.write("info", "a".repeat(80)); l.write("info", "b");
    expect(statSync(f + ".1").size).toBeGreaterThan(50);
  });
});

describe("credentials (spec 6)", () => {
  const deps = (over: any = {}) => ({ env: {} as any, exec: async () => ({ code: 1, stdout: "" }), store: new TokenStore(tmp()), ...over });
  test("env var order", async () => {
    const c = await resolveCredential("h", undefined, deps({ env: { GITLAB_TOKEN: "g", OPENCODE_AUTOFIX_GITLAB_TOKEN: "o" } }));
    expect(c).toMatchObject({ method: "env", token: "o" });
  });
  test("glab then stored", async () => {
    const glab = async () => ({ code: 0, stdout: "glpat-fromglab\n" });
    expect((await resolveCredential("h", undefined, deps({ exec: glab })))?.method).toBe("glab");
    const store = new TokenStore(tmp()); store.set("H", { method: "token", token: "stored" });
    expect((await resolveCredential("h", undefined, deps({ store })))).toMatchObject({ method: "token", token: "stored" });
    expect(statSync(join((store as any).dir, "credentials.json")).mode & 0o777).toBe(0o600);
  });
  test("nothing found is undefined; glab output with spaces is rejected", async () => {
    expect(await resolveCredential("h", undefined, deps())).toBeUndefined();
    expect(await resolveCredential("h", undefined, deps({ exec: async () => ({ code: 0, stdout: "error: not logged in" }) }))).toBeUndefined();
  });
  test("explicit glab config wins over env", async () => {
    const c = await resolveCredential("h", { auth: "glab" }, deps({ env: { GITLAB_TOKEN: "e" }, exec: async () => ({ code: 0, stdout: "gg" }) }));
    expect(c?.method).toBe("glab");
  });
});

describe("lock heartbeat", () => {
  test("a holder that polls rarely still looks alive: the heartbeat runs on its own timer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockhb-")); const f = join(dir, "l.json");
    const a = new Lock(f, 200, 1, () => Date.now(), 40), b = new Lock(f, 200, 2, () => Date.now(), 0);
    expect(a.acquire()).toBe(true);
    await new Promise((r) => setTimeout(r, 600)); // three times the stale time, with no further acquire() call
    expect(b.acquire()).toBe(false);
    a.release();
    expect(b.acquire()).toBe(true);
  });
});
