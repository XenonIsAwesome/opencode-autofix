import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { MrSection } from "../../src/tui";
import { openSettings, SettingsCommands } from "../../src/tui-settings";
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
  test("a merge request of another project shows its project, and the menu can remove it, add one, and open the settings", async () => {
    const foreign = { number: 7, ref: "x/other!7", project: "x/other", added: true, title: "Theirs", url: "http://x/7", state: "open" };
    const dialogs: any[] = []; const calls: any[] = []; const toasts: any[] = [];
    const rpc = { removeMr: async (i: any) => { calls.push(["remove", i]); return sum(); }, addMr: async (i: any) => { calls.push(["add", i]); return sum(); } };
    const { c } = ctx(sum({ mrs: [{ mr: sum().mr, ci: "running", ciLabel: "r" }, { mr: foreign, ci: "failed", ciLabel: "f" }] }), [], "remove", dialogs, { rpc, toasts, dialog: { prompt: async () => "x/other!9" } });
    const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 12 });
    await tick(); await t.renderOnce();
    const f = t.captureCharFrame().split("\n");
    expect(f.join("\n")).toContain("other #7"); expect(f.join("\n")).not.toContain("x/other"); expect(f.join("\n")).toContain("+ add merge request");
    const dots = f.map((l, i) => [l.indexOf("···"), i] as const).filter(([x]) => x >= 0);
    await t.mockMouse.click(dots[1]![0], dots[1]![1]); await tick(); // the menu of the second row
    expect(dialogs[0].title).toBe("MR other!7");
    expect(dialogs[0].options.map((o: any) => o.value)).toEqual(["open", "copy", "toggle", "remove", "add", "settings"]);
    expect(calls).toEqual([["remove", { sessionID: "s", ref: "x/other!7" }]]);
    dialogs.length = 0; calls.length = 0;
    let shown = 0;
    const { c: c2 } = ctx(sum(), [], "settings", dialogs, { rpc, toasts, dialog: { show: () => { shown++; } } });
    const t2 = await testRender(() => <MrSection ctx={c2} sessionID="s" />, { width: 60, height: 8 });
    await tick(); await t2.renderOnce();
    const f2 = t2.captureCharFrame().split("\n"); const y = f2.findIndex((l) => l.includes("···"));
    await t2.mockMouse.click(f2[y]!.indexOf("···"), y); await tick();
    expect(dialogs[0].options.map((o: any) => o.value)).not.toContain("remove"); // the branch's own MR cannot be removed
    expect(dialogs[0].options.find((o: any) => o.value === "settings")).toMatchObject({ title: "Settings...", description: "for every branch" });
    expect(shown).toBe(1);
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

describe("TUI Auto-Fix settings dialog", () => {
  const view = (o: any = {}) => ({ rules: [], resend: { onReopen: false, onEdit: false }, errors: [], events: ["ci-failed", "ci-passed", "comments", "conflicts", "approvals"], authors: [], muted: [], mutedTotal: 0, ...o });
  /** Opens the dialog with a stand-in for the host and returns its screen and keys. */
  const open = async (rpc: Record<string, any>) => {
    const toasts: string[] = []; const keys = new Map<string, () => void>(); let element: any;
    const c = {
      client: { rpc: () => rpc },
      ui: { toast: { show: (t: any) => toasts.push(t.message) }, dialog: { show: (f: any) => { element = f; }, set: () => {}, clear: () => {} }, router: { current: () => ({ type: "home" }) } },
      keymap: { layer: (f: any) => { for (const cmd of f().commands) keys.set(cmd.bind, cmd.run); } },
    };
    openSettings(c);
    const t = await testRender(() => element(), { width: 80, height: 30 });
    await tick(); await t.renderOnce();
    const press = async (k: string) => { keys.get(k)!(); await tick(); await t.renderOnce(); };
    const goto = async (row: string) => { for (let i = 0; i < 20 && !frame().split("\n").some((l) => l.includes("▌") && l.includes(row)); i++) await press("down"); };
    const frame = () => t.captureCharFrame();
    return { frame, press, goto, toasts };
  };
  const settings = async () => ({ defaultEnabled: false });

  test("rules of a config file are locked: a switch names where, a rule shows it and choosing it changes nothing", async () => {
    const changes: any[] = [];
    const rules = [{ id: "p:event:comments", type: "event", value: "comments", source: "project" }, { id: "g:user:x", type: "user", value: "x", source: "global" }];
    const d = await open({ settings, filters: async () => view({ rules, errors: ["filters[2] is not a rule"] }), changeFilters: async (i: any) => { changes.push(i); return view(); } });
    expect(d.frame()).toContain("project config, read-only");
    await d.goto("Someone comments"); await d.press("return");
    expect(d.toasts.at(-1)).toBe("Set in the project config file: change it there.");
    await d.press("tab");
    expect(d.frame()).toContain("filters[2] is not a rule");
    await d.goto("@x"); await d.press("return"); await d.press("ctrl+d");
    expect(d.toasts.at(-1)).toBe("Set in the global config file: change it there.");
    expect(d.frame()).toContain("From the global config file · read-only");
    expect(changes).toEqual([]);
  });
  test("a refused change shows the server's message and the row goes back to what is true", async () => {
    const d = await open({ settings, filters: async () => view(), changeFilters: async () => { throw new Error("there are already 200 rules; remove some first"); } });
    await d.goto("A pipeline fails"); await d.press("space");
    expect(d.toasts.at(-1)).toContain("already 200 rules");
    expect(d.frame()).toContain("[x] A pipeline fails");
    await d.press("space");
    expect(d.toasts).toHaveLength(2); // the same refusal is shown again
  });
  test("a server plugin without filters shows only the top switch; without settings the switch says why", async () => {
    const d = await open({ settings });
    expect(d.frame()).toContain("Turn on for new branches");
    expect(d.frame()).not.toContain("Notifications");
    const e = await open({ filters: async () => view() });
    expect(e.frame()).toContain("Not available");
  });
  test("the command is in the palette and answers /autofix-settings", () => {
    let layer: any;
    SettingsCommands({ ctx: { keymap: { layer: (f: any) => { layer = f(); } } } });
    expect(layer.mode).toBe("global"); // without a mode the host does not list it
    expect(layer.commands[0]).toMatchObject({ title: "Auto-Fix settings", palette: true, slash: { name: "autofix-settings" } });
  });
});
