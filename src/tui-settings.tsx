// The terminal UI's "Auto-Fix settings": one dialog (ui.dialog.show) with its own keys. Wording and logic are in src/ui/model.ts; this file only draws.
// Like src/tui.tsx it imports nothing from opentui, so it loads on every opencode v2 version.
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { AutofixRpc } from "./rpc";
import {
  authorSuggestions, changeThereText, createSettings, errorMessage, eventCount, eventRows, RESEND_ROWS, ruleCount, ruleRows, ruleSwitch, tabTitle, TEXT,
  type RuleRow, type Settings, type SettingsState, type SettingsTab,
} from "./ui/model";

/** Theme colors may be RGBA objects of the host: pass opentui a plain hex string. */
export function hex(c: any, fallback: string): string {
  if (typeof c === "string") return c;
  const to = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
  if (c && typeof c.r === "number" && typeof c.g === "number" && typeof c.b === "number") return `#${to(c.r)}${to(c.g)}${to(c.b)}`;
  if (c && c.buffer && c.buffer.length >= 3) return `#${to(c.buffer[0])}${to(c.buffer[1])}${to(c.buffer[2])}`;
  return fallback;
}

const BOLD = 1; // opentui text attribute bit (TextAttributes.BOLD)
const POLL_MS = 5_000; // changes made elsewhere show up within 10 seconds
const box = (on: boolean) => (on ? "[x]" : "[ ]");

interface Row {
  id: string;
  title: string;
  right?: string;
  help: string;
  /** what enter does, for the key hints */
  verb?: "toggle" | "add" | "unmute" | "details";
  rule?: RuleRow;
  act?: () => void | Promise<void>;
}
type Line = { type: "gap" } | { type: "head"; title: string; note?: string } | { type: "fixed"; title: string; right?: string; warning?: boolean } | { type: "row"; row: Row };

/** The selected row, by id: rules come and go above it. The index is where to stay when the row itself is gone. */
interface Cursor { id?: string; index: number }
/** What stays while a prompt or a confirmation replaces the dialog. */
interface Session { ctx: any; sessionID?: string; tab: SettingsTab; cursor: Cursor; top: number; loaded: boolean; settings: Settings; changed: (s: SettingsState) => void }

/** Splits a message into lines of at most `width` columns, so that each is one row of the list and none is cut off. */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > width) {
    const space = rest.lastIndexOf(" ", width);
    const cut = space > width / 2 ? space : width;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...out, rest];
}

const toast = (ctx: any, message: string, variant = "warning") => ctx.ui.toast.show({ title: "autofix", message: message.slice(0, 200), variant, duration: 6000 });

function route(ctx: any): string | undefined {
  try { const r = ctx.ui.router?.current?.(); return r?.type === "session" ? r.sessionID : r?.data?.sessionID; } catch { return undefined; }
}

/** Opens the settings. Used by the command palette, `/autofix-settings` and the merge request menu. */
export function openSettings(ctx: any, sessionID: string | undefined = route(ctx)) {
  const location = ctx.location?.directory ? { location: { directory: ctx.location.directory } } : { location: undefined };
  const rpc = () => ctx.client.rpc(AutofixRpc);
  const id = sessionID ? { sessionID } : {};
  const session = { ctx, sessionID, tab: "notifications", cursor: { index: 0 }, top: 0, loaded: false, changed: () => {} } as unknown as Session;
  let lastError: string | undefined;
  session.settings = createSettings({
    settings: () => rpc().settings({}, location),
    setSettings: (i) => rpc().setSettings(i, location),
    filters: () => rpc().filters(id, location),
    changeFilters: (i) => rpc().changeFilters({ ...id, ...i }, location),
  }, (s) => { if (s.error && s.error !== lastError) toast(ctx, s.error); lastError = s.error; session.changed(s); });
  show(session);
}

function show(session: Session) {
  const { ctx } = session;
  ctx.ui.dialog.show(() => <SettingsDialog session={session} />);
  ctx.ui.dialog.set?.({ size: "large", centered: true });
}

/** Runs a prompt or confirmation of the host (it takes the dialog's place), then shows the settings again on the same tab and row. */
async function aside(session: Session, f: () => Promise<void>) {
  try { await f(); } catch (e) { toast(session.ctx, errorMessage(e)); }
  show(session);
}
const addRule = (session: Session, type: "user" | "text") => aside(session, async () => {
  const value = await session.ctx.ui.dialog.prompt({
    title: type === "user" ? "Mute a user" : "Mute a text",
    description: type === "user" ? "Their user name: threads they start are muted" : "Threads whose first comment contains it. /pattern/ is a regular expression",
    placeholder: type === "user" ? "renovate-bot" : "coverage report",
  });
  if (typeof value === "string") await session.settings.mute(type, value);
});

function notificationLines(session: Session, s: SettingsState): Line[] {
  const view = s.view!;
  const set = session.settings;
  return [
    { type: "head", title: TEXT.wake.heading, note: eventCount(view) },
    ...eventRows(view).map((e): Line => ({ type: "row", row: {
      id: `event:${e.key}`, title: `${box(e.on)} ${e.label}`, right: e.locked, help: e.description, verb: e.locked ? "details" : "toggle",
      act: () => (e.locked ? toast(session.ctx, changeThereText(e.source!), "info") : set.setEvent(e.key, !e.on)),
    } })),
    { type: "fixed", title: `    ${TEXT.ended.label}`, right: TEXT.ended.mark },
    { type: "gap" },
    { type: "head", title: TEXT.resend.heading },
    ...RESEND_ROWS.map((r): Line => ({ type: "row", row: { id: `resend:${r.key}`, title: `${box(view.resend[r.key])} ${r.label}`, help: r.description, verb: "toggle", act: () => set.setResend(r.key, !view.resend[r.key]) } })),
  ];
}

function mutedLines(session: Session, s: SettingsState, width: number): Line[] {
  const view = s.view!;
  const set = session.settings;
  const bots = ruleSwitch(view, "bots");
  const rules = ruleRows(view);
  return [
    ...view.errors.flatMap((e) => wrap(e, width - 2).map((part, i): Line => ({ type: "fixed", title: `${i ? " " : "!"} ${part}`, warning: true }))),
    { type: "row", row: {
      id: "bots", title: `${box(bots.on)} ${TEXT.bots.label}`, right: bots.locked, help: TEXT.bots.description, verb: bots.locked ? "details" : "toggle",
      act: () => (bots.locked ? toast(session.ctx, changeThereText(bots.source!), "info") : set.setBots(!bots.on)),
    } },
    { type: "gap" },
    { type: "head", title: TEXT.people.heading, note: ruleCount(view) },
    ...(rules.length ? [] : [{ type: "fixed", title: `    ${TEXT.empty.title}` } as Line]),
    ...rules.map((r): Line => ({ type: "row", row: {
      id: `rule:${r.id}`, title: `${r.kind.padEnd(7)}  ${r.name}`, right: r.short, help: r.detail, verb: r.readOnly ? "details" : "unmute", rule: r,
      act: () => (r.readOnly ? toast(session.ctx, changeThereText(r.source), "info") : aside(session, async () => {
        if (await session.ctx.ui.dialog.confirm({ title: `Unmute ${r.name}?`, message: "What it matches reaches the agent again from now on." })) await set.unmute(r.id);
      })),
    } })),
    { type: "gap" },
    { type: "row", row: { id: "add:user", title: "+ Mute a person...", help: "Threads they start never reach the agent.", verb: "add", act: () => addRule(session, "user") } },
    { type: "row", row: { id: "add:text", title: "+ Mute a text...", help: "Matches a thread's first comment. /pattern/ is a regular expression.", verb: "add", act: () => addRule(session, "text") } },
    ...authorSuggestions(view).map((name): Line => ({ type: "row", row: { id: `author:${name}`, title: `+ Mute @${name}`, right: "recent author", help: "Commented recently on this merge request.", verb: "add", act: async () => { await set.mute("user", name); } } })),
  ];
}

export function SettingsDialog(props: { session: Session }) {
  const { session } = props;
  const { ctx } = session;
  const [state, setState] = createSignal(session.settings.state(), { equals: false });
  const [tab, setTab] = createSignal(session.tab);
  const [cursor, setCursor] = createSignal(session.cursor);
  const [loaded, setLoaded] = createSignal(session.loaded);
  session.changed = setState;
  const refresh = () => void session.settings.refresh().then(() => { session.loaded = true; setState(session.settings.state()); setLoaded(true); });
  refresh();
  const poll = setInterval(refresh, POLL_MS);

  const size = () => ({ height: Number(ctx.renderer?.terminalHeight ?? ctx.renderer?.height) || 24, width: Number(ctx.renderer?.terminalWidth ?? ctx.renderer?.width) || 80 });
  const [screen, setScreen] = createSignal(size());
  const resized = () => setScreen(size());
  ctx.renderer?.on?.("resize", resized);
  onCleanup(() => { clearInterval(poll); ctx.renderer?.off?.("resize", resized); });

  const theme = () => ctx.theme ?? {};
  // the host's own colors; 2.6.7 names them `base` and `muted` where the earlier versions say `default` and `subdued`
  const colors = createMemo(() => {
    const t = theme(); const dark = ctx.themeMode !== "light";
    return {
      text: hex(t.text?.default ?? t.text?.base ?? t.text, dark ? "#eeeeee" : "#1a1a1a"),
      muted: hex(t.text?.subdued ?? t.text?.muted ?? t.textMuted, dark ? "#808080" : "#6e6e6e"),
      selected: hex(t.background?.action?.primary?.focused ?? t.backgroundElement, dark ? "#303a4a" : "#d6e4ff"),
      selectedText: hex(t.text?.action?.primary?.focused ?? t.text?.default ?? t.text?.base ?? t.text, dark ? "#ffffff" : "#000000"),
      accent: hex(t.text?.action?.primary?.selected ?? t.primary, dark ? "#58a6ff" : "#0969da"),
      warning: hex(t.text?.feedback?.warning?.default ?? t.text?.feedback?.warning?.base ?? t.warning, "#d29922"),
    };
  });

  const topRow = (s: SettingsState): Row => ({
    id: "default", title: `${box(!!s.defaultOn)} ${TEXT.default.label}`, help: s.defaultError ?? TEXT.default.description, verb: "toggle",
    act: () => (s.defaultOn === undefined ? undefined : session.settings.setDefault(!s.defaultOn)),
  });
  const linesOf = (which: SettingsTab, s: SettingsState): Line[] => (!s.view ? [] : which === "muted" ? mutedLines(session, s, Math.min(screen().width, 80) - 8) : notificationLines(session, s));
  const top = createMemo(() => topRow(state()));
  const lines = createMemo(() => linesOf(tab(), state()));
  const rows = createMemo(() => [top(), ...lines().flatMap((l) => (l.type === "row" ? [l.row] : []))]);
  const at = createMemo(() => {
    const all = rows(); const c = cursor();
    let i = all.findIndex((r) => r.id === c.id);
    if (i < 0) i = Math.max(0, Math.min(c.index, all.length - 1));
    c.id = all[i]!.id; c.index = i;
    return i;
  });
  const selected = () => rows()[at()]!;

  const select = (i: number) => { session.cursor = { id: rows()[i]?.id, index: i }; setCursor(session.cursor); };
  const selectRow = (row: Row) => { const i = rows().findIndex((r) => r.id === row.id); if (i >= 0) select(i); };
  const move = (by: number) => select((at() + by + rows().length) % rows().length);
  const go = (to: SettingsTab) => { if (to === tab() || !state().view) return; session.settings.dismissUndo(); session.tab = to; session.top = 0; setTab(to); select(1); };
  const other = (): SettingsTab => (tab() === "muted" ? "notifications" : "muted");
  const run = (row: Row) => { void Promise.resolve(row.act?.()).catch((e) => toast(ctx, errorMessage(e))); };
  const add = (type: "user" | "text") => { if (tab() === "muted" && state().view) void addRule(session, type); };
  const unmuteNow = () => { const r = selected().rule; if (r && !r.readOnly) void session.settings.unmute(r.id).then(() => session.settings.dismissUndo()); };

  // The host puts the "modal" mode on while a dialog is open; its own escape binding closes the dialog.
  ctx.keymap.layer(() => ({
    mode: "modal",
    priority: 2,
    commands: ([
      ["up", () => move(-1)], ["down", () => move(1)], ["return", () => run(selected())], ["space", () => run(selected())],
      ["tab", () => go(other())], ["shift+tab", () => go(other())], ["left", () => go(other())], ["right", () => go(other())],
      ["a", () => add("user")], ["t", () => add("text")], ["ctrl+d", unmuteNow],
    ] as [string, () => void][]).map(([bind, f]) => ({ bind, title: `Auto-Fix settings: ${bind}`, group: "Dialog", run: () => { f(); } })),
  }));

  // The list scrolls in a window of its own: title, the top switch, tabs, help and footer stay where they are.
  const CHROME = 13;
  const height = createMemo(() => {
    const most = Math.max(lines().length, ...(["notifications", "muted"] as const).map((t) => linesOf(t, state()).length));
    return Math.max(3, Math.min(most, screen().height - CHROME));
  });
  const visible = createMemo(() => {
    const all = lines(); const n = height(); const id = selected().id;
    const line = all.findIndex((l) => l.type === "row" && l.row.id === id);
    let start = session.top;
    // the first rows show the top of the list, unless long config errors would push the selected row out of sight
    if (at() <= 1 && line < n) start = 0;
    else if (line >= 0) {
      const head = all[line - 1]?.type === "head" ? line - 1 : line;
      if (head < start) start = head; else if (line >= start + n) start = line - n + 1;
    }
    start = Math.max(0, Math.min(start, all.length - n));
    session.top = start;
    return all.slice(start, start + n);
  });

  const hints = () => {
    const row = selected(); const out = ["↑↓ move", `enter ${row.verb ?? "toggle"}`];
    if (state().view) { out.push("tab switch tab"); if (tab() === "muted") { out.push("a person", "t text"); if (row.rule && !row.rule.readOnly) out.push("ctrl+d unmute now"); } }
    out.push("esc close");
    return out;
  };

  // Hover follows real movement only: rows that scroll under a still pointer get "over" events, which would take the selection back.
  const item = (row: Row, dim = false) => {
    const on = () => selected().id === row.id;
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: a terminal box has no roles; the keys do the same
      <box flexDirection="row" flexShrink={0} height={1} gap={2} backgroundColor={on() ? colors().selected : "transparent"} onMouseMove={() => selectRow(row)} onMouseUp={() => { selectRow(row); run(row); }}>
        <text flexShrink={0} fg={colors().selectedText} content={on() ? "▌" : " "} />
        <text flexGrow={1} flexShrink={1} wrapMode="none" fg={dim ? colors().muted : on() ? colors().selectedText : colors().text} content={row.title} />
        <text flexShrink={0} wrapMode="none" fg={on() ? colors().selectedText : colors().muted} content={row.right ? `${row.right} ` : ""} />
      </box>
    );
  };
  const tabButton = (which: SettingsTab) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: a terminal box has no roles; the keys do the same
    <box flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={tab() === which ? colors().selected : "transparent"} onMouseUp={() => go(which)}>
      <text fg={tab() === which ? colors().selectedText : colors().muted} attributes={tab() === which ? BOLD : 0} content={which === "muted" ? tabTitle(state().view) : TEXT.tabs.notifications} />
    </box>
  );

  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <box flexDirection="row" flexShrink={0} justifyContent="space-between">
        <text fg={colors().text} attributes={BOLD} content={TEXT.dialogTitle} />
        {/* biome-ignore lint/a11y/noStaticElementInteractions: a terminal text has no roles; the escape key does the same */}
        <text fg={colors().muted} content="esc" onMouseUp={() => ctx.ui.dialog.clear()} />
      </box>
      <box height={1} flexShrink={0} />
      {/* rows are rebuilt when the state changes, so a row always acts on what it shows */}
      <For each={[top()]}>{(row) => item(row, state().defaultOn === undefined)}</For>
      <Show when={state().view} fallback={<box flexShrink={0} paddingTop={1}><text fg={colors().muted} content={loaded() ? "" : "Loading…"} /></box>}>
        <box height={1} flexShrink={0} />
        <box flexDirection="row" flexShrink={0} gap={1}>{tabButton("notifications")}{tabButton("muted")}</box>
        <box height={1} flexShrink={0} />
        <box flexDirection="column" flexShrink={0} height={height()} overflow="hidden" onMouseScroll={(e: any) => move(e?.scroll?.direction === "up" ? -1 : 1)}>
          <For each={visible()}>{(line) => {
            if (line.type === "gap") return <box height={1} flexShrink={0} />;
            if (line.type === "row") return item(line.row);
            if (line.type === "head") return (
              <box flexDirection="row" flexShrink={0} height={1} justifyContent="space-between">
                <text wrapMode="none" fg={colors().accent} attributes={BOLD} content={line.title} />
                <text wrapMode="none" fg={colors().muted} content={line.note ? `${line.note} ` : ""} />
              </box>
            );
            return (
              <box flexDirection="row" flexShrink={0} height={1} justifyContent="space-between" paddingLeft={line.warning ? 0 : 3}>
                <text wrapMode="none" flexShrink={1} fg={line.warning ? colors().warning : colors().muted} content={line.warning ? line.title : line.title.trimStart()} />
                <text wrapMode="none" flexShrink={0} fg={colors().muted} content={line.right ? `${line.right} ` : ""} />
              </box>
            );
          }}</For>
        </box>
      </Show>
      <box height={1} flexShrink={0} />
      <box height={2} flexShrink={0} overflow="hidden"><text wrapMode="word" fg={colors().muted} content={selected().help} /></box>
      <box height={1} flexShrink={0} />
      {/* one text per hint, so a narrow screen wraps between hints and never inside one */}
      <box flexDirection="row" flexWrap="wrap" flexShrink={0}>
        <For each={hints()}>{(h) => <box flexShrink={0} paddingRight={2}><text wrapMode="none" fg={colors().muted} content={h} /></box>}</For>
      </box>
    </box>
  );
}

/** The palette entry and `/autofix-settings`. Mounted in the app's own slot, so they exist with the sidebar hidden and without a merge request. */
export function SettingsCommands(props: { ctx: any }) {
  const { ctx } = props;
  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [{
      id: "opencode-autofix.settings",
      title: TEXT.dialogTitle,
      description: "Auto-Fix settings: when it starts and what reaches the agent",
      group: "Autofix",
      palette: true,
      slash: { name: "autofix-settings" },
      // after the palette or the slash list has closed itself
      run: () => { setTimeout(() => openSettings(ctx), 0); },
    }],
  }));
  return null;
}
