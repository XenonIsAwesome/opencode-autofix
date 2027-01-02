import { describe, expect, test } from "bun:test";
import { authorSuggestions, bucketLook, canEnable, ciLook, ciPanel, ciSummaryText, COLORS, createSettings, entriesOf, eventCount, eventRows, mrIcon, mrName, mrRef, mrShortId, ruleCount, ruleRows, tabTitle, type FilterView } from "../../src/ui/model";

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

import { createCollapse } from "../../src/ui/model";
describe("createCollapse", () => {
  test("resolved threads start folded, open ones unfolded; a thread resolved meanwhile folds once; the user's choice sticks", () => {
    const c = createCollapse();
    expect(c.isCollapsed({ id: "a", resolved: true })).toBe(true);
    expect(c.isCollapsed({ id: "b", resolved: false })).toBe(false);
    c.set("a", false); expect(c.isCollapsed({ id: "a", resolved: true })).toBe(false); // opened by the user: stays open
    expect(c.isCollapsed({ id: "b", resolved: true })).toBe(true); // b was open when last seen and is resolved now
    c.set("b", false); expect(c.isCollapsed({ id: "b", resolved: true })).toBe(false); // opened again: no second auto-fold
    c.set("b", true); expect(c.isCollapsed({ id: "b", resolved: false })).toBe(true); // folded by the user, still folded when reopened upstream
  });
});

import { commentsButton } from "../../src/ui/model";
test("the comments button is off for a merge request of another project", () => {
  const mr = { number: 7, title: "t", url: "u", state: "open" as const, comments: 2 };
  expect(commentsButton(mr)).toEqual({ enabled: true, title: "Show comments" });
  const other = commentsButton({ ...mr, project: "grp/other" });
  expect(other.enabled).toBe(false); expect(other.title).toContain("grp/other");
});

describe("canEnable", () => {
  test("only an open merge request can have autofix switched on", () => {
    const e = (state: any) => ({ mr: { number: 1, title: "t", url: "u", state } }) as any;
    expect(canEnable(e("open"))).toBe(true); expect(canEnable(e("merged"))).toBe(false); expect(canEnable(e("closed"))).toBe(false);
  });
});

describe("Auto-Fix settings: what the three surfaces show", () => {
  const view = (o: Partial<FilterView> = {}): FilterView => ({ rules: [], resend: { onReopen: false, onEdit: false }, errors: [], events: ["ci-failed", "ci-passed", "comments", "conflicts", "approvals"], authors: [], muted: [], mutedTotal: 0, ...o });
  const app = (id: string, type: "user" | "event" | "bots" | "text", value: string, by: "user" | "agent" = "user") => ({ id, type, value, source: "app", by });

  test("an event switch is the reverse of the stored rule, and a config file locks it", () => {
    const v = view({ rules: [app("a1", "event", "ci-passed"), { id: "p1", type: "event", value: "comments", source: "project" }] });
    expect(eventRows(v).map((r) => [r.key, r.on, r.locked])).toEqual([["ci-failed", true, undefined], ["ci-passed", false, undefined], ["comments", false, "project config, read-only"], ["conflicts", true, undefined], ["approvals", true, undefined]]);
    expect(eventCount(v)).toBe("3 of 5 on");
  });
  test("counts: people and texts from any source; event and bot rules are not counted", () => {
    const v = view({ rules: [app("a1", "bots", ""), app("a2", "event", "comments"), app("a3", "user", "bo"), { id: "g1", type: "text", value: "/x/", source: "global" }] });
    expect([tabTitle(v), ruleCount(v), tabTitle(view()), ruleCount(view())]).toEqual(["Muted 2", "2 rules", "Muted", ""]);
    expect(ruleCount(view({ rules: [app("a1", "user", "bo")] }))).toBe("1 rule");
  });
  test("a rule's kind, who added it, and the newest thing it caught", () => {
    const at = new Date(2027, 0, 2, 9, 5).getTime();
    const muted = [{ at: at - 60_000, mr: "!6", type: "comments", author: "old", rule: "", ruleId: "a1" }, { at, mr: "!7", type: "comments", author: "bo", rule: "", ruleId: "a1" }, { at, mr: "!8", type: "ci-failed", rule: "", ruleId: "a2" }];
    const rows = ruleRows(view({ rules: [app("a1", "user", "bo"), app("a2", "text", "/x/", "agent"), { id: "o1", type: "text", value: "cov", source: "options" }], muted }));
    expect(rows.map((r) => [r.kind, r.name, r.short, r.detail])).toEqual([
      ["Person", "@bo", "you", "Added by you · last caught @bo in !7, 01-02 09:05"],
      ["Pattern", "/x/", "agent", "Added by the agent · last caught a failed pipeline in !8, 01-02 09:05"],
      ["Text", "cov", "options", "From the plugin options · read-only"],
    ]);
    expect(rows[2]!.lock).toBe("Plugin options");
  });
  test("author suggestions leave out the muted ones and bots while all bots are ignored, at most 8", () => {
    const authors = [{ username: "Bo", bot: false }, { username: "ci", bot: true }, ...Array.from({ length: 10 }, (_, i) => ({ username: `u${i}`, bot: false }))];
    expect(authorSuggestions(view({ authors }))).toHaveLength(8);
    expect(authorSuggestions(view({ authors, rules: [app("a1", "user", "bo"), app("a2", "bots", "")] }))).toEqual(["u0", "u1", "u2", "u3", "u4", "u5", "u6", "u7"]);
  });
  test("a leading @ is dropped, blank input does nothing, and undo against an older server adds the rule again", async () => {
    let rules = [app("a1", "user", "bo", "agent")];
    const sent: any[] = [];
    const s = createSettings({
      settings: async () => ({ defaultEnabled: false }), setSettings: async (i) => i, filters: async () => view({ rules }),
      changeFilters: async (i: any) => { sent.push(i); if (i.remove) rules = []; if (i.add) rules = [app("a2", i.add.type, i.add.value)]; return view({ rules }); },
    });
    await s.refresh();
    expect(await s.mute("user", "  @ ")).toBe(false);
    await s.mute("user", " @ann ");
    rules = [app("a1", "user", "bo", "agent")];
    await s.refresh();
    await s.unmute("a1");
    expect(s.state().undo?.name).toBe("@bo");
    await s.undo();
    expect(sent).toEqual([{ add: { type: "user", value: "ann" } }, { remove: "a1" }, { restore: { id: "a1", type: "user", value: "bo", by: "agent" } }, { add: { type: "user", value: "bo" } }]);
  });
});
