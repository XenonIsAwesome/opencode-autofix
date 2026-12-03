/** @jsxImportSource solid-js */
// Desktop UI plugin (opencode 2.4+; ./gui-experimental). A pinned side-panel tab "Merge request" with the MR card.
// Layout: [branch icon] [⋮ / CI circle] [title / +add −del #iid]. All data comes from the server plugin over RPC.
import { Panel, Plugin, Style } from "@opencode/plugin/gui";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { AutofixRpc } from "./rpc";
import { ciLook, COLORS, emptyText, fmtDelta, mrIcon } from "./ui/model";
import type { Summary } from "./core/view";

const CSS = `
.af-card{display:grid;grid-template-columns:auto 1fr auto;column-gap:8px;padding:12px;font-size:13px;line-height:1.3;color:var(--text-strong,inherit);position:relative}
.af-col{display:flex;flex-direction:column;align-items:center;gap:6px}
.af-col.mid{align-items:center}
.af-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.af-meta{display:flex;gap:6px;margin-top:3px;font-variant-numeric:tabular-nums;color:var(--text-weak,#8b949e)}
.af-dots{all:unset;cursor:pointer;display:grid;place-items:center;width:22px;height:18px;border-radius:4px;color:var(--text-weak,#8b949e)}
.af-dots:hover{background:rgba(127,127,127,.18)}
.af-ci{width:10px;height:10px;border-radius:50%;box-sizing:border-box}
.af-ci.hollow{border:2px solid ${COLORS.gray}}
.af-ci.breathe{animation:af-breathe 1.6s ease-in-out infinite}
@keyframes af-breathe{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.8)}}
.af-menu{position:absolute;z-index:50;top:36px;right:12px;min-width:190px;padding:4px;border-radius:8px;background:var(--surface-raised-stronger-non-alpha,#fff);border:1px solid rgba(127,127,127,.35);box-shadow:0 6px 20px rgba(0,0,0,.25)}
.af-item{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:6px 10px;border-radius:5px;cursor:pointer;font-size:13px}
.af-item:hover{background:rgba(127,127,127,.18)}
.af-box{width:14px;height:14px;border:1.5px solid rgba(127,127,127,.8);border-radius:3px;display:grid;place-items:center;font-size:11px;line-height:1}
.af-box.on{background:${COLORS.green};border-color:${COLORS.green};color:#fff}
.af-empty{padding:12px;color:var(--text-weak,#8b949e);font-size:13px}
`;

const svg = (children: any, color: string) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke={color} stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{children}</svg>
);
/** Git-branch (open), git-merge (merged), branch with a cross (closed): the shape changes with the state, not only the color. */
function MrGlyph(props: { state: "open" | "merged" | "closed" }) {
  const color = () => mrIcon(props.state).color;
  return (
    <Show when={props.state === "open"} fallback={
      <Show when={props.state === "merged"} fallback={svg(<><circle cx="4" cy="3.5" r="1.7" /><circle cx="4" cy="12.5" r="1.7" /><path d="M4 5.2v5.6" /><path d="M9.5 5.5l4 4M13.5 5.5l-4 4" /></>, color())}>
        {svg(<><circle cx="4" cy="3.5" r="1.7" /><circle cx="4" cy="12.5" r="1.7" /><circle cx="12" cy="8" r="1.7" /><path d="M4 5.2v5.6" /><path d="M4 5.2c0 3 4 1.4 6.3 2.8" /></>, color())}
      </Show>}>
      {svg(<><circle cx="4" cy="3.5" r="1.7" /><circle cx="4" cy="12.5" r="1.7" /><circle cx="12" cy="5" r="1.7" /><path d="M4 5.2v5.6" /><path d="M12 6.7c0 3-8 1.5-8 4" /></>, color())}
    </Show>
  );
}
const Dots = () => <svg width="14" height="4" viewBox="0 0 14 4" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2" r="1.5" /><circle cx="7" cy="2" r="1.5" /><circle cx="12" cy="2" r="1.5" /></svg>;

export function MrCard(props: { ctx: any; sessionID: string | undefined; directory: string | undefined }) {
  const { ctx } = props;
  const [sum, setSum] = createSignal<Summary | undefined>();
  const [menu, setMenu] = createSignal(false);
  const [err, setErr] = createSignal<string | undefined>();
  const call = <K extends "summary" | "setEnabled">(name: K, input: any): Promise<Summary> => {
    const rpc = ctx.client.rpc(AutofixRpc);
    return rpc[name](input, props.directory ? { location: { directory: props.directory } } : undefined);
  };
  const refresh = () => { const id = props.sessionID; if (id) void call("summary", { sessionID: id }).then((r) => { setErr(undefined); setSum(r); }).catch((e: any) => setErr(String(e?.message ?? e?.type ?? e))); };
  createEffect(() => { void props.sessionID; setSum(undefined); setMenu(false); refresh(); });
  const poll = setInterval(refresh, 15_000);
  const stop = ctx.client.rpc(AutofixRpc).events.on("changed", (e: any) => { if (e.data?.sessionID === props.sessionID) setSum(e.data.summary); });
  const close = () => setMenu(false);
  document.addEventListener("click", close);
  onCleanup(() => { clearInterval(poll); try { stop?.(); } catch { /* ignore */ } document.removeEventListener("click", close); });

  const toggle = async () => { const s = sum(); if (!s || !props.sessionID) return; setSum(await call("setEnabled", { sessionID: props.sessionID, enabled: !s.enabled })); };
  return (
    <Show when={sum()?.mr} fallback={<div class="af-empty">{err() ? `Autofix is not available: ${err()}` : emptyText(sum())}</div>}>
      {(mr: () => NonNullable<Summary["mr"]>) => {
        const look = () => ciLook(sum()!.ci);
        return (
          <div class="af-card" data-testid="autofix-mr-card">
            <div class="af-col" title={`merge request ${mrIcon(mr().state).label}`}><MrGlyph state={mr().state} /></div>
            <div style={{ "min-width": "0" }}>
              <div class="af-title" title={mr().title}>{mr().title}</div>
              <div class="af-meta">
                <Show when={mr().additions !== undefined}><span style={{ color: COLORS.green }}>{fmtDelta(mr().additions, "+")}</span><span style={{ color: COLORS.red }}>{fmtDelta(mr().deletions, "-")}</span></Show>
                <span>#{mr().number}</span>
              </div>
            </div>
            <div class="af-col mid">
              <button type="button" class="af-dots" aria-label="Merge request actions" data-testid="autofix-menu-button" on:click={(e: MouseEvent) => { e.stopPropagation(); setMenu(!menu()); }}><Dots /></button>
              <span class="af-ci" classList={{ hollow: look().hollow, breathe: look().breathing }} style={{ background: look().hollow ? "transparent" : look().color }} title={sum()!.ciLabel} data-ci={sum()!.ci} data-testid="autofix-ci" />
            </div>
            <Show when={menu()}>
              <div class="af-menu" role="menu" on:click={(e: MouseEvent) => e.stopPropagation()}>
                <button type="button" class="af-item" role="menuitem" on:click={() => { ctx.system.openExternal(mr().url); close(); }}>Open on GitLab</button>
                <button type="button" class="af-item" role="menuitem" on:click={() => { void ctx.system.copy(mr().url); close(); }}>Copy Link</button>
                <button type="button" class="af-item" role="menuitemcheckbox" aria-checked={sum()!.enabled} on:click={() => void toggle()}>
                  <span class="af-box" classList={{ on: sum()!.enabled }}>{sum()!.enabled ? "✓" : ""}</span>Auto-Fix
                </button>
              </div>
            </Show>
          </div>
        );
      }}
    </Show>
  );
}

export default Plugin.define({
  setup(ctx: any) {
    ctx.add(Style, CSS);
    const tab = { id: "mr", title: "Merge request", pinned: true as const, closable: false as const, label: () => <span>Merge request</span> };
    ctx.add(Panel, {
      id: "mr", region: "side", width: "narrow",
      list: () => [tab],
      render: (p: any) => <MrCard ctx={ctx} sessionID={p.session.id} directory={p.session.directory} />,
    });
  },
});
