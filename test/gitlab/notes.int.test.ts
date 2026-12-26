// What a real GitLab does to discussion notes and how it reports bot accounts (spec SPEC-notifications 4.4 and 6).
// Run: GITLAB_URL=http://127.0.0.1:8929 GITLAB_CONTAINER=gl16 GITLAB_VERSION=16.0.10 bun test test/gitlab/notes
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { GitLabProvider } from "../../src/gitlab/provider";
import { Http } from "../../src/http";
import { commit, connect, createMr, createProject, createUser, type Real } from "../harness/gitlab-real";

const URL_ = process.env.GITLAB_URL; const CONTAINER = process.env.GITLAB_CONTAINER ?? "gl"; const VERSION = process.env.GITLAB_VERSION ?? "unknown";
const d = URL_ ? describe : describe.skip; // reported as not run, never faked
const obs: Record<string, unknown> = { gitlab: VERSION };
const wait = (ms = 1100) => new Promise((r) => setTimeout(r, ms));

d(`notes and bot accounts on GitLab ${VERSION}`, () => {
  let r: Real; let bot: Awaited<ReturnType<typeof createUser>>; let reviewer: Awaited<ReturnType<typeof createUser>>;
  let proj: Awaited<ReturnType<typeof createProject>>; let iid = 0; let gl: GitLabProvider; let repo: { host: string; path: string };
  const run = Date.now().toString(36).slice(-5);
  beforeAll(async () => {
    r = await connect(URL_!, CONTAINER);
    bot = await createUser(r, `nbot${run}`); reviewer = await createUser(r, `nrev${run}`);
    proj = await createProject(r, `notes${run}`);
    for (const u of [bot, reviewer]) await r.root("POST", `/projects/${proj.id}/members`, { user_id: u.id, access_level: 40 });
    await commit(r.root, proj.id, "feat", "feature", [{ action: "create", file_path: "a.txt", content: "one\ntwo\nthree\n" }], proj.default_branch);
    iid = (await createMr(bot.api, proj.id, { source_branch: "feat", target_branch: proj.default_branch, title: "Feature" })).iid;
    gl = new GitLabProvider(new Http({ baseUrl: URL_!, getToken: async () => bot.token }), URL_!);
    repo = { host: new URL(URL_!).host, path: proj.path_with_namespace };
  }, 600_000);
  afterAll(() => { mkdirSync("test-results", { recursive: true }); writeFileSync(`test-results/gitlab-${VERSION}-notes.json`, JSON.stringify(obs, null, 2)); });

  test("edit, resolve, unresolve and a push keep the note ids; only they may move updated_at", async () => {
    const mr = `/projects/${proj.id}/merge_requests/${iid}`;
    const { diff_refs: refs } = await waitForRefs(mr);
    const made = await reviewer.api("POST", `${mr}/discussions`, { body: "Please rename this", position: { position_type: "text", base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, new_path: "a.txt", new_line: 2 } });
    const note = async () => (await bot.api("GET", `${mr}/discussions/${made.id}`)).notes[0];
    const first = await note();
    const step = async (name: string, f: () => Promise<unknown>) => {
      const before = await note(); await wait(); await f(); await wait(2000); const after = await note();
      obs[name] = { sameId: before.id === after.id, updatedAtChanged: before.updated_at !== after.updated_at, line: after.position?.new_line };
      expect(after.id).toBe(first.id);
    };
    await step("resolve", () => bot.api("PUT", `${mr}/discussions/${made.id}`, { resolved: true }));
    await step("unresolve", () => bot.api("PUT", `${mr}/discussions/${made.id}`, { resolved: false }));
    await step("push", () => commit(bot.api, proj.id, "feat", "above", [{ action: "update", file_path: "a.txt", content: "zero\none\ntwo\nthree\n" }]));
    await step("edit", () => reviewer.api("PUT", `${mr}/discussions/${made.id}/notes/${first.id}`, { body: "Please rename this one" }));
    const [t] = await gl.listThreads(repo, iid);
    expect(t!.notes[0]!.body).toBe("Please rename this one");
    expect(t!.notes[0]!.authorId).toBe(reviewer.id);
  }, 120_000);
  async function waitForRefs(mr: string) { for (let i = 0; i < 30; i++) { const m = await bot.api("GET", mr); if (m.diff_refs?.head_sha) return m; await wait(); } throw new Error("no diff refs"); }

  test("the bot field, per account kind, as a plain user sees it", async () => {
    const seen: Record<string, unknown> = {};
    const look = async (kind: string, id: number) => { const u = await bot.api("GET", `/users/${id}`); seen[kind] = { username: u.username, bot: u.bot }; return u; };
    await look("person", reviewer.id);
    const group = await r.root("POST", "/groups", { name: `g${run}`, path: `g${run}` });
    const kinds: [string, () => Promise<any>][] = [
      ["projectToken", () => r.root("POST", `/projects/${proj.id}/access_tokens`, { name: "p", scopes: ["api"], expires_at: new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10) })],
      ["secondProjectToken", () => r.root("POST", `/projects/${proj.id}/access_tokens`, { name: "p2", scopes: ["api"], expires_at: new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10) })],
      ["groupToken", () => r.root("POST", `/groups/${group.id}/access_tokens`, { name: "g", scopes: ["api"], expires_at: new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10) })],
      ["serviceAccount", async () => { const u = await r.root("POST", "/service_accounts", {}); return { user_id: u.id }; }],
    ];
    for (const [kind, make] of kinds) {
      try { const t = await make(); await look(kind, t.user_id); }
      catch (e: any) { seen[kind] = `not available: ${String(e.message).slice(0, 120)}`; }
    }
    obs.bots = seen;
    expect((seen.projectToken as any).username).toMatch(/^project_\d+_bot/);
    expect(await gl.isBot({ id: (await bot.api("GET", `/users?username=${(seen.projectToken as any).username}`))[0].id, username: (seen.projectToken as any).username })).toBe(true);
    expect(await gl.isBot({ id: reviewer.id, username: reviewer.username })).toBe(false);
  }, 180_000);
});
