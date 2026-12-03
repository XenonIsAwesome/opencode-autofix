// End-to-end with a REAL opencode and a fake GitLab + mock model. Run: OPENCODE_BIN=<path> bun test test/e2e
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startMock, type Rule } from "../harness/mock-llm";
import { newWorld, startFakeGitLab, type FakeWorld } from "../harness/fake-gitlab";
import { startRig, waitFor, type Rig } from "../harness/opencode";

const BIN = process.env.OPENCODE_BIN;
const PORT = Number(process.env.RIG_PORT ?? 4650);
const d = BIN ? describe : describe.skip; // not run without a binary; reported as not run, never faked

// v2 exposes plugin tools to the model only inside Code Mode: `await tools.<name>({...})` through the `execute` tool.
const code = (src: string) => ({ tools: [{ name: "execute", args: { code: src } }] });
const rules: Rule[] = [
  { when: (c) => c.lastTool !== undefined, reply: { text: "done" } },
  { when: (c) => c.lastUser.includes("Pipeline #5 failed"), reply: code(`return await tools.autofix_comment({ body: "Fixed the failing test." });`) },
  { when: (c) => c.lastUser.includes("Review thread T1"), reply: code(`await tools.autofix_reply({ threadId: "T1", body: "Renamed." }); return await tools.autofix_resolve_thread({ threadId: "T1" });`) },
];

d(`e2e on ${BIN}`, () => {
  let w: FakeWorld; let gl: ReturnType<typeof startFakeGitLab>; let llm: ReturnType<typeof startMock>; let rig: Rig; let sid: string;
  // The command route names its field `command` on 2.0.0 and `name` on 2.4.x.
  const cmd = async (text: string) => {
    const r = await rig.api("POST", `/api/session/${sid}/command`, { name: "autofix", text });
    if (r?._tag === "InvalidRequestError") return rig.api("POST", `/api/session/${sid}/command`, { command: "autofix", text });
    return r;
  };
  const inbox = async () => (await rig.api("GET", `/api/session/${sid}/inbox`)).data ?? [];
  beforeAll(async () => {
    w = newWorld(); gl = startFakeGitLab(w); llm = startMock(rules);
    rig = await startRig({ bin: BIN!, bundle: "dist/opencode-autofix.js", gitlabUrl: gl.url, mockUrl: llm.url, port: PORT });
    sid = (await rig.api("POST", "/api/session", {})).data.id;
  }, 60_000);
  afterAll(async () => { await rig?.stop(); gl?.stop(); llm?.stop(); });

  test("plugin loads and registers the command", async () => {
    await waitFor("command", async () => ((await rig.api("GET", "/api/command")).data ?? []).some((c: any) => c.name === "autofix"));
  });
  test("negative: with autofix off a failed pipeline reaches neither the agent nor GitLab", async () => {
    w.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://p/5" }]; w.jobs[5] = [{ id: 50, name: "unit", stage: "test", web_url: "http://j/50", allow_failure: false, status: "failed" }]; w.traces[50] = "FAIL expected 1 got 2";
    await new Promise((r) => setTimeout(r, 3000));
    expect(llm.seen.some((s) => s.lastUser.includes("Pipeline #5 failed"))).toBe(false);
    expect(w.posted).toHaveLength(0);
  });
  test("autofix on: failed pipeline is delivered, the agent comments through the plugin tool with the marker", async () => {
    await cmd("on");
    await waitFor("agent comment", () => w.posted.some((p) => p.path.endsWith("/notes") && String(p.body.body).includes("Fixed the failing test")), 60_000);
    const body = String(w.posted.find((p) => String(p.body.body).includes("Fixed"))!.body.body);
    expect(body).toContain("<!-- opencode-autofix -->");
    const told = llm.seen.find((s) => s.lastUser.includes("Pipeline #5 failed"))!;
    expect(told.lastUser).toContain("FAIL expected 1 got 2");
    // v2 exposes plugin tools to the model through the Code Mode catalog (pinned), not as top-level function tools.
    expect(JSON.stringify(told.body)).toContain("autofix_comment");
  }, 90_000);
  // Waits until the model has made no new request for 3 s (the agent turn is over).
  const settle = async () => { let n = -1; while (n !== llm.seen.length) { n = llm.seen.length; await new Promise((r) => setTimeout(r, 3000)); } };
  test("the marked comment and the handled pipeline cause no second delivery", async () => {
    await settle();
    const before = llm.seen.length;
    await cmd("poll"); await settle();
    expect(llm.seen.length).toBe(before);
  }, 60_000);
  test("review thread from another user: reply with marker, then resolve", async () => {
    w.mr.updated_at = "2026-01-02T00:00:00Z";
    w.discussions = [{ id: "T1", notes: [{ id: 1, body: "please rename foo", author: { username: "reviewer" }, updated_at: "2026-01-02T00:00:00Z", resolvable: true, resolved: false, position: { new_path: "a.ts", new_line: 3 } }] }];
    await cmd("poll");
    await waitFor("reply and resolve", () => w.posted.some((p) => p.path.endsWith("/discussions/T1")) && w.posted.some((p) => p.path.endsWith("/discussions/T1/notes")), 60_000);
    expect(String(w.posted.find((p) => p.path.endsWith("/T1/notes"))!.body.body)).toContain("<!-- opencode-autofix -->");
    expect(w.discussions[0].notes.every((n: any) => n.resolved)).toBe(true);
  }, 90_000);
  test("MR merged: autofix switches off", async () => {
    w.mr.state = "merged"; w.mr.updated_at = "2026-01-03T00:00:00Z";
    await cmd("poll");
    await waitFor("off notice", async () => (await inbox()).some((i: any) => String(i.payload?.text).includes("merged")) || rig.stateLog().includes("merged"), 20_000);
    expect(rig.stateLog()).toContain("merged");
  }, 40_000);
});
