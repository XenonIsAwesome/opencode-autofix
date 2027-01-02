// TUI companion plugin (opencode TUI only). It turns the server plugin's notices
// (synthetic inbox items tagged metadata.autofix) into visible toasts, because
// `resume:false` notices are otherwise invisible until the next agent run.
// Only node: builtins are imported; it must load on every opencode v2 version.
const seen = new Set<string>();

function findNotice(v: any, depth = 0): { text: string; description?: string; id?: string } | undefined {
  if (!v || typeof v !== "object" || depth > 6) return undefined;
  const md = v.metadata;
  if (md && typeof md === "object" && md.autofix === true && typeof v.text === "string") return { text: v.text, description: v.description, id: v.id };
  for (const k of Object.keys(v)) { const r = findNotice(v[k], depth + 1); if (r) return r; }
  return undefined;
}

const level = (t: string): "info" | "success" | "warning" | "error" =>
  /needs you|failed|error|expired|offline|not authenticated/i.test(t) ? "warning" : /merged|passed|fixed|logged in/i.test(t) ? "success" : "info";

import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createSignal, ErrorBoundary, For, onCleanup, Show } from "solid-js";
import { AutofixRpc, RPC_EVENT } from "./rpc";
import { canEnable, ciLook, ciPanel, COLORS, emptyText, entriesOf, metaParts, mrEnabled, mrIcon, mrName, mrRef } from "./ui/model";
import { hex, openSettings, SettingsCommands } from "./tui-settings";
import type { MrEntry, Summary } from "./core/view";
const logTo = process.env.OPENCODE_AUTOFIX_TUI_LOG;
const log = (m: string) => { if (logTo) try { appendFileSync(logTo, `${new Date().toISOString()} ${m}\n`); } catch { /* ignore */ } };

function openUrl(url: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { const c = spawn(cmd, args as string[], { detached: true, stdio: "ignore" }); c.on("error", () => {}); c.unref(); } catch { /* no opener available */ }
}

const UNDERLINE = 8; // opentui text attribute bit (TextAttributes.UNDERLINE); a literal so this file imports nothing from opentui

// Sidebar section: one row per merge request: [branch icon] [title / +add -del #iid] [dots / CI circle].
// Click the title to open the MR, the dots for the menu, the CI circle for the checks panel.
export function MrSection(props: { ctx: any; sessionID: string }) {
  const { ctx } = props;
  log("mr section render " + props.sessionID + " loc " + JSON.stringify(ctx.location));
  const [sum, setSum] = createSignal<Summary | undefined>();
  const [phase, setPhase] = createSignal(false);
  const loc = () => ({ location: ctx.location?.directory ? { directory: ctx.location.directory } : undefined });
  const rpc = () => { const c = ctx.client.rpc(AutofixRpc); return { summary: (i: any) => c.summary(i, loc()), setEnabled: (i: any) => c.setEnabled(i, loc()), addMr: (i: any) => c.addMr(i, loc()), removeMr: (i: any) => c.removeMr(i, loc()) }; };
  const refresh = () => { void rpc().summary({ sessionID: props.sessionID }).then((r: Summary) => { log("summary ok " + JSON.stringify(r).slice(0, 200)); setSum(r); }).catch((e: unknown) => log("summary failed " + JSON.stringify(e, Object.getOwnPropertyNames(e as object)).slice(0, 400))); };
  refresh();
  const poll = setInterval(refresh, 15_000);
  const breathe = setInterval(() => setPhase((p) => !p), 700);
  const off = ctx.data?.listen?.((event: any) => {
    const d = event?.details ?? event;
    if (d?.type === RPC_EVENT && d.data?.sessionID === props.sessionID) setSum(d.data.summary);
  });
  onCleanup(() => { clearInterval(poll); clearInterval(breathe); try { off?.(); } catch { /* ignore */ } });

  const dim = (c: string) => (c === COLORS.blue ? "#2b5a94" : c === COLORS.red ? "#7a2b29" : c);
  const menu = async (e: MrEntry) => {
    const s = sum(); if (!s) return;
    const on = mrEnabled(e, s); // each merge request is switched on and off by itself
    const pick = await ctx.ui.dialog.select({
      title: `MR ${mrName(e.mr)}`,
      options: [
        { title: "Open on GitLab", value: "open" },
        { title: "Copy Link", value: "copy" },
        ...(canEnable(e) ? [{ title: `[${on ? "x" : " "}] Auto-Fix`, description: on ? "on for this MR" : "off for this MR", value: "toggle" }] : []),
        ...(e.mr.added ? [{ title: "Stop watching this MR", description: "remove it from this list", value: "remove" }] : []),
        { title: "Add a merge request...", description: "from this or another project", value: "add" },
        { title: "Settings...", description: "for every branch", value: "settings" },
      ],
    });
    if (pick === "open") openUrl(e.mr.url);
    else if (pick === "copy") { const ok = ctx.renderer?.copyToClipboardOSC52?.(e.mr.url); ctx.ui.toast.show({ title: "autofix", message: ok === false ? "Copy not supported by this terminal" : "Link copied", variant: ok === false ? "warning" : "success", duration: 2500 }); }
    else if (pick === "toggle") await run(async () => rpc().setEnabled({ sessionID: props.sessionID, enabled: !on, ref: mrRef(e.mr) }));
    else if (pick === "remove") await run(() => rpc().removeMr({ sessionID: props.sessionID, ref: mrRef(e.mr) }));
    else if (pick === "add") await add();
    else if (pick === "settings") openSettings(ctx, props.sessionID);
  };
  /** Run a call that may be refused (unknown project, no access, not allowed): show the reason instead of failing silently. */
  const run = async (f: () => Promise<Summary>) => {
    try { setSum(await f()); } catch (err: any) { ctx.ui.toast.show({ title: "autofix", message: String(err?.message ?? err).slice(0, 200), variant: "warning", duration: 6000 }); }
  };
  /** Ask for a merge request of this project or another one: a number, group/project!number or an address. */
  const add = async () => {
    const ref = await ctx.ui.dialog.prompt?.({ title: "Add a merge request", description: "A number, group/project!number or the web address of a merge request", placeholder: "group/project!123" });
    if (typeof ref === "string" && ref.trim()) await run(() => rpc().addMr({ sessionID: props.sessionID, ref: ref.trim() }));
  };
  /** The checks panel: the failed jobs (pick one to open it), the counts in the title, and a button to the pipeline. */
  const checks = async (e: MrEntry) => {
    const p = ciPanel(e.ciDetail);
    const counts = p.failed.length ? p.summary : p.rows.map((r) => `${r.count} ${r.label.toLowerCase()}`).join(", ");
    const options = [
      ...p.failed.map((j, i) => ({ title: `✗ ${j.name}`, description: "Open job", value: `job:${i}` })),
      ...(p.pipelineUrl ? [{ title: "Open pipeline", description: "Open the pipeline on GitLab", value: "pipeline" }] : []),
    ];
    if (!options.length) { ctx.ui.toast.show({ title: "autofix", message: e.ciLabel, variant: "info", duration: 2500 }); return; }
    const pick = await ctx.ui.dialog.select({ title: `Checks · MR !${e.mr.number}${counts ? ` · ${counts}` : ` · ${e.ciLabel}`}`, options });
    if (pick === "pipeline" && p.pipelineUrl) openUrl(p.pipelineUrl);
    else if (typeof pick === "string" && pick.startsWith("job:")) { const j = p.failed[Number(pick.slice(4))]; if (j?.url) openUrl(j.url); }
  };

  const row = (e: MrEntry) => {
    const look = () => ciLook(e.ci);
    const ciColor = () => (look().breathing && phase() ? dim(look().color) : look().color);
    return (
      <box flexDirection="row" gap={1}>
        <text fg={mrIcon(e.mr.state).color} content={mrIcon(e.mr.state).tui} />
        <box flexDirection="column" flexGrow={1}>
          <text fg={hex(ctx.theme?.text, "#888888")} wrapMode="none" attributes={UNDERLINE} content={e.mr.title} onMouseUp={() => openUrl(e.mr.url)} />
          <box flexDirection="row" gap={1}>
            <For each={metaParts(e.mr)}>{(p) => <text fg={p.kind === "additions" ? COLORS.green : p.kind === "deletions" ? COLORS.red : COLORS.gray} content={p.kind === "comments" ? `\u{1F4AC} ${p.text}` : p.text} />}</For>
            <Show when={mrEnabled(e, sum())}><text fg={COLORS.gray}>· autofix</text></Show>
          </box>
        </box>
        <box flexDirection="column" width={3}>
          <text fg={COLORS.gray} onMouseUp={() => void menu(e)}>···</text>
          <text fg={ciColor()} content={look().hollow ? " ○ " : look().icon === "pass" ? " ✓ " : look().icon === "fail" ? " ✗ " : " ● "} onMouseUp={() => void checks(e)} />
        </box>
      </box>
    );
  };

  return (
    <Show when={entriesOf(sum()).length} fallback={<box flexDirection="row" gap={1}><text fg={COLORS.gray}>⎇</text><text fg={COLORS.gray} content={emptyText(sum())} /></box>}>
      <box flexDirection="column" gap={1}><For each={entriesOf(sum())}>{(e) => row(e)}</For><text fg={COLORS.gray} onMouseUp={() => void add()}>+ add merge request</text></box>
    </Show>
  );
}

export default {
  id: "opencode-autofix-tui",
  setup(ctx: any) {
    log("setup");
    log("slot api " + typeof ctx.ui?.slot + " rpc " + typeof ctx.client?.rpc);
    const unslot = ctx.ui?.slot?.({ append: "sidebar.content", render: (input: { sessionID: string }) => <ErrorBoundary fallback={(e: unknown) => { log("render error " + String((e as any)?.stack ?? e)); return <text>autofix: render error</text>; }}><MrSection ctx={ctx} sessionID={input.sessionID} /></ErrorBoundary> });
    // The settings commands are registered from the app's own slot, which is always mounted (the sidebar may be hidden).
    let uncommand: (() => void) | undefined;
    try { uncommand = ctx.ui?.slot?.({ append: "app", render: () => <ErrorBoundary fallback={(e: unknown) => { log("command error " + String((e as any)?.stack ?? e)); return null; }}><SettingsCommands ctx={ctx} /></ErrorBoundary> }); } catch (e) { log("no app slot " + String(e)); }
    const off = ctx.data?.listen?.((event: any) => {
      try {
        const d = event?.details ?? event;
        log("event " + String(d?.type));
        const n = findNotice(d);
        if (!n) return;
        log("notice " + n.text.slice(0, 60));
        // The inbox id is the same across the events of one notice and new for each notice, so a repeated text shows again.
        const key = d?.data?.inboxID ?? n.id ?? d?.id ?? n.text;
        if (seen.has(key)) return;
        seen.add(key);
        if (seen.size > 500) seen.clear();
        // Agent-bound batches are long: show only the first line as a toast.
        const first = n.text.split("\n").find((l) => l.trim()) ?? n.text;
        ctx.ui.toast.show({ title: "autofix", message: first.slice(0, 200), variant: level(n.text), duration: 8000 });
      } catch { /* a toast must never break the TUI */ }
    });
    return () => { try { off?.(); } catch { /* ignore */ } try { unslot?.(); } catch { /* ignore */ } try { uncommand?.(); } catch { /* ignore */ } };
  },
};
