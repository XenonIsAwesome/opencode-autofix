// The Auto-Fix page of the app's Settings. Wording and logic are those of src/ui/model.ts, shared with src/gui.tsx and the terminal UI.
import {
  authorSuggestions, createSettings, eventCount, eventRows, RESEND_ROWS, ruleCount, ruleRows, ruleSwitch, tabTitle, TEXT, peopleRules,
  type FilterView, type RuleRow, type SettingsTab,
} from "../ui/model";
import { errorLine, ui, weak, type Kit } from "./kit";

export function makeSettings(kit: Kit) {
  const { ctx, call, redraw } = kit;
  const inputs = { user: ctx.CreateEditor(), text: ctx.CreateEditor() };
  const settings = createSettings({
    settings: () => call("settings"),
    setSettings: (i) => call("setSettings", i),
    filters: () => call("filters"),
    changeFilters: (i) => call("changeFilters", i),
  }, () => redraw());
  let tab: SettingsTab = "notifications";
  let kind: "user" | "text" = "user";
  let shown = false;
  let revealed: string | undefined;

  // Rules and muted events also change from commands, the agent and the TUI. Read again while the page has been opened.
  const timer = setInterval(() => { if (shown) void settings.refresh(); }, 5_000);
  ctx.Disposing.Connect(() => clearInterval(timer));

  const go = (to: SettingsTab) => { if (to === tab) return; tab = to; settings.dismissUndo(); redraw(); };
  const toggle = (id: string, title: string, value: boolean, set: (v: boolean) => void, description: string, disabled?: boolean) =>
    ui.settingsRow({ key: id, id, title, description }, ui.switch({ key: `${id}-switch`, label: title, checked: value, disabled, onChange: (e: UiEvent) => set(!!e.checked) }));
  const card = (rows: (UiNode | null)[]) => ui.settingsList({}, rows);
  const heading = (title: string, note?: string, count?: string) => ui.col({ gap: 2, mt: 12 }, [
    ui.row({ gap: 8, align: "center" }, [ui.text(title, { weight: "semibold", color: "text-strong" }), ui.spacer({ grow: 1 }), count ? weak(count, { noWrap: true }) : null]),
    note ? weak(note, { wrap: true }) : null,
  ]);

  const notifications = (v: FilterView): (UiNode | null)[] => [
    heading(TEXT.wake.heading, TEXT.wake.note, eventCount(v)),
    card([
      ...eventRows(v).map((e) => toggle(`autofix-event-${e.key}`, e.label, e.on, (on) => void settings.setEvent(e.key, on), e.locked ? `${e.description} · ${e.locked}` : e.description, !!e.locked)),
      ui.settingsRow({ key: "autofix-ended", id: "autofix-ended", title: TEXT.ended.label, description: TEXT.ended.description }, ui.badge({ text: TEXT.ended.badge })),
    ]),
    heading(TEXT.resend.heading, TEXT.resend.note),
    card(RESEND_ROWS.map((r) => toggle(`autofix-resend-${r.key}`, r.label, v.resend[r.key], (on) => void settings.setResend(r.key, on), r.description))),
  ];

  const add = async () => {
    const editor = inputs[kind];
    const typed = editor.Text();
    // A refused value stays in the field to be corrected.
    if (await settings.mute(kind, typed)) { if (editor.Text() === typed) editor.SetText(""); redraw(); }
  };
  const ruleRow = (r: RuleRow) => ui.row({ key: `rule-${r.id}`, gap: 12, align: "center", pad: 12 }, [
    ui.badge({ text: r.kind }),
    ui.col({ grow: 1, shrink: true, gap: 2 }, [ui.text(r.name, { mono: true, size: 12, truncate: true, help: r.name }), weak(r.detail, { wrap: true })]),
    r.readOnly
      ? ui.row({ gap: 6, align: "center" }, [ui.icon("lock", { size: 13, color: "icon-weak" }), weak(r.lock!, { noWrap: true })])
      : ui.button({ key: `unmute-${r.id}`, text: TEXT.add.unmute, size: "small", variant: "outline", onPress: () => void settings.unmute(r.id) }),
  ]);

  const muted = (v: FilterView): (UiNode | null)[] => {
    const bots = ruleSwitch(v, "bots");
    const rules = ruleRows(v);
    const suggestions = kind === "user" ? authorSuggestions(v) : [];
    const undo = settings.state().undo;
    return [
      ...v.errors.map((e) => errorLine(e)),
      heading(TEXT.botsHeading),
      card([toggle("autofix-mute-bots", TEXT.bots.label, bots.on, (on) => void settings.setBots(on), bots.locked ? `${TEXT.bots.description} · ${bots.locked}` : TEXT.bots.description, !!bots.locked)]),
      heading(TEXT.people.heading, TEXT.people.note, ruleCount(v)),
      card([
        ui.col({ key: "add-row", gap: 8, pad: 12 }, [
          ui.row({ gap: 8, align: "center", wrap: true }, [
            ui.segmented({ key: "add-kind", label: "What to mute", showLabels: true, value: kind, items: [{ id: "user", label: TEXT.add.person }, { id: "text", label: TEXT.add.text }], onChange: (e: UiEvent) => { kind = e.value === "text" ? "text" : "user"; redraw(); } }),
            ui.field({ key: `add-${kind}`, editor: inputs[kind], grow: 1, minW: 180, size: "small", label: kind === "user" ? TEXT.add.person : TEXT.add.text, placeholder: kind === "user" ? TEXT.add.personPlaceholder : TEXT.add.textPlaceholder, onSubmit: () => void add() }),
            ui.button({ key: "add-mute", text: TEXT.add.mute, size: "small", variant: "outline", onPress: () => void add() }),
          ]),
          kind === "text" ? weak(TEXT.add.textHelp, { wrap: true }) : suggestions.length ? ui.row({ gap: 6, align: "center", wrap: true }, [
            weak(TEXT.add.authors),
            ...suggestions.map((name) => ui.button({ key: `author-${name}`, text: `+ @${name}`, size: "small", variant: "ghost-muted", onPress: () => void settings.mute("user", name) })),
          ]) : null,
        ]),
        ...(peopleRules(v).length ? rules.map(ruleRow) : [ui.col({ key: "empty", gap: 4, pad: 24, align: "center" }, [ui.text(TEXT.empty.title, { weight: "semibold" }), weak(TEXT.empty.description, { wrap: true })])]),
      ]),
      undo ? ui.frame({ key: "undo-bar", direction: "row", gap: 8, pad: 8, radius: 8, fill: "surface-3", align: "center" }, [
        ui.text(`Unmuted ${undo.name}`, { truncate: true, shrink: true }), ui.spacer({ grow: 1 }),
        ui.button({ key: "undo", text: TEXT.undo, size: "small", variant: "ghost-muted", onPress: () => void settings.undo() }),
      ]) : null,
    ];
  };

  return (view: View, target?: string): UiNode => {
    // The host has no "page opened" event. A memo lives as long as the drawn page, so it is built once for each opening.
    const opened = view.Memo("autofix-opened", 0, () => { tab = "notifications"; revealed = undefined; settings.dismissUndo(); return null; });
    if (!shown) { shown = true; task.defer(() => void settings.refresh()); }
    // A search result is revealed once; the user can switch tabs afterwards.
    if (target !== revealed) { revealed = target; if (target === "autofix-mute-bots") tab = "muted"; else if (target === "autofix-default") tab = "notifications"; }
    const s = settings.state();
    const v = s.view;
    const count = v ? peopleRules(v).length : 0;
    return ui.col({ gap: 8 }, [
      opened,
      card([toggle("autofix-default", TEXT.default.label, !!s.defaultOn, (on) => void settings.setDefault(on), s.defaultError ?? TEXT.default.description, s.defaultOn === undefined)]),
      errorLine(s.error),
      ...(v ? [
        ui.tabs({ key: "tabs", variant: "underline", value: tab, items: [{ id: "notifications", label: TEXT.tabs.notifications }, { id: "muted", label: TEXT.tabs.muted, ...(count ? { badge: String(count) } : {}) }], onChange: (e: UiEvent) => go(e.value === "muted" ? "muted" : "notifications") }),
        ...(tab === "muted" ? muted(v) : notifications(v)),
        weak(TEXT.footer, { wrap: true, mt: 12 }),
      ] : []),
    ]);
  };
}
