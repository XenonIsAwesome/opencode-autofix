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

async function load(over: Record<string, unknown> = {}) {
  const built = await Bun.build({ entrypoints: ["src/native/init.ts"], format: "cjs", target: "browser", external: ["@opencode/plugin", "@opencode/ui"] });
  const code = await built.outputs[0]!.text();
  const calls: [string, any][] = []; const opened: string[] = [];
  const summary = { enabled: false, status: "ok", ci: "failed", ciLabel: "failed", mrs: [{ mr: { number: 7, title: "Add popup", url: "u", state: "open", ref: "7", comments: 1 }, ci: "failed", ciLabel: "failed" }] };
  const filters: any = { rules: [{ id: "a1", type: "bots", value: "", source: "app", by: "user" }], resend: { onReopen: false, onEdit: false }, errors: [], events: ["ci-failed", "comments"], authors: [{ username: "helper", bot: false }], muted: [], mutedTotal: 0, ...over };
  let next = 2;
  const change = (i: any) => {
    if (i.add) filters.rules = [...filters.rules, { id: `a${next++}`, value: "", ...i.add, source: "app", by: "user" }];
    if (i.remove) filters.rules = filters.rules.filter((r: any) => r.id !== i.remove);
    if (i.restore) filters.rules = [...filters.rules, { ...i.restore, source: "app" }];
    if (i.resend) filters.resend = { ...filters.resend, ...i.resend };
  };
  let panel: any; let settings: any; let picked: string | null = null;
  const editors: { value: string }[] = [];
  const services: Record<string, any> = {
    Server: { OnEvent: () => signal(), RpcAsync: async (_id: string, method: string, input: any) => { calls.push([method, input]); if (method === "changeFilters") change(input); return { ok: true, json: { output: method === "settings" || method === "setSettings" ? { defaultEnabled: !!input.defaultEnabled } : method.toLowerCase().includes("filters") ? structuredClone(filters) : method === "threads" ? { threads: [{ id: "T1", resolved: false, file: "a.ts", line: 2, notes: [{ id: 1, author: "person", body: "rename", url: "n", updatedAt: "" }] }] } : summary } }; } },
    System: { OpenExternal: (u: string) => opened.push(u), CopyText: () => {} },
    Menu: { OpenAsync: async () => picked },
    Layout: { OpenSettings: (id: string) => opened.push(`settings:${id}`) },
    Comments: { List: () => [], Add: (c: any) => { calls.push(["comment", c]); return "c1"; } },
    Workspace: { OpenFile: () => {} },
  };
  const ctx = {
    GetService: (n: string) => services[n], CreateSignal: () => ({ Fire: () => {}, Version: () => 0 }), CreateEditor: () => { const e = { value: "g/p!9", Text: () => e.value, SetText: (t: string) => { e.value = t; }, Focus: () => {} }; editors.push(e); return e; },
    AddPanel: (p: any) => { panel = p; }, AddSettingsPage: (p: any) => { settings = p; }, Disposing: signal(),
  };
  const timers: any[] = []; const module = { exports: undefined as any };
  const req = (id: string) => (id === "@opencode/ui" ? ui : { defineWindow: (f: any) => f });
  new Function("require", "module", "task", "setInterval", "clearInterval", code)(req, module, { defer: (f: () => void) => queueMicrotask(f) }, (f: any) => timers.push(f), () => {});
  module.exports(ctx);
  /** The host's view of one mounted page: a memo is built again only when its version changes. */
  const mount = () => { const memos = new Map<string, unknown>(); return { Memo: (key: string, version: unknown, build: () => unknown) => { const id = `${key}:${version}`; if (!memos.has(id)) memos.set(id, build()); return memos.get(id); } }; };
  let view = mount(); const props = { sessionId: "s1", directory: "/x" };
  return { calls, opened, editors, filters, pick: (id: string | null) => { picked = id; }, draw: () => panel.render(view, props) as Node, reopen: () => { view = mount(); }, page: (target?: string) => settings.render(view, { target }) as Node };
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

const open = async (over: Record<string, unknown> = {}) => { const app = await load(over); app.page(); await settle(); return app; };
const tabs = (page: Node) => find(page, "tabs").props;
const changes = (app: { calls: [string, any][] }) => app.calls.filter((c) => c[0] === "changeFilters").map((c) => c[1]);

test("native settings, notifications: the default, an event switched off and on again, resend", async () => {
  const app = await open();
  find(app.page(), "autofix-default-switch").props.onChange({ checked: true }); await settle();
  expect(app.calls).toContainEqual(["setSettings", { defaultEnabled: true }]);
  expect(texts(app.page())).toContain("2 of 2 on");
  expect(find(app.page(), "autofix-event-ci-failed-switch").props.checked).toBe(true);
  find(app.page(), "autofix-event-ci-failed-switch").props.onChange({ checked: false }); await settle();
  expect(texts(app.page())).toContain("1 of 2 on");
  find(app.page(), "autofix-event-ci-failed-switch").props.onChange({ checked: true }); await settle();
  find(app.page(), "autofix-resend-onEdit-switch").props.onChange({ checked: true }); await settle();
  expect(changes(app)).toEqual([{ add: { type: "event", value: "ci-failed" } }, { remove: "a2" }, { resend: { onEdit: true } }]);
  expect(find(app.page(), "autofix-ended")).toBeDefined();
  expect(tabs(app.page()).items.map((i: any) => [i.label, i.badge])).toEqual([["Notifications", undefined], ["Muted", undefined]]);
});

test("native settings, muted: empty state, adding, unmuting and undo", async () => {
  const app = await open();
  tabs(app.page()).onChange({ value: "muted" });
  expect(find(app.page(), "autofix-mute-bots-switch").props.checked).toBe(true);
  expect(texts(app.page())).toContain("Nothing is muted");
  app.editors.at(-2)!.value = "@renovate-bot";
  find(app.page(), "add-mute").props.onPress(); await settle();
  expect(changes(app).at(-1)).toEqual({ add: { type: "user", value: "renovate-bot" } });
  expect(app.editors.at(-2)!.value).toBe(""); // the field is emptied once the rule is there
  let page = app.page();
  expect(tabs(page).items[1].badge).toBe("1");
  expect(texts(page)).toContain("@renovate-bot");
  expect(texts(page)).toContain("Added by you · nothing caught yet");
  find(page, "unmute-a2").props.onPress(); await settle();
  page = app.page();
  expect(texts(page)).toContain("Unmuted @renovate-bot");
  find(page, "undo").props.onPress(); await settle();
  expect(changes(app).at(-1)).toEqual({ restore: { id: "a2", type: "user", value: "renovate-bot", by: "user" } });
  expect(find(app.page(), "undo-bar")).toBeUndefined();
  find(app.page(), "author-helper").props.onPress(); await settle();
  expect(changes(app).at(-1)).toEqual({ add: { type: "user", value: "helper" } });
  expect(tabs(app.page()).value).toBe("muted");
  app.reopen();
  expect(tabs(app.page()).value).toBe("notifications"); // Notifications is selected whenever the settings open
});

test("native settings: rules of a config file are locked, and a search result opens its tab", async () => {
  const app = await open({ rules: [{ id: "g:bots", type: "bots", value: "", source: "global" }, { id: "p:user:x", type: "user", value: "x", source: "project" }, { id: "o:event:comments", type: "event", value: "comments", source: "options" }] });
  expect(find(app.page(), "autofix-event-comments-switch").props.disabled).toBe(true);
  const page = app.page("autofix-mute-bots");
  expect(tabs(page).value).toBe("muted");
  expect(find(page, "autofix-mute-bots-switch").props.disabled).toBe(true);
  expect(find(page, "unmute-p:user:x")).toBeUndefined();
  expect(walk(find(page, "rule-p:user:x")).some((n) => n.type === "icon" && n.props.name === "lock")).toBe(true);
  expect(texts(page)).toContain("Config file");
  expect(tabs(app.page("autofix-default")).value).toBe("notifications");
});
