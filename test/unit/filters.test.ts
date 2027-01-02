// OCAF-8: what is muted never reaches the agent (spec SPEC-notifications 4). Runs the real adapter on a fake host.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config";
import { compileRules, normalizeRule, MAX_PATTERN, type FilterRule } from "../../src/core/filters";
import { compilePattern } from "../../src/core/saferegex";
import { GitLabProvider } from "../../src/gitlab/provider";
import { Http } from "../../src/http";
import { makeFilters } from "../../src/filters-store";
import { JsonStore } from "../../src/state";
import { startWorld, type World } from "../harness/plugin-host";

const rule = (type: FilterRule["type"], value = "", id = "a1"): FilterRule => ({ id, type, value, source: "app" });
const starter = (author: string, body: string, bot = false) => ({ author, body, bot });

describe("rules (4.2)", () => {
  test("user: that author only, any case", () => {
    const r = compileRules([rule("user", "renovate")]);
    expect(r.thread(starter("Renovate", "x"))?.id).toBe("a1");
    expect(r.thread(starter("renovate-2", "x"))).toBeUndefined();
    expect(normalizeRule("user", "@Renovate")).toEqual({ type: "user", value: "renovate" });
  });
  test("event: that kind only", () => {
    const r = compileRules([rule("event", "ci-passed")]);
    expect(r.event("ci-passed")).toBeDefined();
    expect(r.event("ci-failed")).toBeUndefined();
    expect(normalizeRule("event", "merged")).toHaveProperty("error");
  });
  test("bots: bot authors only", () => {
    const r = compileRules([rule("bots")]);
    expect(r.needsBots).toBe(true);
    expect(r.thread(starter("x", "y", true))).toBeDefined();
    expect(r.thread(starter("x", "y", false))).toBeUndefined();
    expect(compileRules([]).needsBots).toBe(false);
  });
  test("text: substring or /regular expression/, both ignoring case", () => {
    const r = compileRules([rule("text", "Coverage Report"), rule("text", "/^nit(pick)?:/", "a2")]);
    expect(r.thread(starter("x", "the coverage report is here"))?.id).toBe("a1");
    expect(r.thread(starter("x", "NIT: space"))?.id).toBe("a2");
    expect(r.thread(starter("x", "not a nit: really"))).toBeUndefined();
    expect(r.thread(starter("x", "coverage"))).toBeUndefined();
  });
  test("F6: an invalid or oversized pattern is reported and ignored; the other rules still apply", () => {
    const r = compileRules([rule("text", "/([/"), rule("text", `/${"a".repeat(MAX_PATTERN)}/`, "a2"), rule("text", "hello", "a3")]);
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toContain("invalid regular expression");
    expect(r.thread(starter("x", "hello ([ aaaa"))?.id).toBe("a3");
  });
  test("F6: a pattern that would make a backtracking engine hang answers at once, and only the start of a long comment is read", () => {
    for (const p of ["(a+)+$", "(a|aa)+$", "a*a*a*a*a*a*a*a*b", "(.*a){20}b"]) {
      const t0 = performance.now();
      expect(compilePattern(p)(`${"a".repeat(4000)}!`)).toBe(new RegExp(p, "i").test(`${"a".repeat(10)}!`)); // the short text has the same answer, which RegExp can still give
      expect(performance.now() - t0).toBeLessThan(2000);
    }
    const r = compileRules([rule("text", "needle")]);
    expect(r.thread(starter("x", `${"x".repeat(5000)}needle`))).toBeUndefined();
  });
  test("the matcher agrees with RegExp on what it supports", () => {
    const patterns = ["abc", "^abc$", "a.c", "a|bc|^d", "[a-c]+x", "[^0-9]{2,3}$", "\\d+\\.\\d+", "\\bfoo\\b", "(?:ab)*c", "(a)(b)?c", "x{3}", "x{2,}y", "a+?b", "\\(\\)", "[\\]\\-]", "\\x41\\u0042", "colou?r", "^\\s*$", "{a}", "(?<w>ok)"];
    const texts = ["", " ", "abc", "xabcx", "AbC", "a\nc", "bcx", "d", "12.5", "foo bar", "foobar", "ababc", "ac", "xxx", "xxy", "aaab", "()", "]-", "ab", "Colour", "{a}", "OK", "zz9"];
    for (const p of patterns) for (const t of texts) expect([p, t, compilePattern(p)(t)]).toEqual([p, t, new RegExp(p, "i").test(t)]);
    for (const bad of ["(", ")", "[", "a**", "*a", "(?=a)", "(a)\\1", "a{2,1}", "a{5000}", "(a{900}){900}"]) expect(() => compilePattern(bad)).toThrow();
  });
});

describe("where rules live (4.3)", () => {
  test("F7: global, project and options add up; a mistake in one file is reported even when another overrides it", async () => {
    const w = startWorld();
    try {
      const dir = w.project("a");
      const global = join(w.root, "config", "opencode");
      (await import("node:fs")).mkdirSync(global, { recursive: true });
      writeFileSync(join(global, "opencode-autofix.json"), JSON.stringify({ filters: { users: ["one"], events: ["nope"], bots: true } }));
      writeFileSync(join(dir, ".opencode", "opencode-autofix.json"), JSON.stringify({ filters: { users: ["two"], events: ["ci-passed"], text: ["/(/"] } }));
      const c = loadConfig(global, dir, { filters: { users: ["three"] } });
      expect(c.filters.map((r) => `${r.source} ${r.type} ${r.value}`)).toEqual(["global user one", "global bots ", "project user two", "project event ci-passed", "options user three"]);
      expect(c.errors.join()).toContain("unknown event type nope");
      expect(c.errors.join()).toContain("invalid regular expression /(/");
    } finally { w.stop(); }
  });
});

describe("muting in a session", () => {
  let w: World; let dir: string; let ia: Awaited<ReturnType<World["load"]>>;
  beforeEach(async () => {
    w = startWorld(); dir = w.project("a"); ia = await w.load(dir); w.session("s1", dir);
    w.gitlab.users = { 10: { username: "person", bot: false }, 11: { username: "ci-helper", bot: true } };
    await ia.command("s1", "on"); await w.settle();
  });
  afterEach(() => { w.stop(); });
  let ids = 0;
  const note = (body: string, author = "person", id = author === "ci-helper" ? 11 : 10) => ({ id: ++ids, body, author: { username: author, id }, updated_at: "2026-01-02T00:00:00Z", resolvable: true, resolved: false });
  const bump = () => { w.gitlab.mr.updated_at = new Date(Date.parse(w.gitlab.mr.updated_at) + 1000).toISOString(); };
  const thread = (id: string, ...notes: unknown[]) => { w.gitlab.discussions.push({ id, notes }); bump(); };
  const failed = (id: number) => { w.gitlab.pipelines = [{ id, sha: w.gitlab.mr.sha, status: "failed", web_url: "u" }]; w.gitlab.jobs[id] = [{ id: id * 10, name: "unit", stage: "test", web_url: "j", allow_failure: false, status: "failed" }]; w.gitlab.traces[id * 10] = "boom"; bump(); };
  let seen = 0;
  beforeEach(() => { seen = 0; });
  /** Lets the agent finish, polls, and returns what reached it since the last call. */
  const after = async () => { await w.broadcast("session.execution.succeeded", "s1"); await ia.command("s1", "poll"); await w.settle(); const n = w.delivered().slice(seen); seen = w.delivered().length; return n; };
  const view = () => ia.rpc.summary!({ sessionID: "s1" });

  test("a user rule mutes that author's thread, replies included, and nothing else; the counts stay (F5)", async () => {
    await ia.command("s1", "mute user ci-helper");
    thread("T1", note("lint says no", "ci-helper"), note("I agree"));
    expect(await after()).toHaveLength(0);
    thread("T2", note("please rename"), note("me too", "ci-helper"));
    const got = await after();
    expect(got).toHaveLength(1); expect(got[0]!.text).toContain("Review thread T2"); expect(got[0]!.text).not.toContain("Review thread T1");
    await new Promise((r) => setTimeout(r, 20));
    expect((await view()).mr.comments).toBe(2);
    expect((await ia.rpc.threads!({ sessionID: "s1" })).threads).toHaveLength(2);
  });
  test("F1: removing a rule replays nothing; a later comment is judged by the rules then in force", async () => {
    await ia.command("s1", "mute user ci-helper");
    thread("T1", note("muted", "ci-helper"));
    expect(await after()).toHaveLength(0);
    await ia.command("s1", "unmute a1");
    expect(await after()).toHaveLength(0);
    w.gitlab.discussions[0].notes.push(note("a new one")); bump();
    expect(await after()).toHaveLength(1);
  });
  test("a bot rule mutes a bot's thread and not a person's", async () => {
    await ia.command("s1", "mute bots");
    thread("T1", note("automatic", "ci-helper"));
    expect(await after()).toHaveLength(0);
    thread("T2", note("by hand"));
    expect((await after())[0]!.text).toContain("by hand");
    expect(w.gitlab.calls.filter((c) => c === "GET /users/11")).toHaveLength(1); // asked once
  });
  test("a text rule judges the first comment of a thread", async () => {
    await ia.command("s1", "mute text coverage   report");
    thread("T1", note("Coverage   Report: 80%"));
    expect(await after()).toHaveLength(0);
    thread("T2", note("please look"), note("at the coverage   report"));
    expect(await after()).toHaveLength(1);
  });
  test("a rule added while the event waits applies to it", async () => {
    await w.broadcast("session.execution.started", "s1");
    thread("T1", note("automatic", "ci-helper")); await ia.command("s1", "poll"); await w.settle();
    await ia.command("s1", "mute user ci-helper");
    expect(await after()).toHaveLength(0);
  });
  test("F2: muted failures count no fix round; muted conflicts, passes and approvals say nothing", async () => {
    for (const e of ["ci-failed", "ci-passed", "conflicts", "approvals"]) await ia.command("s1", `mute event ${e}`);
    for (let i = 1; i <= 5; i++) { failed(i); expect(await after()).toHaveLength(0); }
    const status = async () => { const n = w.messages.length; await ia.command("s1", "status"); return w.messages.slice(n).map((m) => m.text).join(); };
    expect(await status()).toContain("attempts: 0/3");
    w.gitlab.pipelines = [{ id: 9, sha: "sha1", status: "success", web_url: "u" }]; w.gitlab.mr.has_conflicts = true; w.gitlab.mr.detailed_merge_status = "conflict"; w.gitlab.approved = true; bump();
    expect(await after()).toHaveLength(0);
    thread("T1", note("comments still come through"));
    expect(await after()).toHaveLength(1);
  });
  test("muting comments leaves CI through", async () => {
    await ia.command("s1", "mute event comments");
    thread("T1", note("hello"));
    expect(await after()).toHaveLength(0);
    failed(3);
    expect((await after())[0]!.text).toContain("Pipeline #3 failed");
  });
  test("F4: a merged merge request cannot be muted", async () => {
    for (const e of ["ci-failed", "ci-passed", "comments", "conflicts", "approvals"]) await ia.command("s1", `mute event ${e}`);
    w.gitlab.mr.state = "merged"; bump(); await after();
    expect(w.notices().filter((m) => m.text.includes("merged"))).toHaveLength(1);
  });
  test("F3: the status tool lists muted threads, marked", async () => {
    await ia.command("s1", "mute user ci-helper");
    thread("T1", note("automatic", "ci-helper")); thread("T2", note("by hand")); await after();
    const s = JSON.parse(await ia.tool("autofix_mr_status", "s1"));
    expect(s.unresolvedThreads.map((t: any) => [t.id, !!t.muted])).toEqual([["T1", true], ["T2", false]]);
  });
  test("F15: muted events are kept, at most 50, across restarts; status shows the count and the latest 5", async () => {
    await ia.command("s1", "mute user ci-helper");
    for (let i = 0; i < 53; i++) w.gitlab.discussions.push({ id: `M${i}`, notes: [note(`muted ${i}`, "ci-helper")] });
    bump(); await after();
    w.restart(); ia = await w.load(dir);
    const f = await ia.rpc.filters!({ sessionID: "s1" });
    expect(f.muted).toHaveLength(50); expect(f.mutedTotal).toBe(53);
    expect(f.muted[0]).toMatchObject({ mr: "!7", type: "comments", author: "ci-helper", rule: "user ci-helper" });
    await ia.command("s1", "status");
    const text = w.messages.at(-1)!.text;
    expect(text).toContain("muted events: 53");
    expect(text.match(/MR !7 comments by ci-helper/g)).toHaveLength(5);
  });
  test("F6: an invalid pattern in a config file shows in status and in the panel", async () => {
    writeFileSync(join(dir, ".opencode", "opencode-autofix.json"), JSON.stringify({ filters: { text: ["/(/"] } }));
    await ia.command("s1", "status");
    expect(w.messages.at(-1)!.text).toContain("invalid regular expression /(/");
    expect((await ia.rpc.filters!({ sessionID: "s1" })).errors.join("\n")).toContain("invalid regular expression /(/");
    await ia.command("s1", "mute text /(/");
    expect(w.messages.at(-1)!.text).toContain("invalid regular expression");
  });
  test("F17: a rule the agent added becomes the user's when the user adds it too", async () => {
    await ia.tool("autofix_add_filter", "s1", { type: "user", value: "bob" });
    await ia.command("s1", "mute user bob");
    expect(await ia.tool("autofix_remove_filter", "s1", { id: "a1" })).toContain("only the user can remove it");
  });
  test("F6: nested counts of an empty group compile at once", () => {
    const start = performance.now();
    for (const p of ["(((){1000}){1000}){1000}", "((((){1000}){1000}){1000}){1000}", "((^{0}){1000}){1000}"]) compilePattern(p);
    expect(performance.now() - start).toBeLessThan(500);
  });
  test("F8 and F13: commands list rules with ids and change only the app's", async () => {
    writeFileSync(join(dir, ".opencode", "opencode-autofix.json"), JSON.stringify({ filters: { users: ["ci-helper"] } }));
    await ia.command("s1", "mute event ci-passed");
    await ia.command("s1", "filter");
    const list = w.messages.at(-1)!.text;
    expect(list).toContain("p:user:ci-helper  user ci-helper  (project config, read-only)");
    expect(list).toContain("a1  event ci-passed  (yours)");
    await ia.command("s1", "unmute p:user:ci-helper");
    expect(w.messages.at(-1)!.text).toContain("project config file");
    await ia.command("s1", "unmute a1");
    expect(w.messages.at(-1)!.text).toContain("No longer muted: event ci-passed");
    await ia.command("s1", "resend edit on");
    expect((await ia.rpc.filters!({ sessionID: "s1" })).resend).toEqual({ onReopen: false, onEdit: true });
  });
  test("F11 data: recent authors, tagged bot or person; the panel's calls add, remove and switch", async () => {
    thread("T1", note("a", "ci-helper")); thread("T2", note("b")); await after();
    let f = await ia.rpc.filters!({ sessionID: "s1" });
    expect(f.authors).toContainEqual({ username: "ci-helper", bot: true });
    expect(f.authors).toContainEqual({ username: "person", bot: false });
    f = await ia.rpc.changeFilters!({ sessionID: "s1", add: { type: "user", value: "person" } });
    expect(f.rules.map((r: any) => [r.value, r.source, r.by])).toEqual([["person", "app", "user"]]);
    f = await ia.rpc.changeFilters!({ sessionID: "s1", remove: f.rules[0].id, resend: { onReopen: true } });
    expect(f.rules).toEqual([]); expect(f.resend.onReopen).toBe(true);
    expect(ia.rpc.changeFilters!({ sessionID: "s1", add: { type: "event", value: "x" } })).rejects.toThrow("unknown event type");
  });
  test("F16 to F18: the agent adds rules and removes only its own; every change is announced", async () => {
    await ia.command("s1", "mute user person");
    writeFileSync(join(dir, ".opencode", "opencode-autofix.json"), JSON.stringify({ filters: { bots: true } }));
    const announced = () => w.notices().filter((m) => m.text.includes("The agent"));
    expect(await ia.tool("autofix_add_filter", "s1", { type: "event", value: "ci-passed" })).toContain("a2");
    expect(announced()[0]!.text).toContain("event ci-passed"); expect(announced()[0]!.text).toContain("/autofix unmute a2"); expect(announced()[0]!.wakes).toBe(false);
    // The same rule as the user's stays the user's: adding it changes nothing, and the agent cannot remove it.
    expect(await ia.tool("autofix_add_filter", "s1", { type: "user", value: "person" })).toContain("already muted");
    expect(await ia.tool("autofix_remove_filter", "s1", { id: "a1" })).toContain("only the user can remove it");
    expect(await ia.tool("autofix_remove_filter", "s1", { id: "p:bots" })).toContain("config file");
    expect(await ia.tool("autofix_remove_filter", "s1", { id: "a2" })).toContain("removed");
    expect(announced()).toHaveLength(2); expect(announced()[1]!.text).toContain("/autofix mute event ci-passed");
    const list = JSON.parse(await ia.tool("autofix_list_filters", "s1"));
    expect(list.rules.map((r: any) => r.id)).toEqual(["p:bots", "a1"]);
    expect(list.resend).toEqual({ onReopen: false, onEdit: false });
    // The user removes any app rule, the agent's too.
    await ia.tool("autofix_add_filter", "s1", { type: "bots" });
    await ia.command("s1", "unmute a3");
    expect((await ia.rpc.filters!({ sessionID: "s1" })).rules.filter((r: any) => r.by === "agent")).toHaveLength(0);
  });
});

describe("detecting bots (4.4)", () => {
  const provider = (answers: Record<string, () => Response>) => {
    const asked: string[] = [];
    const server = Bun.serve({ port: 0, fetch: (req) => { const p = new URL(req.url).pathname.replace("/api/v4", ""); asked.push(p); return answers[p]?.() ?? new Response("{}", { status: 404 }); } });
    const url = `http://127.0.0.1:${server.port}`;
    return { gl: new GitLabProvider(new Http({ baseUrl: url, getToken: async () => "t" }), url), asked, stop: () => server.stop(true) };
  };
  test("GitLab's bot field decides, and is asked once", async () => {
    const p = provider({ "/users/1": () => Response.json({ bot: true }), "/users/2": () => Response.json({ bot: false }) });
    expect(await p.gl.isBot({ id: 1, username: "helper" })).toBe(true);
    expect(await p.gl.isBot({ id: 1, username: "helper" })).toBe(true);
    expect(await p.gl.isBot({ id: 2, username: "project_1_bot" })).toBe(false);
    expect(p.asked).toEqual(["/users/1", "/users/2"]);
    p.stop();
  });
  test("without the field or the call, the token bot names decide, and that is not cached for good", async () => {
    let field = false;
    const p = provider({ "/users/3": () => Response.json(field ? { bot: false } : {}) });
    for (const name of ["project_12_bot", "project_12_bot1", "group_3_bot_0a1b2c", "Project_1_Bot_ff"]) expect(await p.gl.isBot({ id: 99, username: name })).toBe(true);
    for (const name of ["projectbot", "my_project_1_bot", "group_x_bot", "robot"]) expect(await p.gl.isBot({ id: 98, username: name })).toBe(false);
    expect(await p.gl.isBot({ id: 3, username: "group_1_bot" })).toBe(true);
    field = true;
    const later = Date.now() + 10 * 60_000; const real = Date.now; Date.now = () => later;
    try { expect(await p.gl.isBot({ id: 3, username: "group_1_bot" })).toBe(false); } finally { Date.now = real; }
    p.stop();
  });
});

describe("one place for the desktop and the TUI", () => {
  test("what one surface saves through its server, another server process on the same state reads at once", async () => {
    const w = await startWorld();
    try {
      const dir = w.project("one");
      const tui = await w.load(dir); const desktop = await w.load(w.project("two"));
      await desktop.rpc.changeFilters!({ add: { type: "user", value: "sam" } });
      await desktop.rpc.changeFilters!({ resend: { onEdit: true } });
      await desktop.rpc.setSettings!({ defaultEnabled: true });
      const seen = JSON.stringify([await tui.rpc.filters!({}), await tui.rpc.settings!({})]);
      expect(seen).toContain('"sam"');
      expect(seen).toContain('"onEdit":true');
      expect(seen).toContain('"defaultEnabled":true');
    } finally { await w.stop(); }
  });
});

describe("bringing an unmuted rule back (the undo of the settings)", () => {
  test("the same rule returns with its id and author, so the agent can still remove its own", async () => {
    const w = await startWorld();
    try {
      const app = await w.load(w.project("one"));
      const rules = async () => ((await app.rpc.filters!({})) as any).rules;
      await app.rpc.changeFilters!({ add: { type: "user", value: "sam" } });
      await app.rpc.changeFilters!({ add: { type: "user", value: "kim" } });
      const [rule, other] = await rules();
      await app.rpc.changeFilters!({ remove: rule.id });
      await app.rpc.changeFilters!({ restore: { id: rule.id, type: "user", value: "sam", by: "agent" } });
      expect(await rules()).toEqual([{ id: rule.id, type: "user", value: "sam", by: "agent", source: "app" }, other]); // in its old place
    } finally { await w.stop(); }
  });
  test("refused: an id in use or never given out, and a malformed rule; the same rule twice stays one", () => {
    const dir = mkdtempSync(join(tmpdir(), "restore-"));
    const filters = makeFilters(new JsonStore(dir), () => ({ config: { resend: { onReopen: false, onEdit: false } } as any, errors: [], filters: [] }));
    const { rule: made } = filters.add("text", "coverage", "agent");
    const back = (o: Record<string, unknown>) => () => filters.restore({ id: made.id, type: "text", value: "coverage", by: "agent", ...o });
    expect(back({})).toThrow("is in use");
    filters.remove(made.id, "user");
    for (const bad of [{ id: "a99" }, { id: "g:text:coverage" }, { id: 1 }, { type: "nope" }, { value: "/(/" }, { value: 5 }, { type: "user", value: "@Sam" }, { by: "bot" }]) expect(back(bad)).toThrow("not a rule that can be restored");
    expect(filters.list(undefined)).toEqual([]);
    back({})();
    filters.remove(made.id, "agent"); // it is still the agent's own
    const again = filters.add("text", "coverage", "user").rule;
    back({})();
    expect(filters.list(undefined).map((r) => r.id)).toEqual([again.id]);
  });
  test("a refused change is a declared RPC error, so its message reaches the UI", async () => {
    const w = await startWorld();
    try {
      const app = await w.load(w.project("one"));
      const call = { error: (type: string, message: string, data: object) => ({ type, message, data }) };
      expect(await (app.rpc.changeFilters as any)({ add: { type: "text", value: "/(/" } }, call)).toMatchObject({ type: "refused", message: expect.stringContaining("invalid regular expression") });
    } finally { await w.stop(); }
  });
  test("the settings add no second rule for what the global config mutes everywhere; commands, tools and project configs are as before", async () => {
    const w = await startWorld();
    try {
      const dir = w.project("one");
      const global = join(w.root, "config", "opencode");
      mkdirSync(global, { recursive: true });
      writeFileSync(join(global, "opencode-autofix.json"), JSON.stringify({ filters: { users: ["ci-helper"] } }));
      mkdirSync(join(dir, ".opencode"), { recursive: true });
      writeFileSync(join(dir, ".opencode", "opencode-autofix.json"), JSON.stringify({ filters: { users: ["local-helper"] } }));
      const app = await w.load(dir);
      w.session("s1", dir);
      const add = async (value: string) => (await (app.rpc.changeFilters as any)({ sessionID: "s1", add: { type: "user", value } })).rules.map((r: any) => `${r.source} ${r.value}`);
      expect(await add("@CI-Helper")).toEqual(["global ci-helper", "project local-helper"]);
      // a project's rule does not reach other projects, so the app rule is still made
      expect(await add("local-helper")).toEqual(["global ci-helper", "project local-helper", "app local-helper"]);
      expect(await app.tool("autofix_add_filter", "s1", { type: "user", value: "ci-helper" })).toContain("muted user ci-helper");
    } finally { await w.stop(); }
  });
});
