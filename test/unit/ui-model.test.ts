import { describe, expect, test } from "bun:test";
import { bucketLook, ciLook, ciPanel, ciSummaryText, COLORS, entriesOf, mrIcon, mrName, mrRef, mrShortId } from "../../src/ui/model";

describe("naming merge requests of other projects", () => {
  const own = { number: 7, title: "t", url: "u", state: "open" as const };
  const foreign = { ...own, ref: "x/other!7", project: "x/other", added: true };
  test("a merge request of the session's project keeps its short form, one of another project names its project", () => {
    expect([mrRef(own), mrName(own), mrShortId(own)]).toEqual(["7", "!7", "#7"]); // also what an older plugin version sends (no ref)
    expect(mrShortId({ ...foreign, project: "grp/sub/deep-proj" })).toBe("deep-proj #7"); // only the project's name, not the group path
    expect([mrRef(foreign), mrName(foreign), mrShortId(foreign)]).toEqual(["x/other!7", "other!7", "other #7"]);
  });
});

describe("sidebar presentation rules", () => {
  test("MR icon color: open green, merged purple, closed red, and the shapes differ", () => {
    expect(mrIcon("open").color).toBe(COLORS.green);
    expect(mrIcon("merged").color).toBe(COLORS.purple);
    expect(mrIcon("closed").color).toBe(COLORS.red);
    expect(new Set(["open", "merged", "closed"].map((s) => mrIcon(s as any).tui)).size).toBe(3);
  });
  test("CI indicator states match the request", () => {
    expect(ciLook("unknown")).toEqual({ color: COLORS.gray, hollow: true, breathing: false, icon: "dot" });
    expect(ciLook("running")).toEqual({ color: COLORS.blue, hollow: false, breathing: true, icon: "dot" });
    expect(ciLook("stuck")).toEqual({ color: COLORS.yellow, hollow: false, breathing: false, icon: "dot" });
    expect(ciLook("running-failing")).toEqual({ color: COLORS.red, hollow: false, breathing: true, icon: "dot" });
    expect(ciLook("failed")).toEqual({ color: COLORS.red, hollow: false, breathing: false, icon: "fail" }); // static red = the fail icon
    expect(ciLook("passed")).toEqual({ color: COLORS.green, hollow: false, breathing: false, icon: "pass" }); // static green = the pass icon
  });
  test("the checks panel buckets use the same color logic as the indicator", () => {
    expect(bucketLook("inProgress")).toEqual(ciLook("running")); // blue, breathing
    expect(bucketLook("passed")).toEqual(ciLook("passed"));
    expect(bucketLook("failed")).toEqual(ciLook("failed"));
    expect(bucketLook("skipped").hollow).toBe(true);
  });
});

describe("checks panel content", () => {
  const counts = { inProgress: 14, passed: 3, skipped: 2, failed: 0, allowedToFail: 0 };
  test("failures: the failed jobs are listed and one summary line follows", () => {
    const p = ciPanel({ pipelineUrl: "p", failed: [{ name: "build", url: "j" }], counts: { ...counts, failed: 1 } });
    expect(p.failed).toEqual([{ name: "build", url: "j" }]); expect(p.rows).toEqual([]); expect(p.summary).toBe("14 in progress, 3 passed, 2 skipped"); expect(p.pipelineUrl).toBe("p");
  });
  test("no failures: one row per non-empty bucket, no summary line", () => {
    const p = ciPanel({ failed: [], counts: { inProgress: 2, passed: 2, skipped: 0, failed: 0, allowedToFail: 0 } });
    expect(p.rows.map((r) => `${r.label} ${r.count}`)).toEqual(["In progress 2", "Passed 2"]); expect(p.summary).toBe("");
  });
  test("no detail", () => { expect(ciPanel(undefined).failed).toEqual([]); expect(ciSummaryText(undefined)).toBe(""); });
  test("entriesOf: mrs of the session, else the single mr of an older plugin", () => {
    const mr = { number: 1, title: "t", url: "u", state: "open" as const };
    expect(entriesOf(undefined)).toEqual([]);
    expect(entriesOf({ enabled: false, status: "off", ci: "passed", ciLabel: "x", mr })[0]!.mr).toBe(mr);
    expect(entriesOf({ enabled: false, status: "off", ci: "passed", ciLabel: "x", mr, mrs: [{ mr, ci: "failed", ciLabel: "y" }, { mr: { ...mr, number: 2 }, ci: "passed", ciLabel: "z" }] })).toHaveLength(2);
  });
});

import { lineRange, metaParts } from "../../src/ui/model";
describe("comments in the meta line", () => {
  const mr = { number: 29, title: "t", url: "u", state: "open" as const, additions: 370, deletions: 47, comments: 1 };
  test("order is id, additions, deletions, comments; zero comments hides the part", () => {
    expect(metaParts(mr).map((p) => p.text)).toEqual(["#29", "+370", "-47", "1"]);
    expect(metaParts({ ...mr, comments: 0 }).map((p) => p.kind)).toEqual(["id", "additions", "deletions"]);
    expect(metaParts({ ...mr, additions: undefined, deletions: undefined, comments: undefined }).map((p) => p.kind)).toEqual(["id"]);
  });
  test("line ranges", () => { expect([lineRange(4, 8), lineRange(4), lineRange(4, 4), lineRange()]).toEqual(["Lines 4–8", "Line 4", "Line 4", ""]); });
});

import { hostComment, onLines } from "../../src/ui/model";
describe("review window comments", () => {
  const t = { id: "T1", resolved: false, file: "src/a.ts", line: 4, endLine: 8, notes: [{ id: 1, author: "x", body: "test", updatedAt: "", url: "http://g/mr#note_1" }, { id: 2, author: "y", body: "ok", updatedAt: "", url: "http://g/mr#note_2" }] };
  test("text and which threads qualify", () => {
    expect(hostComment(t)).toBe("@x: test\n\n@y: ok");
    expect(onLines([t, { ...t, id: "T2", file: undefined }, { ...t, id: "T3", line: undefined }]).map((x) => x.id)).toEqual(["T1"]);
  });
});

import { unresolved } from "../../src/ui/model";
test("unresolved keeps open resolvable threads only", () => {
  const t = (id: string, resolvable: boolean, resolved: boolean) => ({ id, resolvable, resolved, notes: [] });
  expect(unresolved([t("a", true, false), t("b", true, true), t("c", false, false)]).map((x) => x.id)).toEqual(["a"]);
});

import { authorLabel } from "../../src/ui/model";
test("author label", () => {
  expect(authorLabel({ author: "xenon", name: "Xenon Is Awesome" })).toEqual({ name: "Xenon Is Awesome", user: "@xenon", initials: "XI" });
  expect(authorLabel({ author: "xenon" })).toEqual({ name: "xenon", initials: "X", user: undefined });
  expect(authorLabel({ author: "", name: "" }).initials).toBe("?");
});

import { wrapText } from "../../src/ui/model";
describe("wrapText", () => {
  test("wraps on words, keeps line breaks, cuts with an ellipsis", () => {
    expect(wrapText("one two three four", 9, 5)).toEqual(["one two", "three", "four"]);
    expect(wrapText("a\n\nb", 20, 5)).toEqual(["a", "", "b"]);
    expect(wrapText("aaaa bbbb cccc dddd eeee", 9, 2)).toEqual(["aaaa bbbb", "cccc ddd…"]);
    expect(wrapText("x".repeat(25), 10, 5)).toEqual(["xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"]);
    expect(wrapText("", 10, 3)).toEqual([]);
  });
});

import { diffRows } from "../../src/ui/model";
describe("diffRows", () => {
  const patch = ["diff --git a/a.ts b/a.ts", "index 1..2 100644", "--- a/a.ts", "+++ b/a.ts", "@@ -1,4 +1,5 @@", " ctx1", "-old2", "-old3", "+new2", "+new3", "+new4", " ctx5", ""].join("\n");
  test("unified: removed rows come first, then the added ones", () => {
    // rows: 0 ctx1 | 1 old2 | 2 old3 | 3 new2 | 4 new3 | 5 new4 | 6 ctx5   (new lines: 1, -, -, 2, 3, 4, 5)
    expect(diffRows(patch, "unified", 2, 3)).toEqual([3, 4]);
    expect(diffRows(patch, "unified", 1, 1)).toEqual([0, 0]);
    expect(diffRows(patch, "unified", 4, 5)).toEqual([5, 6]);
    expect(diffRows(patch, "unified", 9, 12)).toBeUndefined();
  });
  test("split: the removed lines share rows with the added ones", () => {
    // rows: 0 ctx1 | 1 old2/new2 | 2 old3/new3 | 3 -/new4 | 4 ctx5
    expect(diffRows(patch, "split", 2, 3)).toEqual([1, 2]);
    expect(diffRows(patch, "split", 4, 5)).toEqual([3, 4]);
  });
  test("a second hunk restarts at its own line number", () => {
    const two = patch + ["@@ -20,2 +21,2 @@", " keep", "-x", "+y", ""].join("\n");
    expect(diffRows(two, "unified", 22, 22)).toEqual([9, 9]);
  });
});
