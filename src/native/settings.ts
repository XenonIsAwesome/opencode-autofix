// The Auto-Fix page of the app's Settings: the default, the notification filters and what is muted (the same rows as src/gui.tsx).
import { EVENT_LABELS, isFilterView, mutedGroups, mutedLine, mutedRuleTitle, recentAuthors, RESEND_LABELS, ruleSwitch, sourceText, type FilterView } from "../ui/model";
import { errorText } from "./client";
import { errorLine, ui, weak, type Kit } from "./kit";

export function makeSettings(kit: Kit) {
  const { ctx, call, redraw } = kit;
  const muteUser = ctx.CreateEditor();
  const muteText = ctx.CreateEditor();
  let on: boolean | undefined;
  let view: FilterView | undefined;
  let err: string | undefined;
  let filterErr: string | undefined;
  let muted = false;
  let shown = false;
  let seen = "";

  const changed = () => { const now = JSON.stringify([on, view, err, filterErr]); if (now !== seen) { seen = now; redraw(); } };
  const take = (r: unknown) => { if (isFilterView(r)) view = r; };
  const refresh = async () => {
    try { on = !!(await call("settings")).defaultEnabled; err = undefined; } catch (e) { err = errorText(e); }
    try { take(await call("filters")); } catch { /* an older server plugin has no filters */ }
    changed();
  };
  const flip = async (v: boolean) => {
    const before = on; on = v; changed();
    try { on = !!(await call("setSettings", { defaultEnabled: v })).defaultEnabled; err = undefined; } catch (e) { on = before; err = errorText(e); }
    changed();
  };
  const change = async (input: Record<string, unknown>) => {
    try { take(await call("changeFilters", input)); filterErr = undefined; } catch (e) { filterErr = errorText(e); await refresh(); }
    changed();
  };
  // Rules and muted events also change from commands, the agent and the TUI. Read again while the page has been opened.
  const timer = setInterval(() => { if (shown) void refresh(); }, 10_000);
  ctx.Disposing.Connect(() => clearInterval(timer));

  const toggle = (id: string, title: string, value: boolean, set: (v: boolean) => void, description?: string, disabled?: boolean) =>
    ui.settingsRow({ key: id, id, title, description }, ui.switch({ key: `${id}-switch`, label: title, checked: value, disabled, onChange: (e: UiEvent) => set(!!e.checked) }));
  const card = (rows: (UiNode | null)[]) => ui.settingsList({}, rows);
  const heading = (text: string) => ui.text(text, { weight: "semibold", color: "text-strong", mt: 8 });

  const mute = (type: "user" | "text", editor: Editor, title: string, description: string, placeholder: string) => {
    const add = () => { const value = editor.Text().trim(); if (value) { editor.SetText(""); void change({ add: { type, value } }); } };
    return ui.settingsRow({ id: `autofix-mute-${type}`, title, description }, ui.row({ gap: 6, align: "center" }, [
      ui.field({ key: `mute-${type}-input`, editor, w: 200, size: "small", label: title, placeholder, onSubmit: add }),
      ui.button({ key: `mute-${type}`, text: "Mute", size: "small", variant: "outline", onPress: add }),
    ]));
  };

  const filterRows = (v: FilterView): (UiNode | null)[] => {
    const bots = ruleSwitch(v, "bots");
    const authors = recentAuthors(v);
    return [
      heading("Notification filters"),
      weak("Muted events never reach the agent. The sidebar and comment counts still show them.", { wrap: true }),
      errorLine(filterErr),
      ...v.errors.map((e) => errorLine(e)),
      card([
        ...v.events.map((e) => { const s = ruleSwitch(v, "event", e); return toggle(`autofix-event-${e}`, `Mute ${(EVENT_LABELS[e] ?? e).toLowerCase()}`, s.on, (value) => void change(value ? { add: { type: "event", value: e } } : { remove: s.id }), s.locked ?? (s.agent ? "added by the agent" : undefined), !!s.locked); }),
        toggle("autofix-bots", "Mute all bots", bots.on, (value) => void change(value ? { add: { type: "bots" } } : { remove: bots.id }), bots.locked ?? (bots.agent ? "added by the agent" : "Threads started by access tokens and service accounts"), !!bots.locked),
        ...(["onReopen", "onEdit"] as const).map((k) => toggle(`autofix-resend-${k}`, RESEND_LABELS[k], v.resend[k], (value) => void change({ resend: { [k]: value } }))),
        mute("user", muteUser, "Mute a user", "Threads they start never reach the agent", "user name"),
        mute("text", muteText, "Mute a text", "In a thread's first comment. /pattern/ is a regular expression", "phrase or /pattern/"),
        ui.settingsRow({ id: "autofix-muted-open", title: "Muted", description: "What is muted, what it caught, and unmute buttons" }, ui.button({ key: "muted-open", text: `View muted (${v.rules.length})`, size: "small", variant: "outline", onPress: () => { muted = true; redraw(); } })),
      ]),
      authors.length ? heading("Recent comment authors") : null,
      authors.length ? card(authors.map((a) => ui.settingsRow({ key: `author-${a.username}`, id: `autofix-author-${a.username}`, title: `@${a.username}`, description: a.kind }, a.muted ? weak("muted") : ui.button({ key: `author-mute-${a.username}`, text: "Mute", size: "small", variant: "outline", onPress: () => void change({ add: { type: "user", value: a.username } }) })))) : null,
    ];
  };

  const mutedRows = (v: FilterView): (UiNode | null)[] => [
    ui.row({}, [ui.button({ key: "muted-back", text: "Back to Auto-Fix", icon: "arrow-left", size: "small", variant: "outline", onPress: () => { muted = false; redraw(); } })]),
    heading("Muted"),
    errorLine(filterErr),
    v.rules.length ? card(mutedGroups(v).map((g) => ui.col({}, [
      ui.settingsRow({ id: `autofix-rule-${g.rule.id}`, title: mutedRuleTitle(g.rule), description: [sourceText(g.rule), ...g.events.map((m) => `↳ ${mutedLine(m)}`)].join("\n") },
        g.rule.source === "app" ? ui.button({ key: `unmute-${g.rule.id}`, text: "Unmute", size: "small", variant: "outline", onPress: () => void change({ remove: g.rule.id }) }) : undefined),
    ]))) : weak("Nothing is muted."),
  ];

  return (): UiNode => {
    if (!shown) { shown = true; task.defer(() => void refresh()); }
    const rows: (UiNode | null)[] = muted && view ? mutedRows(view) : [
      card([toggle("autofix-default", "Auto-Fix on by default", !!on, (v) => void flip(v), err ? `Not available: ${err}` : "Start Auto-Fix by itself on every branch you have not chosen for yet. A branch where you turned it off stays off.", on === undefined)]),
      ...(view ? filterRows(view) : []),
    ];
    return ui.col({ gap: 8 }, rows);
  };
}
