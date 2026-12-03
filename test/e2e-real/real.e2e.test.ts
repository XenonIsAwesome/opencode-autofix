// The whole product against REAL parts: real GitLab CE + real runner + real opencode (server mode) + scripted mock model.
// Run: GITLAB_URL=http://127.0.0.1:8930 GITLAB_CONTAINER=<name> GITLAB_VERSION=<v> OPENCODE_BIN=<bin> bun test test/e2e-real
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMock, type Rule } from "../harness/mock-llm";
import { startRig, waitFor, type Rig } from "../harness/opencode";
import { commit, connect, createProject, createUser, startRunner, waitUntil, type Real } from "../harness/gitlab-real";

const URL_ = process.env.GITLAB_URL; const CONTAINER = process.env.GITLAB_CONTAINER ?? "gl"; const VERSION = process.env.GITLAB_VERSION ?? "unknown"; const BIN = process.env.OPENCODE_BIN;
const PORT = Number(process.env.RIG_PORT ?? 4700); const TAG = process.env.E2E_TAG ?? ""; // distinct names let several runs share one GitLab instance
const d = URL_ && BIN ? describe : describe.skip;

const CI = `test:\n  script:\n    - cat result.txt\n    - test "$(cat result.txt)" = "pass"\n`;
const code = (src: string) => ({ tools: [{ name: "execute", args: { code: src } }] });
const rules: Rule[] = [
  { when: (c) => c.lastTool !== undefined, reply: { text: "done" } },
  { when: (c) => /Review thread \w+/.test(c.lastUser), reply: (c: any) => { const id = /Review thread (\w+)/.exec(c.lastUser)![1]; return code(`await tools.autofix_reply({ threadId: ${JSON.stringify(id)}, body: "Renamed as requested." }); return await tools.autofix_resolve_thread({ threadId: ${JSON.stringify(id)} });`); } },
  { when: (c) => c.lastUser.includes("failed") && c.lastUser.includes("Pipeline #"), reply: code(`return await tools.autofix_comment({ body: "Looking at the failing test job." });`) },
];

d(`REAL e2e: GitLab ${VERSION} + opencode ${BIN}`, () => {
  let r: Real; let bot: Awaited<ReturnType<typeof createUser>>; let rev: Awaited<ReturnType<typeof createUser>>;
  let proj: Awaited<ReturnType<typeof createProject>>; let runner: Awaited<ReturnType<typeof startRunner>>; let rig: Rig; let llm: ReturnType<typeof startMock>;
  let sid = ""; let iid = 0; let wd = ""; let patId = 0;
  const git = (...a: string[]) => execFileSync("git", ["-C", wd, ...a], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const notes = async () => (await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}/notes?per_page=100`)) as any[];
  const cmd = async (text: string) => { const x = await rig.api("POST", `/api/session/${sid}/command`, { name: "autofix", text }); if (x?._tag === "InvalidRequestError") return rig.api("POST", `/api/session/${sid}/command`, { command: "autofix", text }); return x; };
  const inbox = async () => JSON.stringify(await rig.api("GET", `/api/session/${sid}/inbox`));
  const settle = async () => { let n = -1; while (n !== llm.seen.length) { n = llm.seen.length; await new Promise((x) => setTimeout(x, 3000)); } };

  beforeAll(async () => {
    r = await connect(URL_!, CONTAINER);
    bot = await createUser(r, `autofixbot${TAG}`); rev = await createUser(r, `reviewer${TAG}`);
    proj = await createProject(r, `p${TAG}`, CI);
    for (const u of [bot, rev]) await r.root("POST", `/projects/${proj.id}/members`, { user_id: u.id, access_level: 30 });
    runner = await startRunner(r, `e2e-runner-${VERSION.replace(/\W/g, "")}${TAG}`);
    wd = join(mkdtempSync(join(tmpdir(), "real-")), "work");
    const helper = `!f() { echo username=oauth2; echo password=${bot.token}; }; f`;
    // a freshly created project can need a moment before git over HTTP serves it
    await waitUntil("git clone", async () => { try { execFileSync("git", ["-c", `credential.helper=${helper}`, "clone", "-q", `${URL_}/${proj.path_with_namespace}.git`, wd], { stdio: "pipe" }); return true; } catch (e: any) { try { execFileSync("rm", ["-rf", wd]); } catch {} throw new Error(String(e.stderr ?? e.message).slice(0, 300)); } }, 90_000, 3000);
    git("config", "credential.helper", helper); git("config", "user.email", "bot@example.com"); git("config", "user.name", "bot");
    git("checkout", "-q", "-b", "feat"); writeFileSync(join(wd, "a.txt"), "one\n"); git("add", "."); git("commit", "-qm", "feature"); git("push", "-q", "origin", "feat");
    // the API can lag behind the push for a moment ("source_branch does not exist"): wait until it serves the branch
    await waitUntil("pushed branch visible", async () => { try { await bot.api("GET", `/projects/${proj.id}/repository/branches/feat`); return true; } catch { return false; } });
    const mr = await bot.api("POST", `/projects/${proj.id}/merge_requests`, { source_branch: "feat", target_branch: proj.default_branch, title: "Feature" });
    iid = mr.iid;
    patId = (await bot.api("GET", "/personal_access_tokens/self")).id;
    llm = startMock(rules);
    rig = await startRig({ bin: BIN!, bundle: "dist/opencode-autofix.js", repoDir: wd, token: bot.token, gitlabUrl: URL_!, mockUrl: llm.url, port: PORT });
    sid = (await rig.api("POST", "/api/session", {})).data.id;
    await waitFor("command", async () => ((await rig.api("GET", "/api/command")).data ?? []).some((c: any) => c.name === "autofix"), 60_000);
  }, 900_000);
  afterAll(async () => { await rig?.stop(); runner?.stop(); llm?.stop(); });

  test("a real failing pipeline is delivered with the real job log, the agent comments with the marker, nothing is replayed", async () => {
    await waitUntil("pipeline failed", async () => { const p = await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}/pipelines`); return p[0]?.status === "failed" ? p[0] : undefined; }, 300_000, 3000);
    await cmd("on");
    await waitFor("delivery", () => llm.seen.some((s) => s.lastUser.includes("failed") && s.lastUser.includes("Pipeline #")), 120_000);
    const told = llm.seen.find((s) => s.lastUser.includes("Pipeline #"))!;
    expect(told.lastUser).toContain("fail"); // the job log (cat result.txt printed "fail")
    await waitUntil("marked comment", async () => (await notes()).find((n: any) => String(n.body).includes("Looking at the failing test job") && String(n.body).includes("<!-- opencode-autofix -->")), 120_000, 2000);
    await settle(); const before = llm.seen.length; await cmd("poll"); await settle();
    expect(llm.seen.length).toBe(before);
  }, 600_000);

  test("a pushed fix makes the pipeline pass and the plugin tells the user", async () => {
    writeFileSync(join(wd, "result.txt"), "pass\n"); git("add", "."); git("commit", "-qm", "fix"); git("push", "-q", "origin", "feat");
    await waitUntil("pipeline success", async () => { const p = await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}/pipelines`); return p[0]?.status === "success" ? p[0] : undefined; }, 300_000, 3000);
    await cmd("poll");
    await waitFor("pass notice", async () => /passed|success|green/i.test(await inbox()), 60_000);
  }, 600_000);

  test("a thread from a second user: the agent replies with the marker and resolves it", async () => {
    const th = await rev.api("POST", `/projects/${proj.id}/merge_requests/${iid}/discussions`, { body: "Please rename a.txt to b.txt." });
    await cmd("poll");
    await waitFor("thread delivered", () => llm.seen.some((s) => /Review thread \w+/.test(s.lastUser)), 120_000);
    await waitUntil("thread resolved", async () => { const t = await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}/discussions/${th.id}`); return t.notes.every((n: any) => !n.resolvable || n.resolved) && t.notes.length >= 2 ? t : undefined; }, 120_000, 2000);
    const t = await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}/discussions/${th.id}`);
    expect(String(t.notes[1].body)).toContain("<!-- opencode-autofix -->");
  }, 400_000);

  test("a conflicting push to the target branch is detected as a conflict batch", async () => {
    await commit(r.root, proj.id, proj.default_branch, "conflict", [{ action: "create", file_path: "a.txt", content: "two\n" }]);
    await waitUntil("has_conflicts", async () => (await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}`)).has_conflicts === true, 120_000, 3000);
    await cmd("poll");
    await waitFor("conflict delivered", () => llm.seen.some((s) => /conflict/i.test(s.lastUser)), 120_000);
  }, 400_000);

  test("a revoked token turns the status into auth expired", async () => {
    await r.root("DELETE", `/personal_access_tokens/${patId}`);
    await cmd("poll"); await new Promise((x) => setTimeout(x, 3000)); await cmd("status");
    await waitFor("auth expired", async () => /expired|authenticat/i.test(await inbox()), 60_000);
  }, 200_000);
});
