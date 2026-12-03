import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { MrSection } from "../../src/tui";
import { RPC_EVENT } from "../../src/rpc";

const sum = (o: any = {}) => ({ enabled: false, status: "off", ci: "running", ciLabel: "running", mr: { number: 75, title: "Fix the parser", url: "http://x/75", state: "open", additions: 12, deletions: 3 }, ...o });
function ctx(s: any, calls: any[] = []) {
  const listeners: any[] = [];
  return { c: {
    client: { rpc: () => ({ summary: async () => s, setEnabled: async (i: any) => { calls.push(i); return { ...s, enabled: i.enabled }; } }) },
    data: { listen: (f: any) => { listeners.push(f); return () => {}; } }, ui: { toast: { show() {} }, dialog: { select: async () => undefined } }, theme: { text: "#000000" }, location: { directory: "/x" },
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
});
