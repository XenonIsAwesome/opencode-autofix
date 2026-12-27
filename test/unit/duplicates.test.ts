// OCAF-7: one event, one message (spec SPEC-notifications 3). Runs the real adapter on a fake host.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeKey } from "../../src/state";
import { startWorld, type World } from "../harness/plugin-host";

let w: World;
beforeEach(() => { w = startWorld(); });
afterEach(() => { w.stop(); });

const failing = () => { w.gitlab.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://p/5" }]; w.gitlab.jobs[5] = [{ id: 50, name: "unit", stage: "test", web_url: "http://j/50", allow_failure: false, status: "failed" }]; w.gitlab.traces[50] = "boom"; };
const note = (id: number, body: string, at = "2026-01-02T00:00:00Z", author = "reviewer") => ({ id, body, author: { username: author }, updated_at: at, resolvable: true, resolved: false });
const bump = () => { w.gitlab.mr.updated_at = new Date(Date.parse(w.gitlab.mr.updated_at) + 1000).toISOString(); };

describe("D1: exactly once", () => {
  test("two project directories open: one pipeline result, one message", async () => {
    failing();
    const a = w.project("a"), b = w.project("b");
    const ia = await w.load(a); await w.load(b);
    w.session("s1", a);
    await ia.command("s1", "on"); await w.broadcast("session.execution.succeeded", "s1"); await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(1);
  });
  test("two instances come back at once after a restart: one pipeline result, one message", async () => {
    const a = w.project("a"), b = w.project("b");
    let ia = await w.load(a);
    w.session("s1", a);
    await ia.command("s1", "on"); await w.settle();
    w.restart();
    failing();
    await w.load(b); ia = await w.load(a);
    await w.broadcast("session.execution.succeeded", "s1"); await w.settle(500);
    expect(w.delivered()).toHaveLength(1);
  });
  test("after a restart, activity reaches every instance and still nothing is replayed", async () => {
    failing();
    const a = w.project("a"), b = w.project("b");
    let ia = await w.load(a);
    w.session("s1", a);
    await ia.command("s1", "on"); await ia.command("s1", "poll"); await w.settle();
    w.restart();
    await w.load(b); ia = await w.load(a);
    await w.broadcast("session.execution.succeeded", "s1"); await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(0);
  });
});
describe("D2: one session", () => {
  test("activity in an older session does not take the merge request back", async () => {
    const a = w.project("a"); let ia = await w.load(a); w.session("s1", a); w.session("s2", a);
    await ia.command("s1", "on"); await w.settle(); await ia.command("s2", "on"); await w.settle();
    w.restart(); failing();
    ia = await w.load(a);
    await w.broadcast("session.execution.succeeded", "s1"); await w.settle(500);
    expect(w.delivered()).toHaveLength(0);
    await w.broadcast("session.execution.succeeded", "s2"); await w.settle(500);
    expect(w.delivered().map((m) => m.sessionID)).toEqual(["s2"]);
  });
});
/** A session with autofix on for a thread, delivered once; `again` lets the agent finish and polls, returning what reached it since. */
async function withThread(notes = [note(1, "rename it")]) {
  const a = w.project("a"); let ia = await w.load(a); w.session("s1", a);
  w.gitlab.discussions = [{ id: "T1", notes }];
  await ia.command("s1", "on"); await w.settle();
  let seen = w.delivered().length;
  const again = async () => { bump(); await w.broadcast("session.execution.succeeded", "s1"); for (let i = 0; i < 2; i++) { await ia.command("s1", "poll"); await w.settle(); } const n = w.delivered().slice(seen); seen = w.delivered().length; return n; };
  return { a, again, notes: () => w.gitlab.discussions[0].notes as any[], cmd: (t: string) => ia.command("s1", t), reload: async () => { w.restart(); seen = 0; ia = await w.load(a); } };
}
const resolve = (on: boolean) => { for (const n of w.gitlab.discussions[0].notes) n.resolved = on; };

describe("D4: what resends a thread", () => {
  test("an edit, resolving, unresolving, a push and a deleted latest comment do not; a new reply does, once", async () => {
    const t = await withThread([note(1, "rename it"), note(2, "please")]);
    expect(w.delivered()).toHaveLength(1);
    t.notes()[0].body = "rename it please"; t.notes()[0].updated_at = "2026-02-01T00:00:00Z"; expect(await t.again()).toHaveLength(0);
    resolve(true); t.notes()[0].updated_at = "2026-02-02T00:00:00Z"; expect(await t.again()).toHaveLength(0);
    resolve(false); t.notes()[0].updated_at = "2026-02-03T00:00:00Z"; expect(await t.again()).toHaveLength(0);
    w.gitlab.mr.sha = "sha2"; t.notes()[0].position = { new_path: "a.ts", new_line: 9 }; expect(await t.again()).toHaveLength(0);
    t.notes().pop(); expect(await t.again()).toHaveLength(0);
    t.notes().push(note(3, "and this too"));
    const got = await t.again();
    expect(got).toHaveLength(1); expect(got[0]!.text).toContain("and this too");
    expect(await t.again()).toHaveLength(0);
  });
  test("our own reply does not; a person's reply between the event and our reply does", async () => {
    const t = await withThread();
    t.notes().push(note(2, "wait, also this"), note(3, "done\n\n<!-- opencode-autofix -->", undefined, "bot"));
    const got = await t.again();
    expect(got).toHaveLength(1); expect(got[0]!.text).toContain("wait, also this");
    t.notes().push(note(4, "renamed\n\n<!-- opencode-autofix -->", undefined, "bot"));
    expect(await t.again()).toHaveLength(0);
  });
});
describe("D5: the two resend switches", () => {
  test("off by default; resend.onReopen sends a resolved thread that is unresolved", async () => {
    const t = await withThread();
    await t.cmd("resend reopen on");
    resolve(true); expect(await t.again()).toHaveLength(0);
    resolve(false); expect(await t.again()).toHaveLength(1);
    expect(await t.again()).toHaveLength(0);
    resolve(true); await t.again(); resolve(false); expect(await t.again()).toHaveLength(1); // every reopening
    await t.cmd("resend reopen off"); resolve(true); await t.again(); resolve(false); expect(await t.again()).toHaveLength(0);
  });
  test("resend.onEdit compares the text, never updated_at, and switching it on replays no old edit", async () => {
    const t = await withThread();
    t.notes()[0].body = "edited while off"; expect(await t.again()).toHaveLength(0);
    await t.cmd("resend edit on"); expect(await t.again()).toHaveLength(0);
    t.notes()[0].updated_at = "2026-03-01T00:00:00Z"; expect(await t.again()).toHaveLength(0); // only the time changed
    t.notes()[0].body = "edited while on";
    const got = await t.again();
    expect(got).toHaveLength(1); expect(got[0]!.text).toContain("edited while on");
    expect(await t.again()).toHaveLength(0);
  });
  test("F10: a value set in the app wins over the config file", async () => {
    const t = await withThread();
    writeFileSync(join(t.a, ".opencode", "opencode-autofix.json"), JSON.stringify({ resend: { onEdit: true } }));
    expect(await t.again()).toHaveLength(0);
    t.notes()[0].body = "v2"; expect(await t.again()).toHaveLength(1); // the file alone switches it on
    await t.cmd("resend edit off");
    t.notes()[0].body = "v3"; expect(await t.again()).toHaveLength(0);
  });
});
describe("D6: edited while waiting", () => {
  test("delivered once, with the newest text", async () => {
    const a = w.project("a"); const ia = await w.load(a); w.session("s1", a);
    await ia.command("s1", "on"); await w.settle();
    await w.broadcast("session.execution.started", "s1");
    w.gitlab.discussions = [{ id: "T1", notes: [note(1, "first wording")] }]; bump(); await ia.command("s1", "poll"); await w.settle();
    w.gitlab.discussions[0].notes[0].body = "second wording"; // the edit does not touch updated_at of the merge request
    expect(w.delivered()).toHaveLength(0);
    await w.broadcast("session.execution.succeeded", "s1"); await w.settle();
    expect(w.delivered()).toHaveLength(1);
    expect(w.delivered()[0]!.text).toContain("second wording"); expect(w.delivered()[0]!.text).not.toContain("first wording");
  });
});
describe("D1 and D3: races and several writers", () => {
  test("a slow forge answering while another poll delivers does not undo what was saved", async () => {
    const t = await withThread();
    w.gitlab.slowThreads = 200;
    t.notes().push(note(2, "one more")); bump();
    await w.broadcast("session.execution.succeeded", "s1");
    await Promise.all([t.cmd("poll"), t.cmd("poll"), t.cmd("poll")]); await w.settle(400);
    w.gitlab.slowThreads = 0;
    await t.again();
    expect(w.delivered().filter((m) => m.text.includes("one more"))).toHaveLength(1);
  });
  test("two processes over one state directory: each event once, and only one holds the merge request", async () => {
    const a = w.project("a"); w.session("s1", a);
    const one = await w.load(a); const two = await w.load(a); // two instances of one directory: what a second opencode process looks like to the state
    await one.command("s1", "on"); await w.settle();
    failing(); bump();
    await Promise.all([one.command("s1", "poll"), two.command("s1", "poll")]); await w.settle(300);
    expect(w.delivered()).toHaveLength(1);
  });
});
describe("D2: activity never takes over", () => {
  test("restoring a second session leaves the merge request with the first", async () => {
    const a = w.project("a"); const ia = await w.load(a); w.session("s1", a); w.session("s2", a);
    await ia.command("s1", "default on"); await ia.command("s1", "on"); await w.settle();
    await w.broadcast("session.execution.succeeded", "s2"); // on by default, but s1 has it
    failing(); bump(); await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered().map((m) => m.sessionID)).toEqual(["s1"]);
    expect((await ia.rpc.summary!({ sessionID: "s2" })).enabled).toBe(false);
  });
  test("a deleted session's claim is free", async () => {
    const a = w.project("a"); let ia = await w.load(a); w.session("s1", a); w.session("s2", a);
    await ia.command("s1", "default on"); await ia.command("s1", "on"); await w.settle();
    w.restart(); w.forgetSession("s1"); failing(); bump();
    ia = await w.load(a);
    await w.broadcast("session.execution.succeeded", "s2"); await w.settle(400);
    expect(w.delivered().map((m) => m.sessionID)).toEqual(["s2"]);
  });
  test("/autofix off in one instance stops a watcher in another", async () => {
    const a = w.project("a"); w.session("s1", a);
    const one = await w.load(a); const two = await w.load(a);
    await one.command("s1", "on"); await w.settle();
    await two.command("s1", "off"); await w.settle();
    failing(); bump(); await one.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(0);
  });
});
describe("D7 and D8", () => {
  test("pipeline results once per pipeline and result, also across restarts", async () => {
    failing();
    const a = w.project("a"); let ia = await w.load(a); w.session("s1", a);
    await ia.command("s1", "on"); await w.settle();
    w.gitlab.pipelines = [{ id: 6, sha: "sha1", status: "success", web_url: "http://p/6" }]; bump();
    await w.broadcast("session.execution.succeeded", "s1"); await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(2);
    w.restart(); ia = await w.load(a);
    await w.broadcast("session.execution.succeeded", "s1"); await ia.command("s1", "poll"); await w.settle();
    w.gitlab.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://p/5" }]; bump();
    await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(0);
  });
  test("a failed approvals read says nothing about approvals and keeps the saved value", async () => {
    const t = await withThread([]);
    w.gitlab.approved = true; expect((await t.again()).filter((m) => /approved/.test(m.text))).toHaveLength(1);
    w.gitlab.approvalsFail = true; expect(await t.again()).toHaveLength(0);
    w.gitlab.approvalsFail = false; expect(await t.again()).toHaveLength(0);
    w.gitlab.approved = false; expect((await t.again())[0]?.text).toContain("Approval was removed");
  });
});
describe("D9: notices once per cause", () => {
  const count = (re: RegExp) => w.notices().filter((m) => re.test(m.text)).length;
  test("an expired login once across instances and restarts, again after it worked in between", async () => {
    const a = w.project("a"), b = w.project("b"); w.session("s1", a); w.session("s2", b);
    let ia = await w.load(a); const ib = await w.load(b);
    await ia.command("s1", "on"); await w.settle();
    w.gitlab.fault = { status: 401 };
    await ia.command("s1", "poll"); await ib.command("s2", "on"); await ib.command("s2", "poll"); await ia.command("s1", "poll"); await w.settle();
    expect(count(/authentication expired/)).toBe(1);
    w.restart(); ia = await w.load(a); await ia.command("s1", "poll"); await w.settle();
    expect(count(/authentication expired/)).toBe(0);
    w.gitlab.fault = undefined; w.restart(); ia = await w.load(a); await ia.command("s1", "poll"); await w.settle(); // signed in again
    w.gitlab.fault = { status: 401 }; await ia.command("s1", "poll"); await w.settle();
    expect(count(/authentication expired/)).toBe(1);
  });
  test("a merged merge request once, also after a restart; a typed command always answers, once", async () => {
    const a = w.project("a"); w.session("s1", a); let ia = await w.load(a);
    await ia.command("s1", "on"); await w.settle();
    w.gitlab.mr.state = "merged"; bump(); await ia.command("s1", "poll"); await w.settle();
    expect(count(/merged/)).toBe(1);
    w.restart(); ia = await w.load(a); await w.broadcast("session.execution.succeeded", "s1"); await ia.command("s1", "poll"); await w.settle();
    expect(count(/merged\./)).toBe(0);
    const before = w.messages.length; await ia.command("s1", "filter"); await ia.command("s1", "filter"); await w.settle();
    expect(w.messages.length - before).toBe(2);
  });
});
describe("D10: upgrading from 0.0.8", () => {
  test("old handled entries, toggles and added merge requests are kept; nothing is sent again", async () => {
    failing();
    w.gitlab.discussions = [{ id: "T1", notes: [note(1, "old one", "2026-01-05T00:00:00Z"), note(2, "old two", "2026-01-06T00:00:00Z")] }, { id: "T2", notes: [note(3, "resolved one")] }];
    w.gitlab.discussions[1].notes[0].resolved = true;
    const a = w.project("a"); w.session("s1", a);
    // What 0.0.8-test left behind: the handled ids name the last note of each delivered thread, with its updated_at of then.
    const gitlabUrl = execFileSync("git", ["remote", "get-url", "origin"], { cwd: a, encoding: "utf8" }).trim();
    const key = `${new URL(gitlabUrl).host}/g/p!7`;
    w.write(`mr-${safeKey(key)}.json`, { handled: ["pipeline:5:failed", "note:2:2026-01-01T00:00:00Z", "note:3:2026-01-01T00:00:00Z"], failures: { count: 1 }, hadFailure: false, approved: false, resolvedThreads: ["T2"] });
    w.write("toggles.json", { [`s1|${realpathSync(a)}|feat`]: true });
    w.write("extras.json", { s1: [{ path: "g/p", number: 9, by: "user", on: false }] });
    const ia = await w.load(a);
    await w.broadcast("session.execution.succeeded", "s1"); await ia.command("s1", "poll"); await w.settle(500);
    expect(w.delivered()).toHaveLength(0);
    const view = await ia.rpc.summary!({ sessionID: "s1" });
    expect(view.enabled).toBe(true); expect(view.mrs.map((m: any) => m.mr.number)).toEqual([7, 9]);
    w.gitlab.discussions[0].notes.push(note(4, "new reply")); bump(); await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(1); expect(w.delivered()[0]!.text).toContain("new reply");
  });
});

describe("D1: waiting through a restart", () => {
  /** Autofix on with a running pipeline and a busy session; `change` happens, is polled, and opencode restarts before the session is idle again. */
  async function restartWhileBusy(change: () => void) {
    w.gitlab.pipelines = [{ id: 5, sha: "sha1", status: "running", web_url: "http://p/5" }];
    const a = w.project("a"); let ia = await w.load(a); w.session("s1", a);
    await ia.command("s1", "on"); await w.settle();
    await w.broadcast("session.execution.started", "s1");
    change(); bump(); await ia.command("s1", "poll"); await w.settle(); await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(0);
    w.restart(); ia = await w.load(a);
    const poll = async () => { await w.broadcast("session.execution.succeeded", "s1"); for (let i = 0; i < 2; i++) { await ia.command("s1", "poll"); await w.settle(); } };
    await poll();
    return { poll };
  }
  test("a passed pipeline still arrives, once", async () => {
    const t = await restartWhileBusy(() => { w.gitlab.pipelines[0]!.status = "success"; });
    await t.poll();
    expect(w.delivered()).toHaveLength(1); expect(w.delivered()[0]!.text).toContain("passed");
  });
  test("an approval still arrives, once", async () => {
    const t = await restartWhileBusy(() => { w.gitlab.approved = true; });
    await t.poll();
    expect(w.delivered()).toHaveLength(1); expect(w.delivered()[0]!.text).toContain("approved");
  });
});

describe("D2: a fork branch whose merge request is upstream", () => {
  test("the branch's session and one that adds it upstream: the older one stops getting events", async () => {
    w.gitlab.fork = true;
    const a = w.project("a"), b = w.project("b");
    execFileSync("git", ["checkout", "-q", "-b", "other"], { cwd: b });
    const ia = await w.load(a), ib = await w.load(b); w.session("s1", a); w.session("s2", b);
    await ia.command("s1", "on"); await w.settle();
    await ib.command("s2", "add g/up!7"); await ib.command("s2", "on"); await w.settle();
    failing(); bump();
    await ia.command("s1", "poll"); await ib.command("s2", "poll"); await w.settle(300);
    expect(w.delivered().map((m) => m.sessionID)).not.toContain("s1"); // s2 switched it on last (its added merge request polls on its own timer)
  });
  test("what was handled under the old key is not sent again", async () => {
    w.gitlab.fork = true; failing();
    const host = new URL(w.url).host;
    w.write(`mr-${safeKey(`${host}/g/p!7`)}.json`, { handled: ["pipeline:5:failed"], failures: { count: 1 }, hadFailure: true });
    const a = w.project("a"); const ia = await w.load(a); w.session("s1", a);
    await ia.command("s1", "on"); await ia.command("s1", "poll"); await w.settle();
    expect(w.delivered()).toHaveLength(0);
  });
});
describe("D1: separate processes", () => {
  test("two processes over one state directory claim each event once", async () => {
    const dir = join(w.root, "claims");
    const run = async () => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "../harness/claim-process.ts"), dir, "300"], { stdout: "pipe", stderr: "inherit" });
      const out = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      return JSON.parse(out) as string[];
    };
    const [one, two] = await Promise.all([run(), run()]);
    expect([...one!, ...two!].sort()).toEqual(Array.from({ length: 300 }, (_, i) => `e${i}`).sort());
  });
});

describe("D2: the user's add takes over", () => {
  test("a merge request added in one session moves to the session of the same directory where the user adds it", async () => {
    const a = w.project("a"); const ia = await w.load(a); w.session("s1", a); w.session("s2", a);
    await ia.command("s1", "on"); await ia.command("s1", "add 9"); await w.settle();
    await ia.command("s2", "add 9"); await w.settle();
    expect(w.messages.filter((m) => m.sessionID === "s2").map((m) => m.text).join("\n")).not.toContain("watched by another session");
  });
});
