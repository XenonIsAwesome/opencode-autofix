import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { filtersDialog, MrSection } from "../../src/tui";
import { RPC_EVENT } from "../../src/rpc";

const sum = (o: any = {}) => ({ enabled: false, status: "off", ci: "running", ciLabel: "running", mr: { number: 75, title: "Fix the parser", url: "http://x/75", state: "open", additions: 12, deletions: 3 }, ...o });
function ctx(s: any, calls: any[] = [], pick: any = undefined, dialogs: any[] = [], extra: any = {}) {
  const listeners: any[] = [];
  return { c: {
    client: { rpc: () => ({ summary: async () => s, setEnabled: async (i: any) => { calls.push(i); return { ...s, enabled: i.enabled }; }, ...extra.rpc }) },
    data: { listen: (f: any) => { listeners.push(f); return () => {}; } }, ui: { toast: { show(t: any) { extra.toasts?.push(t); } }, dialog: { select: async (o: any) => { dialogs.push(o); return pick; }, ...extra.dialog } }, theme: { text: "#000000" }, location: { directory: "/x" },
  }, listeners };
}
const tick = () => new Promise((r) => setTimeout(r, 30));

describe("TUI MR section", () => {
  test("renders title, +/- and #iid", async () => {
    const { c } = ctx(sum());
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
    await tick(); await t.renderOnce();
    const f = t.captureCharFrame();
    expect(f).toContain("Fix the parser"); expect(f).toContain("+12"); expect(f).toContain("-3"); expect(f).toContain("#75"); expect(f).toContain("⎇");
  });
  test("no MR", async () => {
    const { c } = ctx(sum({ mr: undefined }));
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
    await tick(); await t.renderOnce();
    expect(t.captureCharFrame()).toContain("No merge request for this branch");
  });
  test("pushed change event updates the view", async () => {
    const { c, listeners } = ctx(sum());
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
    await tick();
    for (const l of listeners) l({ type: RPC_EVENT, data: { sessionID: "s", summary: sum({ mr: { number: 75, title: "Merged now", url: "u", state: "merged" } }) } });
    await tick(); await t.renderOnce();
    expect(t.captureCharFrame()).toContain("Merged now");
  });
  test("one row per merge request when the agent added more", async () => {
    const mr2 = { number: 99, title: "Second change", url: "http://x/99", state: "open" };
    const { c } = ctx(sum({ mrs: [{ mr: sum().mr, ci: "running", ciLabel: "r" }, { mr: mr2, ci: "failed", ciLabel: "f" }] }));
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 10 });
    await tick(); await t.renderOnce();
    const f = t.captureCharFrame();
    expect(f).toContain("Fix the parser"); expect(f).toContain("Second change"); expect(f).toContain("#99");
  });
  test("clicking the CI circle opens the checks panel: failed jobs, counts, and a button to the pipeline", async () => {
    const dialogs: any[] = [];
    const detail = { pipelineUrl: "http://p/1", failed: [{ name: "e2e (2.0.0)", url: "http://j/1" }, { name: "build", url: "http://j/2" }], counts: { inProgress: 14, passed: 3, skipped: 2, failed: 2, allowedToFail: 0 } };
    const { c } = ctx(sum({ ci: "failed", ciDetail: detail }), [], undefined, dialogs);
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
    await tick(); await t.renderOnce();
    const f = t.captureCharFrame().split("\n");
    const y = f.findIndex((l) => l.includes("✗")); expect(y).toBeGreaterThanOrEqual(0); // a finished, failed pipeline shows the fail icon
    await t.mockMouse.click(f[y]!.indexOf("✗"), y); await tick();
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].title).toContain("14 in progress, 3 passed, 2 skipped");
    expect(dialogs[0].options.map((o: any) => o.title)).toEqual(["✗ e2e (2.0.0)", "✗ build", "Open pipeline"]);
  });
  test("clicking the dots still opens the MR menu", async () => {
    const dialogs: any[] = [];
    const { c } = ctx(sum(), [], undefined, dialogs);
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
    await tick(); await t.renderOnce();
    const f = t.captureCharFrame().split("\n");
    const y = f.findIndex((l) => l.includes("···"));
    await t.mockMouse.click(f[y]!.indexOf("···"), y); await tick();
    expect(dialogs[0].title).toBe("MR !75");
  });
  test("a merge request of another project shows its project, and the menu can remove it, add one, and set the default", async () => {
    const foreign = { number: 7, ref: "x/other!7", project: "x/other", added: true, title: "Theirs", url: "http://x/7", state: "open" };
    const dialogs: any[] = []; const calls: any[] = []; const toasts: any[] = [];
    const rpc = { settings: async () => ({ defaultEnabled: false }), setSettings: async (i: any) => { calls.push(["settings", i]); return i; }, removeMr: async (i: any) => { calls.push(["remove", i]); return sum(); }, addMr: async (i: any) => { calls.push(["add", i]); return sum(); } };
    const { c } = ctx(sum({ mrs: [{ mr: sum().mr, ci: "running", ciLabel: "r" }, { mr: foreign, ci: "failed", ciLabel: "f" }] }), [], "remove", dialogs, { rpc, toasts, dialog: { prompt: async () => "x/other!9" } });
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 12 });
    await tick(); await t.renderOnce();
    const f = t.captureCharFrame().split("\n");
    expect(f.join("\n")).toContain("other #7"); expect(f.join("\n")).not.toContain("x/other"); expect(f.join("\n")).toContain("+ add merge request");
    const dots = f.map((l, i) => [l.indexOf("···"), i] as const).filter(([x]) => x >= 0);
    await t.mockMouse.click(dots[1]![0], dots[1]![1]); await tick(); // the menu of the second row
    expect(dialogs[0].title).toBe("MR other!7");
    expect(dialogs[0].options.map((o: any) => o.value)).toEqual(["open", "copy", "toggle", "default", "remove", "add"]);
    expect(calls).toEqual([["remove", { sessionID: "s", ref: "x/other!7" }]]);
    dialogs.length = 0; calls.length = 0;
    const { c: c2 } = ctx(sum(), [], "default", dialogs, { rpc, toasts });
    const t2 = await testRender(() => <MrSection ctx={c2} sessionID="s" />, { width: 60, height: 8 });
    await tick(); await t2.renderOnce();
    const f2 = t2.captureCharFrame().split("\n"); const y = f2.findIndex((l) => l.includes("···"));
    await t2.mockMouse.click(f2[y]!.indexOf("···"), y); await tick();
    expect(dialogs[0].options.map((o: any) => o.value)).not.toContain("remove"); // the branch's own MR cannot be removed
    expect(calls).toEqual([["settings", { defaultEnabled: true }]]);
    const { c: c3 } = ctx(sum(), [], "add", [], { rpc, toasts, dialog: { prompt: async () => "x/other!9" } });
    const t3 = await testRender(() => <MrSection ctx={c3} sessionID="s" />, { width: 60, height: 8 });
    await tick(); await t3.renderOnce(); calls.length = 0;
    const f3 = t3.captureCharFrame().split("\n"); const y3 = f3.findIndex((l) => l.includes("+ add merge request"));
    await t3.mockMouse.click(f3[y3]!.indexOf("+"), y3); await tick();
    expect(calls).toEqual([["add", { sessionID: "s", ref: "x/other!9" }]]);
  });
  test("a refused add shows the reason", async () => {
    const toasts: any[] = [];
    const { c } = ctx(sum(), [], undefined, [], { toasts, rpc: { addMr: async () => { throw new Error("project x/y not found (or no access)"); } }, dialog: { prompt: async () => "x/y!1" } });
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 8 });
    await tick(); await t.renderOnce();
    const f = t.captureCharFrame().split("\n"); const y = f.findIndex((l) => l.includes("+ add merge request"));
    await t.mockMouse.click(f[y]!.indexOf("+"), y); await tick();
    expect(toasts.at(-1)?.message).toContain("not found");
  });
  test("the indicator glyph follows the state: pass icon, fail icon, dot while running", async () => {
    for (const [ci, glyph] of [["passed", "✓"], ["failed", "✗"], ["running", "●"], ["running-failing", "●"], ["unknown", "○"]] as const) {
      const { c } = ctx(sum({ ci }));
      const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
      await tick(); await t.renderOnce();
      expect(t.captureCharFrame()).toContain(glyph);
    }
  });
});

describe("TUI filters dialog (F12, F14)", () => {
  const view = (o: any = {}) => ({ rules: [], resend: { onReopen: false, onEdit: false }, errors: [], events: ["ci-failed", "ci-passed", "comments", "conflicts", "approvals"], authors: [], muted: [], mutedTotal: 0, ...o });
  const run = async (picks: (string | undefined)[], v: any, prompts: string[] = []) => {
    const changes: any[] = []; const dialogs: any[] = []; const toasts: any[] = [];
    const c = { ui: { toast: { show: (t: any) => toasts.push(t) }, dialog: { select: async (o: any) => { dialogs.push(o); return picks.shift(); }, prompt: async () => prompts.shift() } } };
    await filtersDialog(c, { get: async () => v, change: async (i) => { changes.push(i); return v; } });
    return { changes, dialogs, toasts };
  };
  test("lists every rule type, the switches, recent authors and what was muted; each choice changes app rules", async () => {
    const v = view({ rules: [{ id: "a1", type: "event", value: "ci-passed", source: "app", by: "agent" }, { id: "a2", type: "user", value: "bo", source: "app", by: "user" }], authors: [{ username: "helper", bot: true }], muted: [{ at: 0, mr: "!7", type: "comments", author: "bo", rule: "user bo" }], mutedTotal: 1 });
    const { changes, dialogs } = await run(["event:ci-failed", "event:ci-passed", "bots", "resend:onEdit", "author:helper", "add:user", "add:text", "muted", undefined, undefined], v, ["ann", "/x/"]);
    const titles = dialogs[0].options.map((o: any) => o.title);
    expect(titles).toContain("[ ] Mute: Failed pipelines");
    expect(titles).toContain("[x] Mute: Passed pipelines");
    expect(titles).toContain("[ ] Mute: all bots");
    expect(titles).toContain("[ ] Send a reopened thread again");
    expect(titles).toContain("Mute @helper");
    expect(titles).toContain("Muted (2)...");
    expect(dialogs[0].options.find((o: any) => o.title === "[x] Mute: Passed pipelines").description).toBe("added by the agent");
    expect(changes).toEqual([{ add: { type: "event", value: "ci-failed" } }, { remove: "a1" }, { add: { type: "bots", value: "" } }, { resend: { onEdit: true } }, { add: { type: "user", value: "helper" } }, { add: { type: "user", value: "ann" } }, { add: { type: "text", value: "/x/" } }]);
  });
  test("a config-file rule is read-only", async () => {
    const v = view({ rules: [{ id: "p:bots", type: "bots", value: "", source: "project" }, { id: "g:user:x", type: "user", value: "x", source: "global" }] });
    const { changes, toasts } = await run(["bots", "muted", "rule:g:user:x", undefined, undefined], v);
    expect(changes).toEqual([]);
    expect(toasts).toHaveLength(2);
  });
  test("the Muted panel: ctrl+d unmutes the selected line without closing to the filters; choosing a line asks first", async () => {
    const v = view({ rules: [{ id: "a1", type: "user", value: "bo", source: "app", by: "user" }, { id: "a2", type: "text", value: "cov", source: "app", by: "agent" }], muted: [{ at: 0, mr: "!7", type: "comments", author: "bo", rule: "user bo", ruleId: "a1" }], mutedTotal: 1 });
    const changes: any[] = []; const panels: any[] = []; const asked: string[] = []; let step = 0;
    const select = (o: any) => {
      if (!o.title.startsWith("Muted (ctrl")) return Promise.resolve(step++ === 0 ? "muted" : undefined);
      panels.push(o);
      if (panels.length === 1) { o.actions[0].onTrigger("log:a1:0"); return new Promise(() => {}); } // the key: the dialog stays open
      return Promise.resolve(panels.length === 2 ? "rule:a2" : undefined);
    };
    const c = { ui: { toast: { show: () => {} }, dialog: { select, confirm: async (o: any) => { asked.push(o.title); return true; } } } };
    await filtersDialog(c, { get: async () => v, change: async (i) => { changes.push(i); return v; } });
    expect(panels[0].options.map((o: any) => o.value)).toEqual(["rule:a1", "log:a1:0", "rule:a2"]); // one list: each rule, then what it caught
    expect(panels[0].options[1].title).toContain("↳ @bo · MR !7");
    expect(panels[0].actions[0].bind).toBe("ctrl+d");
    expect(changes).toEqual([{ remove: "a1" }, { remove: "a2" }]);
    expect(asked).toEqual(["Unmute “cov”?"]);
  });
  test("the menu offers Filters only when the server plugin has them", async () => {
    for (const [rpc, offered] of [[{}, false], [{ filters: async () => view() }, true]] as const) {
      const dialogs: any[] = [];
      const { c } = ctx(sum(), [], undefined, dialogs, { rpc });
      const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
      await tick(); await t.renderOnce();
      const f = t.captureCharFrame().split("\n");
      const y = f.findIndex((l) => l.includes("···"));
      await t.mockMouse.click(f[y]!.indexOf("···"), y); await tick();
      expect(dialogs[0].options.some((o: any) => o.title === "Filters...")).toBe(offered);
    }
  });
});
