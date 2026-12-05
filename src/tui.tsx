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
import { authorLabel, ciLook, ciPanel, COLORS, emptyText, entriesOf, lineRange, metaParts, mrEnabled, mrIcon, mrName, mrRef, diffRows, unresolved, wrapText } from "./ui/model";
import type { ReviewThread } from "./ui/model";
import type { MrEntry, Summary } from "./core/view";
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

const UNDERLINE = 8; // opentui text attribute bit (TextAttributes.UNDERLINE); a literal so this file imports nothing from opentui

// Sidebar section: one row per merge request: [branch icon] [title / +add -del #iid] [dots / CI circle].
// Click the title to open the MR, the dots for the menu, the CI circle for the checks panel.
export function MrSection(props: { ctx: any; sessionID: string }) {
  const { ctx } = props;
  log("mr section render " + props.sessionID + " loc " + JSON.stringify(ctx.location));
  const [sum, setSum] = createSignal<Summary | undefined>();
  const [phase, setPhase] = createSignal(false);
  const loc = () => ({ location: ctx.location?.directory ? { directory: ctx.location.directory } : undefined });
  const rpc = () => { const c = ctx.client.rpc(AutofixRpc); return { summary: (i: any) => c.summary(i, loc()), setEnabled: (i: any) => c.setEnabled(i, loc()), settings: () => c.settings({}, loc()), setSettings: (i: any) => c.setSettings(i, loc()), addMr: (i: any) => c.addMr(i, loc()), removeMr: (i: any) => c.removeMr(i, loc()) }; };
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
    // The default is a setting of the plugin, not of this MR: offered here because the TUI has no settings page. An old plugin version has no such call, so the item is left out.
    let dflt: boolean | undefined;
    try { dflt = (await rpc().settings())?.defaultEnabled; } catch { /* older plugin: no setting */ }
    const pick = await ctx.ui.dialog.select({
      title: `MR ${mrName(e.mr)}`,
      options: [
        { title: "Open on GitLab", value: "open" },
        { title: "Copy Link", value: "copy" },
        { title: `[${on ? "x" : " "}] Auto-Fix`, description: on ? "on for this MR" : "off for this MR", value: "toggle" },
        ...(typeof dflt === "boolean" ? [{ title: `[${dflt ? "x" : " "}] Auto-Fix on by default`, description: "for every branch you have not chosen for yet", value: "default" }] : []),
        ...(e.mr.added ? [{ title: "Stop watching this MR", description: "remove it from this list", value: "remove" }] : []),
        { title: "Add a merge request...", description: "from this or another project", value: "add" },
      ],
    });
    if (pick === "open") openUrl(e.mr.url);
    else if (pick === "copy") { const ok = ctx.renderer?.copyToClipboardOSC52?.(e.mr.url); ctx.ui.toast.show({ title: "autofix", message: ok === false ? "Copy not supported by this terminal" : "Link copied", variant: ok === false ? "warning" : "success", duration: 2500 }); }
    else if (pick === "toggle") setSum(await rpc().setEnabled({ sessionID: props.sessionID, enabled: !on, ref: mrRef(e.mr) }));
    else if (pick === "default") { await rpc().setSettings({ defaultEnabled: !dflt }); ctx.ui.toast.show({ title: "autofix", message: !dflt ? "Auto-Fix now starts on by itself for branches you have not chosen for" : "Auto-Fix no longer starts by itself", variant: "info", duration: 4000 }); }
    else if (pick === "remove") await run(() => rpc().removeMr({ sessionID: props.sessionID, ref: mrRef(e.mr) }));
    else if (pick === "add") await add();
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

/** The host's diff element of a file, found in the renderer's tree (an opentui diff: it holds the patch and can highlight rows), or undefined when it is not on screen or has another shape. */
function findDiff(root: any, file: string): any {
  const walk = (n: any, depth: number): any => {
    if (!n || depth > 40) return undefined;
    if (typeof n.highlightLines === "function" && typeof n.diff === "string" && (n.diff.includes(`+++ b/${file}\n`) || n.diff.includes(` b/${file}\n`))) return n;
    for (const c of n.getChildren?.() ?? []) { const r = walk(c, depth + 1); if (r) return r; }
    return undefined;
  };
  try { return walk(root, 0); } catch { return undefined; }
}

/** The elements of a diff that keep the colors of its rows (one in a unified view, one per side in a split view). */
function lineViews(diff: any): any[] {
  const out: any[] = [];
  const walk = (n: any, depth: number) => { if (!n || depth > 6) return; if (typeof n.getLineColors === "function" && typeof n.highlightLines === "function" && typeof n.setLineColor === "function") out.push(n); for (const c of n.getChildren?.() ?? []) walk(c, depth + 1); };
  walk(diff, 0);
  return out;
}
const OPEN_ICON = "\u2197"; // ↗

/**
 * Comments in the TUI's diff window: a section appended to its `session.panel` (named "diff") that lists the unresolved review threads of the session's merge requests
 * (the plugin API has no hook into the diff itself, so they are not drawn on the lines). Each shows who wrote it, the file and lines, the start of the text and a ↗ that opens it on GitLab.
 */
export function DiffComments(props: { ctx: any; sessionID: string; width?: number }) {
  const { ctx } = props;
  const [groups, setGroups] = createSignal<{ name: string; threads: ReviewThread[] }[]>([]);
  const [open, setOpen] = createSignal(true);
  const loc = () => ({ location: ctx.location?.directory ? { directory: ctx.location.directory } : undefined });
  const load = async () => {
    try {
      const c = ctx.client.rpc(AutofixRpc);
      const s: Summary = await c.summary({ sessionID: props.sessionID }, loc());
      const next: { name: string; threads: ReviewThread[] }[] = [];
      for (const e of entriesOf(s)) {
        if (!(e.mr.comments && e.mr.comments > 0)) continue; // the count is of unresolved threads: nothing to fetch when it is zero
        const r: any = await c.threads({ sessionID: props.sessionID, ref: mrRef(e.mr) }, loc());
        const threads = unresolved(r?.threads ?? []); if (threads.length) next.push({ name: mrName(e.mr), threads });
      }
      setGroups(next);
    } catch (e) { log("diff comments failed " + String((e as any)?.message ?? e)); }
  };
  void load();
  const poll = setInterval(() => void load(), 20_000);
  const off = ctx.data?.listen?.((event: any) => { const d = event?.details ?? event; if (d?.type === RPC_EVENT && d.data?.sessionID === props.sessionID) void load(); });
  onCleanup(() => { clearInterval(poll); try { off?.(); } catch { /* ignore */ } });
  const total = () => groups().reduce((n, g) => n + g.threads.length, 0);
  const text = () => hex(ctx.theme?.text, "#cccccc");
  const wide = () => Math.max(20, (props.width ?? 80) - 4);
  const SHOWN = 3; const BODY_LINES = 2;
  // While the pointer is over a comment, the lines it is about are highlighted in the diff (when the diff of its file is on screen). The colors the diff had on those rows are
  // read first and put back afterwards (clearing a highlight alone would take the diff's own added/removed colors with it).
  type Saved = { view: any; rows: [number, number]; colors: Map<number, { gutter?: any; content?: any }> };
  let lit: Saved[] = [];
  const unlight = () => {
    for (const x of lit) {
      try { for (const [row, c] of x.colors) { if (c.gutter === undefined && c.content === undefined) x.view.clearLineColor(row); else x.view.setLineColor(row, c); } } catch { /* the diff is gone */ }
    }
    lit = [];
  };
  const light = (t: ReviewThread) => {
    unlight();
    if (!t.file || t.line === undefined) return;
    try {
      const diff = findDiff(ctx.renderer?.root, t.file); if (!diff) return;
      const rows = diffRows(diff.diff, diff.view === "split" ? "split" : "unified", t.line, t.endLine ?? t.line); if (!rows) return;
      const color = ctx.themeMode === "light" ? "#bcd4ff" : "#3a4f86";
      for (const view of lineViews(diff)) {
        const have = view.getLineColors(); const colors = new Map<number, { gutter?: any; content?: any }>();
        for (let r = rows[0]; r <= rows[1]; r++) colors.set(r, { gutter: have.gutter.get(r), content: have.content.get(r) });
        view.highlightLines(rows[0], rows[1], color); lit.push({ view, rows, colors });
      }
    } catch (e) { log("highlight failed " + String((e as any)?.message ?? e)); }
  };
  onCleanup(unlight);
  // At most SHOWN threads are drawn in all, so the section cannot take the diff's room.
  const shown = () => { let left = SHOWN; return groups().map((g) => { const t = g.threads.slice(0, Math.max(0, left)); left -= t.length; return { name: g.name, threads: t }; }).filter((g) => g.threads.length); };
  return (
    <Show when={total() > 0}>
      {/* flexShrink 0 everywhere: the panel is squeezed by its diff, and a shrinking row would lose its text */}
      <box flexDirection="column" flexShrink={0} paddingLeft={1} paddingRight={1}>
        <text flexShrink={0} fg={COLORS.gray} wrapMode="none" content={"\u2500".repeat(wide() + 2)} />
        <text flexShrink={0} fg={text()} onMouseUp={() => setOpen(!open())} wrapMode="none" content={`${open() ? "\u25BE" : "\u25B8"} \u{1F4AC} ${total()} unresolved comment${total() === 1 ? "" : "s"}`} />
        <Show when={open()}>
          <For each={shown()}>{(g, gi) => (
            <box flexDirection="column" flexShrink={0}>
              <Show when={groups().length > 1}><text flexShrink={0} fg={COLORS.gray} wrapMode="none" content={g.name} /></Show>
              <For each={g.threads}>{(t, ti) => {
                const n = t.notes[0]; const who = n ? authorLabel(n) : undefined;
                return (
                  // biome-ignore lint/a11y/useKeyWithMouseEvents: a terminal element, there is no focus model to pair the pointer with
                  <box flexDirection="column" flexShrink={0} marginTop={gi() === 0 && ti() === 0 ? 0 : 1} onMouseOver={() => light(t)} onMouseOut={unlight}>
                    <box flexDirection="row" flexShrink={0} gap={1}>
                      <text flexShrink={0} fg={text()} attributes={1} wrapMode="none" content={who?.name ?? ""} />
                      <Show when={who?.user}><text flexShrink={0} fg={COLORS.gray} wrapMode="none" content={who!.user!} /></Show>
                      <text flexShrink={0} fg={COLORS.gray} wrapMode="none" content={[t.file, lineRange(t.line, t.endLine)].filter(Boolean).join(" \u00B7 ")} />
                      <Show when={n?.url}><text flexShrink={0} fg={COLORS.blue} onMouseUp={() => openUrl(n!.url)} content={OPEN_ICON} /></Show>
                      <Show when={t.notes.length > 1}><text flexShrink={0} fg={COLORS.gray} wrapMode="none" content={`+${t.notes.length - 1} repl${t.notes.length === 2 ? "y" : "ies"}`} /></Show>
                    </box>
                    <For each={wrapText(n?.body ?? "", wide(), BODY_LINES)}>{(l) => <text flexShrink={0} fg={text()} wrapMode="none" content={l || " "} />}</For>
                  </box>
                );
              }}</For>
            </box>
          )}</For>
          <Show when={total() > SHOWN}><text flexShrink={0} fg={COLORS.gray} wrapMode="none" content={`+${total() - SHOWN} more, see the merge request panel or GitLab`} /></Show>
        </Show>
      </box>
    </Show>
  );
}

export default {
  id: "opencode-autofix-tui",
  setup(ctx: any) {
    log("setup");
    log("slot api " + typeof ctx.ui?.slot + " rpc " + typeof ctx.client?.rpc);
    const unslot = ctx.ui?.slot?.({ append: "sidebar.content", render: (input: { sessionID: string }) => <ErrorBoundary fallback={(e: unknown) => { log("render error " + String((e as any)?.stack ?? e)); return <text>autofix: render error</text>; }}><MrSection ctx={ctx} sessionID={input.sessionID} /></ErrorBoundary> });
    // The diff window is a panel named "diff": the comments go at its bottom. Hosts without the panel slot just do not get them.
    const unpanel = ctx.ui?.slot?.({ append: "session.panel", render: (input: any) => <Show when={input.name === "diff"}><ErrorBoundary fallback={(e: unknown) => { log("diff comments render error " + String((e as any)?.stack ?? e)); return <text> </text>; }}><DiffComments ctx={ctx} sessionID={input.sessionID} width={input.width} /></ErrorBoundary></Show> });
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
    return () => { try { off?.(); } catch { /* ignore */ } try { unslot?.(); } catch { /* ignore */ } try { unpanel?.(); } catch { /* ignore */ } };
  },
};
