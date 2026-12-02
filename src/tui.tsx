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
import { createSignal, ErrorBoundary, onCleanup, Show } from "solid-js";
import { AutofixRpc, RPC_EVENT } from "./rpc";
import { ciLook, COLORS, fmtDelta, mrIcon } from "./ui/model";
import type { Summary } from "./core/view";
const logTo = process.env.OPENCODE_AUTOFIX_TUI_LOG;
const log = (m: string) => { if (logTo) try { appendFileSync(logTo, `${new Date().toISOString()} ${m}\n`); } catch { /* ignore */ } };

/** Theme colors may be RGBA objects of the host: pass opentui a plain hex string. */
function hex(c: any, fallback: string): string {
  if (typeof c === "string") return c;
  const to = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
  if (c && typeof c.r === "number" && typeof c.g === "number" && typeof c.b === "number") return `#${to(c.r)}${to(c.g)}${to(c.b)}`;
  if (c && c.buffer && c.buffer.length >= 3) return `#${to(c.buffer[0])}${to(c.buffer[1])}${to(c.buffer[2])}`;
  return fallback;
}

function openUrl(url: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { const c = spawn(cmd, args as string[], { detached: true, stdio: "ignore" }); c.on("error", () => {}); c.unref(); } catch { /* no opener available */ }
}

// Sidebar section: [branch icon] [dots / CI circle] [title / +add -del #iid]. Click the dots for the menu.
export function MrSection(props: { ctx: any; sessionID: string }) {
  const { ctx } = props;
  log("mr section render " + props.sessionID + " loc " + JSON.stringify(ctx.location));
  const [sum, setSum] = createSignal<Summary | undefined>();
  const [phase, setPhase] = createSignal(false);
  const loc = () => ({ location: ctx.location?.directory ? { directory: ctx.location.directory } : undefined });
  const rpc = () => { const c = ctx.client.rpc(AutofixRpc); return { summary: (i: any) => c.summary(i, loc()), setEnabled: (i: any) => c.setEnabled(i, loc()) }; };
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
  const menu = async () => {
    const s = sum(); if (!s?.mr) return;
    const pick = await ctx.ui.dialog.select({
      title: `MR !${s.mr.number}`,
      options: [
        { title: "Open on GitLab", value: "open" },
        { title: "Copy Link", value: "copy" },
        { title: `[${s.enabled ? "x" : " "}] Auto-Fix`, description: s.enabled ? "on for this MR" : "off for this MR", value: "toggle" },
      ],
    });
    if (pick === "open") openUrl(s.mr.url);
    else if (pick === "copy") { const ok = ctx.renderer?.copyToClipboardOSC52?.(s.mr.url); ctx.ui.toast.show({ title: "autofix", message: ok === false ? "Copy not supported by this terminal" : "Link copied", variant: ok === false ? "warning" : "success", duration: 2500 }); }
    else if (pick === "toggle") setSum(await rpc().setEnabled({ sessionID: props.sessionID, enabled: !s.enabled }));
  };

  return (
    <Show when={sum()?.mr} fallback={<box flexDirection="row" gap={1}><text fg={COLORS.gray}>⎇</text><text fg={COLORS.gray} content={sum()?.enabled ? "autofix: waiting for an MR" : "no merge request"} /></box>}>
      {(mr: () => NonNullable<Summary["mr"]>) => {
        const look = () => ciLook(sum()!.ci);
        const ciColor = () => (look().breathing && phase() ? dim(look().color) : look().color);
        return (
          <box flexDirection="row" gap={1}>
            <text fg={mrIcon(mr().state).color} content={mrIcon(mr().state).tui} />
            <box flexDirection="column" width={1}>
              <text fg={COLORS.gray} onMouseDown={menu}>⋮</text>
              <text fg={ciColor()} content={look().hollow ? "○" : "●"} />
            </box>
            <box flexDirection="column" flexGrow={1}>
              <text fg={hex(ctx.theme?.text, "#888888")} wrapMode="none" content={mr().title} />
              <box flexDirection="row" gap={1}>
                <Show when={mr().additions !== undefined}><text fg={COLORS.green} content={fmtDelta(mr().additions, "+")} /><text fg={COLORS.red} content={fmtDelta(mr().deletions, "-")} /></Show>
                <text fg={COLORS.gray} content={`#${mr().number}`} />
                <Show when={sum()!.enabled}><text fg={COLORS.gray}>· autofix</text></Show>
              </box>
            </box>
          </box>
        );
      }}
    </Show>
  );
}

export default {
  id: "opencode-autofix-tui",
  setup(ctx: any) {
    log("setup");
    log("slot api " + typeof ctx.ui?.slot + " rpc " + typeof ctx.client?.rpc);
    const unslot = ctx.ui?.slot?.({ append: "sidebar.content", render: (input: { sessionID: string }) => <ErrorBoundary fallback={(e: unknown) => { log("render error " + String((e as any)?.stack ?? e)); return <text>autofix: render error</text>; }}><MrSection ctx={ctx} sessionID={input.sessionID} /></ErrorBoundary> });
    const off = ctx.data?.listen?.((event: any) => {
      try {
        const d = event?.details ?? event;
        log("event " + String(d?.type));
        const n = findNotice(d);
        if (!n) return;
        log("notice " + n.text.slice(0, 60));
        const key = n.id ?? n.text;
        if (seen.has(key)) return;
        seen.add(key);
        if (seen.size > 500) seen.clear();
        // Agent-bound batches are long: show only the first line as a toast.
        const first = n.text.split("\n").find((l) => l.trim()) ?? n.text;
        ctx.ui.toast.show({ title: "autofix", message: first.slice(0, 200), variant: level(n.text), duration: 8000 });
      } catch { /* a toast must never break the TUI */ }
    });
    return () => { try { off?.(); } catch { /* ignore */ } try { unslot?.(); } catch { /* ignore */ } };
  },
};
