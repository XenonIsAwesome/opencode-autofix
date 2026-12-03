import { describe, expect, test } from "bun:test";
import { buildEvents, MARKER, withMarker, type Snapshot } from "../../src/core/detect";
import { renderBatch } from "../../src/core/templates";

const repo = { host: "h", path: "g/p" };
const cr = (o: any = {}) => ({ repo, number: 56, title: "t", url: "http://x/mr/56", state: "open" as const, sourceBranch: "fix", targetBranch: "main", headSha: "bbbbbbb", updatedAt: "u1", hasConflicts: false, approved: false, ...o });
const job = (o: any = {}) => ({ id: 1, name: "test", stage: "test", url: "j", allowFailure: false, status: "failed", logTail: "boom", ...o });
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({ cr: cr(), failedJobs: [], threads: [], ...o });
const none = new Set<string>();
const prev = { hadFailure: false };

describe("buildEvents (spec 3)", () => {
  test("failed head pipeline with blocking job", () => {
    const e = buildEvents(snap({ headPipeline: { id: 9, sha: "bbbbbbb", status: "failed", url: "p" }, failedJobs: [job()] }), none, prev);
    expect(e.map((x) => x.id)).toEqual(["pipeline:9:failed"]);
  });
  test("the MR's pipeline counts even when it ran on another commit (merge-request / merged-results pipelines)", () => {
    const e = buildEvents(snap({ headPipeline: { id: 8, sha: "merge-commit", status: "failed", url: "p" }, failedJobs: [job()] }), none, prev);
    expect(e.map((x) => x.id)).toEqual(["pipeline:8:failed"]);
  });
  test("allow_failure jobs alone do not trigger a fix", () => {
    expect(buildEvents(snap({ headPipeline: { id: 9, sha: "bbbbbbb", status: "failed", url: "p" }, failedJobs: [job({ allowFailure: true })] }), none, prev)).toEqual([]);
  });
  test("pass notice only after a transition or earlier failure", () => {
    const p = { id: 10, sha: "bbbbbbb", status: "success" as const, url: "p" };
    expect(buildEvents(snap({ headPipeline: p }), none, prev)).toEqual([]);
    expect(buildEvents(snap({ headPipeline: p }), none, { hadFailure: false, headPipelineStatus: { id: 10, status: "running" } })).toHaveLength(1);
    expect(buildEvents(snap({ headPipeline: p }), none, { hadFailure: true })).toHaveLength(1);
  });
  test("marked notes are ignored; human last word counts; resolved skipped", () => {
    const note = (id: number, body: string, author = "bob") => ({ id, author, body, updatedAt: "t", isSelf: author === "bot" });
    const th = (id: string, notes: any[], resolved = false) => ({ id, resolved, resolvable: true, notes });
    const e = buildEvents(snap({ threads: [
      th("a", [note(1, "fix"), note(2, withMarker("done"), "bot")]),
      th("b", [note(3, "please rename")]),
      th("c", [note(4, "old")], true),
      th("d", [note(5, "q"), note(6, "thanks?", "bob")]),
    ] }), none, prev);
    expect(e.map((x: any) => x.threadId)).toEqual(["b", "d"]);
    expect((e[1] as any).text).toContain("bob: q");
  });
  test("own unmarked comment from the web UI is an instruction", () => {
    const e = buildEvents(snap({ threads: [{ id: "z", resolved: false, resolvable: true, notes: [{ id: 1, author: "bot", body: "do X", updatedAt: "t", isSelf: true }] }] }), none, prev);
    expect(e).toHaveLength(1);
  });
  test("conflict, merged, handled ids filtered", () => {
    expect(buildEvents(snap({ cr: cr({ hasConflicts: true }) }), none, prev)[0].id).toBe("conflict:bbbbbbb");
    expect(buildEvents(snap({ cr: cr({ hasConflicts: true }) }), new Set(["conflict:bbbbbbb"]), prev)).toEqual([]);
    const m = buildEvents(snap({ cr: cr({ state: "merged" }) }), none, prev);
    expect(m).toMatchObject([{ kind: "notice", id: "mr-state:merged" }]);
  });
  test("approval change is a notice", () => {
    expect(buildEvents(snap({ cr: cr({ approved: true }) }), none, { hadFailure: false, approved: false })).toHaveLength(1);
  });
});

describe("templates (spec 8)", () => {
  test("pipeline failure message matches the spec shape", () => {
    const events = buildEvents(snap({ headPipeline: { id: 1234, sha: "bbbbbbb", status: "failed", url: "p" }, failedJobs: [job({ name: "test:unit", logTail: "l1\nl2" })] }), none, prev);
    const msg = renderBatch(events, { number: 56, branch: "fix", headSha: "bbbbbbb", url: "http://x/mr/56", tailLines: 200 });
    expect(msg).toContain("[opencode-autofix] MR !56");
    expect(msg).toContain("Pipeline #1234 failed");
    expect(msg).toContain("- test:unit (stage: test)");
    expect(msg).toContain("autofix_comment");
    expect(msg).not.toContain(MARKER);
  });
  test("thread message tells the agent when to resolve", () => {
    const msg = renderBatch([{ kind: "thread", id: "n", threadId: "T1", author: "bob", text: "bob: rename", file: "a.ts", line: 3 }], { number: 1, branch: "b", headSha: "abcdefgh", url: "u", tailLines: 1 });
    expect(msg).toContain("autofix_reply"); expect(msg).toContain("autofix_resolve_thread"); expect(msg).toContain("a.ts:3");
  });
});
