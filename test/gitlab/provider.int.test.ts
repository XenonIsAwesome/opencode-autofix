// Provider integration tests against a REAL GitLab CE. Run: GITLAB_URL=http://127.0.0.1:8929 GITLAB_CONTAINER=gl196 GITLAB_VERSION=19.6.2 bun test test/gitlab
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { GitLabProvider } from "../../src/gitlab/provider";
import { Http } from "../../src/http";
import { verifyCredential } from "../../src/auth/verify";
import { commit, connect, createProject, createUser, startRunner, waitUntil, type Real } from "../harness/gitlab-real";

const URL_ = process.env.GITLAB_URL; const CONTAINER = process.env.GITLAB_CONTAINER ?? "gl"; const VERSION = process.env.GITLAB_VERSION ?? "unknown";
const d = URL_ ? describe : describe.skip; // reported as not run, never faked

const CI = `test:\n  script:\n    - cat result.txt\n    - test "$(cat result.txt)" = "pass"\nlint:\n  allow_failure: true\n  script:\n    - exit 1\n`;
const obs: Record<string, unknown> = { gitlab: VERSION };

d(`provider against GitLab ${VERSION}`, () => {
  let r: Real; let reviewer: Awaited<ReturnType<typeof createUser>>; let bot: Awaited<ReturnType<typeof createUser>>;
  let proj: Awaited<ReturnType<typeof createProject>>; let runner: Awaited<ReturnType<typeof startRunner>>; let gl: GitLabProvider; let rv: GitLabProvider;
  let repo: { host: string; path: string }; let iid = 0;
  const mk = (token: string) => new GitLabProvider(new Http({ baseUrl: URL_!, getToken: async () => token }), URL_!);

  beforeAll(async () => {
    r = await connect(URL_!, CONTAINER);
    bot = await createUser(r, "autofixbot"); reviewer = await createUser(r, "reviewer");
    proj = await createProject(r, "p", CI);
    for (const u of [bot, reviewer]) await r.root("POST", `/projects/${proj.id}/members`, { user_id: u.id, access_level: 30 });
    runner = await startRunner(r, `runner-${VERSION.replace(/\W/g, "")}`);
    gl = mk(bot.token); rv = mk(reviewer.token);
    repo = { host: new URL(URL_!).host, path: proj.path_with_namespace };
    await commit(r.root, proj.id, "feat", "feature", [{ action: "create", file_path: "a.txt", content: "one\n" }], proj.default_branch);
    const mr = await bot.api("POST", `/projects/${proj.id}/merge_requests`, { source_branch: "feat", target_branch: proj.default_branch, title: "Feature" });
    iid = mr.iid;
  }, 300_000);
  afterAll(() => { runner?.stop(); mkdirSync("test-results", { recursive: true }); writeFileSync(`test-results/gitlab-${VERSION}-observations.json`, JSON.stringify(obs, null, 2)); });

  test("credential verification: scope, user and project access", async () => {
    const http = new Http({ baseUrl: URL_!, getToken: async () => bot.token });
    const v = await verifyCredential(http, proj.path_with_namespace);
    obs.tokenSelf = { scopes: v.scopes, expiresAt: v.expiresAt, user: v.user };
    expect(v.ok).toBe(true); expect(v.canWrite).toBe(true);
  });
  test("project and MR detection", async () => {
    expect(await gl.findRepo(proj.path_with_namespace)).toBeTruthy();
    expect(await gl.findRepo("nope/nothing")).toBeUndefined();
    const cr = (await gl.findChangeRequest(repo, "feat"))!;
    expect(cr.number).toBe(iid); expect(cr.state).toBe("open"); expect(cr.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(await gl.findChangeRequest(repo, "no-such-branch")).toBeUndefined();
  });
  test("failing head pipeline, failed jobs, allow_failure and log tail", async () => {
    const p = await waitUntil("failed pipeline", async () => { const cr = await gl.getChangeRequest(repo, iid); const ps = await gl.listPipelines(repo, iid); return ps.find((x) => x.sha === cr.headSha && x.status === "failed"); }, 240_000, 4000);
    const jobs = await gl.listJobs(repo, p.id);
    const test_ = jobs.find((j) => j.name === "test")!; const lint = jobs.find((j) => j.name === "lint")!;
    expect(test_.status).toBe("failed"); expect(test_.allowFailure).toBe(false); expect(lint.allowFailure).toBe(true);
    expect(await gl.jobLog(repo, test_.id, 5)).toContain("fail");
    const raw = await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}`);
    obs.mrFields = { has_head_pipeline: "head_pipeline" in raw, has_pipeline: "pipeline" in raw, detailed_merge_status: raw.detailed_merge_status, merge_status: raw.merge_status, has_conflicts: raw.has_conflicts, has_sha: !!raw.sha };
  }, 260_000);
  test("fix push produces a new head pipeline that passes; old pipeline is stale", async () => {
    const old = (await gl.getChangeRequest(repo, iid)).headSha;
    await commit(bot.api, proj.id, "feat", "fix", [{ action: "update", file_path: "result.txt", content: "pass\n" }]);
    const cr = await waitUntil("new head", async () => { const c = await gl.getChangeRequest(repo, iid); return c.headSha !== old && c; });
    const p = await waitUntil("passing pipeline", async () => (await gl.listPipelines(repo, iid)).find((x) => x.sha === cr.headSha && x.status === "success"), 240_000, 4000);
    expect(p.sha).toBe(cr.headSha);
    expect((await gl.listPipelines(repo, iid)).some((x) => x.sha === old)).toBe(true);
  }, 300_000);
  test("threads: general and diff discussion, reply, resolve; updated_at bump; ETag", async () => {
    const before = await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}`);
    await new Promise((x) => setTimeout(x, 1100));
    await reviewer.api("POST", `/projects/${proj.id}/merge_requests/${iid}/discussions`, { body: "General question?" });
    const refs = before.diff_refs;
    await reviewer.api("POST", `/projects/${proj.id}/merge_requests/${iid}/discussions`, { body: "Please rename this", position: { position_type: "text", base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, new_path: "a.txt", new_line: 1 } });
    const after = await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}`);
    obs.updatedAtBumpsOnNewNote = after.updated_at !== before.updated_at;
    const threads = await gl.listThreads(repo, iid);
    const diff = threads.find((t) => t.file === "a.txt")!; const gen = threads.find((t) => !t.file)!;
    expect(diff.line).toBe(1); expect(diff.resolvable).toBe(true); expect(diff.resolved).toBe(false); expect(gen.notes[0].body).toContain("General");
    expect(diff.notes[0].isSelf).toBe(false);
    await gl.reply(repo, iid, diff.id, "Renamed.\n\n<!-- opencode-autofix -->");
    await gl.resolveThread(repo, iid, diff.id);
    const t2 = (await gl.listThreads(repo, iid)).find((t) => t.id === diff.id)!;
    expect(t2.resolved).toBe(true); expect(t2.notes).toHaveLength(2); expect(t2.notes[1].isSelf).toBe(true);
    await gl.postComment(repo, iid, "Summary.\n\n<!-- opencode-autofix -->");
    // ETag support on the MR endpoint
    const res = await fetch(`${URL_}/api/v4/projects/${proj.id}/merge_requests/${iid}`, { headers: { "private-token": bot.token } });
    const etag = res.headers.get("etag");
    const res2 = etag ? await fetch(`${URL_}/api/v4/projects/${proj.id}/merge_requests/${iid}`, { headers: { "private-token": bot.token, "if-none-match": etag } }) : undefined;
    obs.etag = { present: !!etag, conditional304: res2?.status === 304 };
    obs.rateLimitHeaders = [...res.headers.keys()].filter((k) => k.startsWith("ratelimit") || k === "retry-after");
  }, 60_000);
  test("fork MR is found in the upstream project", async () => {
    const fork = await reviewer.api("POST", `/projects/${proj.id}/fork`, { name: "pfork", path: "pfork" });
    await waitUntil("fork ready", async () => (await reviewer.api("GET", `/projects/${fork.id}`)).import_status === "finished" || undefined, 120_000);
    await commit(reviewer.api, fork.id, "forkfeat", "fork change", [{ action: "create", file_path: "f.txt", content: "f\n" }], proj.default_branch);
    const mr = await reviewer.api("POST", `/projects/${fork.id}/merge_requests`, { source_branch: "forkfeat", target_branch: proj.default_branch, title: "From fork", target_project_id: proj.id });
    const rrepo = { host: repo.host, path: fork.path_with_namespace };
    const found = (await rv.findChangeRequest(rrepo, "forkfeat"))!;
    expect(found.number).toBe(mr.iid); expect(found.repo.path).toBe(proj.path_with_namespace);
  }, 180_000);
  test("merge conflict is reported", async () => {
    await commit(r.root, proj.id, "confl", "base", [{ action: "create", file_path: "c.txt", content: "A\n" }], proj.default_branch);
    await r.root("PUT", `/projects/${proj.id}/repository/branches`, {}).catch(() => {});
    await commit(r.root, proj.id, "confl2", "mine", [{ action: "update", file_path: "c.txt", content: "mine\n" }], "confl");
    const mr = await bot.api("POST", `/projects/${proj.id}/merge_requests`, { source_branch: "confl2", target_branch: "confl", title: "Conflicting" });
    await commit(r.root, proj.id, "confl", "theirs", [{ action: "update", file_path: "c.txt", content: "theirs\n" }]);
    const cr = await waitUntil("conflict", async () => { const c = await gl.getChangeRequest(repo, mr.iid); return c.hasConflicts && c; });
    expect(cr.hasConflicts).toBe(true);
  }, 120_000);
  test("approvals endpoint does not break and merged state maps", async () => {
    const cr = await gl.getChangeRequest(repo, iid); expect(typeof cr.approved).toBe("boolean");
    await waitUntil("mergeable", async () => (await bot.api("GET", `/projects/${proj.id}/merge_requests/${iid}`)).detailed_merge_status === "mergeable" || undefined, 60_000);
    await r.root("PUT", `/projects/${proj.id}/merge_requests/${iid}/merge`, {});
    expect((await gl.getChangeRequest(repo, iid)).state).toBe("merged");
  }, 90_000);
});
