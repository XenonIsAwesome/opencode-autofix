/** @jsxImportSource solid-js */
// The Auto-Fix page of the Settings of the opencode 2.4.x desktop. Wording and logic are those of src/ui/model.ts, shared with
// src/native/settings.ts and the terminal UI; the switches and rows are the host's own components.
import { createEffect, createSignal, For, Index, on, onCleanup, Show } from "solid-js";
import { AutofixRpc } from "./rpc";
import {
  authorSuggestions, createSettings, eventCount, eventRows, peopleRules, RESEND_ROWS, ruleCount, ruleRows, ruleSwitch, tabTitle, TEXT,
  type SettingsState, type SettingsTab,
} from "./ui/model";

export const SETTINGS_CSS = `
.af-set{display:flex;flex-direction:column;font-size:13px;min-width:0}
.af-set-title{font-size:15px;font-weight:640;margin:0}
.af-set-sub{color:var(--text-weak,#8b949e);margin:4px 0 12px;line-height:1.5}
.af-tabs{display:flex;gap:18px;border-bottom:1px solid var(--border-weak-base,rgba(127,127,127,.25));margin-top:18px}
.af-tab{all:unset;cursor:pointer;display:flex;align-items:center;gap:6px;padding:0 0 8px;font-weight:500;white-space:nowrap;color:var(--text-weak,#8b949e);border-bottom:2px solid transparent}
.af-tab[aria-selected="true"]{color:var(--text-strong,inherit);border-bottom-color:currentColor}
.af-tab:focus-visible,.af-seg button:focus-visible,.af-btn:focus-visible,.af-chip:focus-visible,.af-undo button:focus-visible{outline:2px solid var(--border-active,#58a6ff);outline-offset:2px}
.af-count{font-size:11px;background:rgba(127,127,127,.2);border-radius:8px;padding:0 6px}
.af-group{margin:20px 0 8px}
.af-group-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.af-group-head h3{font-size:13px;margin:0;font-weight:600}
.af-note{color:var(--text-weak,#8b949e);font-size:12px;margin-top:3px;line-height:1.5}
.af-err{color:#f85149;font-size:12px;padding:4px 0}
.af-badge{font-size:12px;color:var(--text-weak,#8b949e);background:rgba(127,127,127,.18);border-radius:10px;padding:2px 9px;flex:none;white-space:nowrap}
.af-add-row{display:flex;flex-wrap:wrap;gap:8px;padding:12px 0;border-bottom:1px solid var(--border-weak-base,rgba(127,127,127,.2))}
.af-seg{display:flex;flex:none;margin:0;min-width:0;gap:2px;padding:2px;border:1px solid rgba(127,127,127,.35);border-radius:7px}
.af-seg button{all:unset;cursor:pointer;font-size:12px;font-weight:500;border-radius:5px;padding:3px 10px;white-space:nowrap;color:var(--text-weak,#8b949e)}
.af-seg button[aria-pressed="true"]{background:rgba(127,127,127,.25);color:var(--text-strong,inherit)}
.af-add-input{box-sizing:border-box;font:inherit;color:inherit;background:transparent;border:1px solid rgba(127,127,127,.4);border-radius:6px;padding:4px 8px;min-width:0;flex:1 1 180px}
.af-btn{all:unset;cursor:pointer;border:1px solid rgba(127,127,127,.5);border-radius:6px;padding:4px 10px;font-weight:500;white-space:nowrap}
.af-btn:hover,.af-chip:hover{background:rgba(127,127,127,.18)}
.af-add-help{flex-basis:100%;display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--text-weak,#8b949e)}
.af-chip{all:unset;cursor:pointer;font-size:12px;color:var(--text-strong,inherit);border:1px dashed rgba(127,127,127,.5);border-radius:10px;padding:1px 8px}
.af-rule{display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--border-weak-base,rgba(127,127,127,.2))}
.af-rule:last-child{border-bottom:none}
.af-kind{width:52px;flex:none;font-size:11px;font-weight:600;text-align:center;padding:2px 0;border-radius:4px;background:rgba(127,127,127,.18);color:var(--text-weak,#8b949e)}
.af-rule-main{flex:1;min-width:0}
.af-value{font-family:var(--font-family-mono,ui-monospace,monospace);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.af-locked{display:inline-flex;gap:6px;align-items:center;flex:none;font-size:12px;color:var(--text-weak,#8b949e);white-space:nowrap}
.af-nothing{padding:24px 0;text-align:center;color:var(--text-weak,#8b949e);line-height:1.6}
.af-nothing strong{display:block;font-weight:500;color:var(--text-strong,inherit)}
.af-undo{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:10px;background:rgba(127,127,127,.18);border-radius:8px;padding:7px 12px}
.af-undo button{all:unset;cursor:pointer;font-weight:600;color:var(--text-interactive-base,#58a6ff)}
.af-foot{color:var(--text-weak,#8b949e);font-size:12px;margin-top:18px}
`;

const Lock = () => <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="3" y="7" width="10" height="7" rx="1.5" /><path d="M5 7V5a3 3 0 016 0v2" /></svg>;

export function SettingsView(props: { ctx: any; input?: { target?: string } }) {
  const { ctx } = props;
  const rpc = () => ctx.client.rpc(AutofixRpc);
  const [state, setState] = createSignal<SettingsState>({});
  const settings = createSettings({
    settings: () => rpc().settings({}),
    setSettings: (i) => rpc().setSettings(i),
    filters: () => rpc().filters({}),
    changeFilters: (i) => rpc().changeFilters(i),
  }, (s) => setState(() => s));
  void settings.refresh();
  const timer = setInterval(() => void settings.refresh(), 5_000); // rules and muted events also change from commands, the agent and the TUI
  onCleanup(() => clearInterval(timer));

  const [tab, setTab] = createSignal<SettingsTab>("notifications");
  const go = (to: SettingsTab) => { if (to === tab()) return; settings.dismissUndo(); setTab(to); };
  // Settings search names the row it reveals: show the tab that row is on.
  createEffect(on(() => props.input?.target, (target) => { if (target === "autofix-mute-bots") go("muted"); else if (target === "autofix-default") go("notifications"); }));

  const [kind, setKind] = createSignal<"user" | "text">("user");
  let input: HTMLInputElement | undefined;
  const add = async () => {
    const typed = input?.value ?? "";
    // A refused value stays in the field to be corrected.
    if (await settings.mute(kind(), typed)) { if (input && input.value === typed) input.value = ""; }
  };

  const Row = (p: { id: string; title: string; description: string; children: any }) => <ctx.ui.SettingsRow id={p.id} title={p.title} description={p.description}>{p.children}</ctx.ui.SettingsRow>;
  const Toggle = (p: { id: string; title: string; description: string; on: boolean; disabled?: boolean; flip: (v: boolean) => void }) => (
    <Row id={p.id} title={p.title} description={p.description}>
      <ctx.ui.Switch label={p.title} hideLabel checked={p.on} disabled={p.disabled} onChange={(v: boolean) => p.flip(v)} />
    </Row>
  );
  const Card = (p: { children: any }) => <ctx.ui.SettingsSection>{p.children}</ctx.ui.SettingsSection>;
  const Group = (p: { title: string; note?: string; count?: string }) => (
    <div class="af-group">
      <div class="af-group-head"><h3>{p.title}</h3><Show when={p.count}><span class="af-note">{p.count}</span></Show></div>
      <Show when={p.note}><div class="af-note">{p.note}</div></Show>
    </div>
  );

  const body = () => (
    <div class="af-set" data-testid="autofix-settings-page">
      <Card>
        <Toggle id="autofix-default" title={TEXT.default.label} description={state().defaultError ?? TEXT.default.description} on={!!state().defaultOn} disabled={state().defaultOn === undefined} flip={(v) => void settings.setDefault(v)} />
      </Card>
      <Show when={state().error}><div class="af-err" role="alert">{state().error}</div></Show>
      <Show when={state().view}>
        {(v) => (
          <>
            <div class="af-tabs" role="tablist" aria-label={TEXT.dialogTitle}>
              <button type="button" role="tab" class="af-tab" data-testid="autofix-tab-notifications" aria-selected={tab() === "notifications"} on:click={() => go("notifications")}>{TEXT.tabs.notifications}</button>
              <button type="button" role="tab" class="af-tab" data-testid="autofix-tab-muted" aria-selected={tab() === "muted"} aria-label={tabTitle(v())} on:click={() => go("muted")}>
                {TEXT.tabs.muted}<Show when={peopleRules(v()).length}><span class="af-count">{peopleRules(v()).length}</span></Show>
              </button>
            </div>
            <Show when={tab() === "notifications"}>
              <Group title={TEXT.wake.heading} note={TEXT.wake.note} count={eventCount(v())} />
              <Card>
                <Index each={eventRows(v())}>{(e) => <Toggle id={`autofix-event-${e().key}`} title={e().label} description={e().locked ? `${e().description} · ${e().locked}` : e().description} on={e().on} disabled={!!e().locked} flip={(x) => void settings.setEvent(e().key, x)} />}</Index>
                <Row id="autofix-ended" title={TEXT.ended.label} description={TEXT.ended.description}><span class="af-badge">{TEXT.ended.badge}</span></Row>
              </Card>
              <Group title={TEXT.resend.heading} note={TEXT.resend.note} />
              <Card>
                <Index each={[...RESEND_ROWS]}>{(r) => <Toggle id={`autofix-resend-${r().key}`} title={r().label} description={r().description} on={v().resend[r().key]} flip={(x) => void settings.setResend(r().key, x)} />}</Index>
              </Card>
            </Show>
            <Show when={tab() === "muted"}>
              <For each={v().errors}>{(e) => <div class="af-err">{e}</div>}</For>
              <Group title={TEXT.botsHeading} />
              <Card>
                <Toggle id="autofix-mute-bots" title={TEXT.bots.label} description={ruleSwitch(v(), "bots").locked ? `${TEXT.bots.description} · ${ruleSwitch(v(), "bots").locked}` : TEXT.bots.description} on={ruleSwitch(v(), "bots").on} disabled={!!ruleSwitch(v(), "bots").locked} flip={(x) => void settings.setBots(x)} />
              </Card>
              <Group title={TEXT.people.heading} note={TEXT.people.note} count={ruleCount(v())} />
              <Card>
                <form class="af-add-row" on:submit={(e: Event) => { e.preventDefault(); void add(); }}>
                  <fieldset class="af-seg" aria-label="What to mute">
                    <button type="button" aria-pressed={kind() === "user"} on:click={() => setKind("user")}>{TEXT.add.person}</button>
                    <button type="button" aria-pressed={kind() === "text"} on:click={() => setKind("text")}>{TEXT.add.text}</button>
                  </fieldset>
                  <input ref={(el) => (input = el)} class="af-add-input" data-testid="autofix-mute-input" type="text" aria-label={kind() === "user" ? TEXT.add.person : TEXT.add.text} placeholder={kind() === "user" ? TEXT.add.personPlaceholder : TEXT.add.textPlaceholder} on:keydown={(e: KeyboardEvent) => e.stopPropagation()} />
                  <button type="submit" class="af-btn" data-testid="autofix-mute">{TEXT.add.mute}</button>
                  <div class="af-add-help">
                    <Show when={kind() === "user"} fallback={<span>{TEXT.add.textHelp}</span>}>
                      <Show when={authorSuggestions(v()).length}>
                        <span>{TEXT.add.authors}</span>
                        <For each={authorSuggestions(v())}>{(name) => <button type="button" class="af-chip" data-testid="autofix-author" on:click={() => void settings.mute("user", name)}>+ @{name}</button>}</For>
                      </Show>
                    </Show>
                  </div>
                </form>
                <Show when={!peopleRules(v()).length}><div class="af-nothing"><strong>{TEXT.empty.title}</strong>{TEXT.empty.description}</div></Show>
                <For each={ruleRows(v())}>{(r) => (
                  <div class="af-rule" data-testid="autofix-rule">
                    <span class="af-kind">{r.kind}</span>
                    <div class="af-rule-main"><div class="af-value" title={r.name}>{r.name}</div><div class="af-note">{r.detail}</div></div>
                    <Show when={!r.readOnly} fallback={<span class="af-locked"><Lock />{r.lock}</span>}>
                      <button type="button" class="af-btn" data-testid="autofix-unmute" on:click={() => void settings.unmute(r.id)}>{TEXT.add.unmute}</button>
                    </Show>
                  </div>
                )}</For>
              </Card>
              <Show when={state().undo}>
                {(u) => <div class="af-undo" role="status" data-testid="autofix-undo-bar"><span>Unmuted {u().name}</span><button type="button" data-testid="autofix-undo" on:click={() => void settings.undo()}>{TEXT.undo}</button></div>}
              </Show>
            </Show>
            <div class="af-foot">{TEXT.footer}</div>
          </>
        )}
      </Show>
    </div>
  );

  return (
    <Show when={ctx.ui.SettingsLayout} fallback={<div class="af-set"><h2 class="af-set-title">{TEXT.title}</h2><div class="af-set-sub">{TEXT.subtitle}</div>{body()}</div>}>
      <ctx.ui.SettingsLayout title={TEXT.title} description={TEXT.subtitle}>{body()}</ctx.ui.SettingsLayout>
    </Show>
  );
}
