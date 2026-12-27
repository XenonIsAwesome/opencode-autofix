// The desktop UI of opencode 2.6.7+ (src/native), built as it ships and run with a stand-in for the app: elements are plain objects.
import { expect, test } from "bun:test";

type Node = { type: string; props: any; children: any[] };
const node = (type: string, props: any, children: any[] = []): Node => ({ type, props: props ?? {}, children });
const ui = new Proxy({ hex: (c: string) => c } as any, {
  get: (t, type: string) => t[type] ?? ((a?: any, b?: any) => (type === "text" ? node(type, { ...b, text: a }) : type === "icon" ? node(type, { ...b, name: a }) : Array.isArray(a) ? node(type, {}, a) : node(type, a, Array.isArray(b) ? b : b ? [b] : []))),
});
const walk = (n: any): Node[] => (n && typeof n === "object" ? [n as Node, ...(n.children ?? []).flatMap(walk)] : []);
const find = (n: Node, key: string) => walk(n).find((x) => x.props.key === key)!;
const texts = (n: Node) => walk(n).flatMap((x) => [x.props.text, x.props.title]).filter(Boolean);
const settle = () => new Promise((r) => setTimeout(r, 20));
const signal = () => ({ Connect: () => ({ Disconnect: () => {} }) });

async function load() {
  const built = await Bun.build({ entrypoints: ["src/native/init.ts"], format: "cjs", target: "browser", external: ["@opencode/plugin", "@opencode/ui"] });
  const code = await built.outputs[0]!.text();
  const calls: [string, any][] = []; const opened: string[] = [];
  const summary = { enabled: false, status: "ok", ci: "failed", ciLabel: "failed", mrs: [{ mr: { number: 7, title: "Add popup", url: "u", state: "open", ref: "7", comments: 1 }, ci: "failed", ciLabel: "failed" }] };
  const filters = { rules: [{ id: "a1", type: "bots", value: "", source: "app", by: "user" }], resend: { onReopen: false, onEdit: false }, errors: [], events: ["ci-failed"], authors: [], muted: [], mutedTotal: 0 };
  let panel: any; let settings: any; let picked: string | null = null;
  const services: Record<string, any> = {
    Server: { OnEvent: () => signal(), RpcAsync: async (_id: string, method: string, input: any) => { calls.push([method, input]); return { ok: true, json: { output: method === "settings" || method === "setSettings" ? { defaultEnabled: !!input.defaultEnabled } : method.toLowerCase().includes("filters") ? filters : method === "threads" ? { threads: [{ id: "T1", resolved: false, file: "a.ts", line: 2, notes: [{ id: 1, author: "person", body: "rename", url: "n", updatedAt: "" }] }] } : summary } }; } },
    System: { OpenExternal: (u: string) => opened.push(u), CopyText: () => {} },
    Menu: { OpenAsync: async () => picked },
    Layout: { OpenSettings: (id: string) => opened.push(`settings:${id}`) },
    Comments: { List: () => [], Add: (c: any) => { calls.push(["comment", c]); return "c1"; } },
    Workspace: { OpenFile: () => {} },
  };
  const ctx = {
    GetService: (n: string) => services[n], CreateSignal: () => ({ Fire: () => {}, Version: () => 0 }), CreateEditor: () => ({ Text: () => "g/p!9", SetText: () => {}, Focus: () => {} }),
    AddPanel: (p: any) => { panel = p; }, AddSettingsPage: (p: any) => { settings = p; }, Disposing: signal(),
  };
  const timers: any[] = []; const module = { exports: undefined as any };
  const req = (id: string) => (id === "@opencode/ui" ? ui : { defineWindow: (f: any) => f });
  new Function("require", "module", "task", "setInterval", "clearInterval", code)(req, module, { defer: (f: () => void) => queueMicrotask(f) }, (f: any) => timers.push(f), () => {});
  module.exports(ctx);
  const view = {}; const props = { sessionId: "s1", directory: "/x" };
  return { calls, opened, pick: (id: string | null) => { picked = id; }, draw: () => panel.render(view, props) as Node, page: () => settings.render(view, {}) as Node };
}

test("native panel: merge request, menu actions, comments, adding and the gear", async () => {
  const app = await load();
  app.draw(); await settle();
  let tree = app.draw();
  expect(texts(tree)).toContain("Add popup");
  app.pick("autofix"); find(tree, "dots-7").props.onPress(); await settle();
  expect(app.calls).toContainEqual(["setEnabled", { sessionID: "s1", enabled: true, ref: "7" }]);
  find(tree, "comments-7").props.onPress(); await settle();
  tree = app.draw();
  expect(texts(tree)).toContain("rename");
  find(tree, "prompt-T1").props.onPress();
  expect(app.calls).toContainEqual(["comment", { file: "a.ts", startLine: 2, stopLine: 2, comment: "@person: rename", side: "new" }]);
  find(tree, "add").props.onPress(); find(app.draw(), "add-input").props.onSubmit(); await settle();
  expect(app.calls).toContainEqual(["addMr", { sessionID: "s1", ref: "g/p!9" }]);
  find(tree, "settings").props.onPress();
  expect(app.opened).toContain("settings:autofix");
});

test("native settings: the default, a filter switch and unmuting go to the server plugin", async () => {
  const app = await load();
  app.page(); await settle();
  let page = app.page();
  find(page, "autofix-default-switch").props.onChange({ checked: true }); await settle();
  expect(app.calls).toContainEqual(["setSettings", { defaultEnabled: true }]);
  find(page, "autofix-bots-switch").props.onChange({ checked: false }); await settle();
  expect(app.calls).toContainEqual(["changeFilters", { remove: "a1" }]);
  find(page, "muted-open").props.onPress();
  page = app.page();
  find(page, "unmute-a1").props.onPress(); await settle();
  expect(app.calls.filter((c) => c[0] === "changeFilters")).toHaveLength(2);
});
