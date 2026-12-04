import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { MrSection } from "../../src/tui";
import { RPC_EVENT } from "../../src/rpc";

const sum = (o: any = {}) => ({ enabled: false, status: "off", ci: "running", ciLabel: "running", mr: { number: 75, title: "Fix the parser", url: "http://x/75", state: "open", additions: 12, deletions: 3 }, ...o });
function ctx(s: any, calls: any[] = [], pick: any = undefined, dialogs: any[] = []) {
  const listeners: any[] = [];
  return { c: {
    client: { rpc: () => ({ summary: async () => s, setEnabled: async (i: any) => { calls.push(i); return { ...s, enabled: i.enabled }; } }) },
    data: { listen: (f: any) => { listeners.push(f); return () => {}; } }, ui: { toast: { show() {} }, dialog: { select: async (o: any) => { dialogs.push(o); return pick; } } }, theme: { text: "#000000" }, location: { directory: "/x" },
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
    expect(t.captureCharFrame()).toContain("No open merge request");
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
  test("the indicator glyph follows the state: pass icon, fail icon, dot while running", async () => {
    for (const [ci, glyph] of [["passed", "✓"], ["failed", "✗"], ["running", "●"], ["running-failing", "●"], ["unknown", "○"]] as const) {
      const { c } = ctx(sum({ ci }));
      const t = await testRender(() => <MrSection ctx={c} sessionID="s" />, { width: 60, height: 6 });
      await tick(); await t.renderOnce();
      expect(t.captureCharFrame()).toContain(glyph);
    }
  });
});
