// The "Merge request" side panel: the same information and actions as the panel of src/gui.tsx, built from the native app's elements.
import type { Summary, MrEntry } from "../core/view";
import { authorLabel, bucketLook, canEnable, ciLook, ciPanel, COLORS, commentsButton, createCollapse, emptyText, entriesOf, hostComment, lineRange, metaParts, mrEnabled, mrIcon, mrRef, type Look, type ReviewThread } from "../ui/model";
import { errorText } from "./client";
import { errorLine, ui, weak, type Kit } from "./kit";

interface State {
  directory: string;
  summary?: Summary;
  err?: string;
  review?: { mr: string; threads: ReviewThread[]; err?: string };
  adding: boolean;
  addErr?: string;
}

export function makePanel(kit: Kit) {
  const { ctx, call, redraw } = kit;
  const server = ctx.GetService("Server");
  const system = ctx.GetService("System");
  const menu = ctx.GetService("Menu");
  const layout = ctx.GetService("Layout");
  const comments = ctx.GetService("Comments");
  const workspace = ctx.GetService("Workspace");
  // The n-th editor of a setup is the same field after a hot reload, so it is created here and not in a render.
  const addInput = ctx.CreateEditor();
  const collapse = createCollapse();
  const sessions = new Map<string, State>();

  const fill = (s: State, summary: Summary) => {
    const changed = JSON.stringify(summary) !== JSON.stringify(s.summary) || s.err !== undefined;
    s.summary = summary; s.err = undefined;
    if (!changed) return;
    redraw();
    // While the list is open it follows the merge request: a thread that gets resolved folds by itself.
    if (s.review) void loadComments(s, s.review.mr);
  };
  const refresh = async (id: string) => {
    const s = sessions.get(id); if (!s) return;
    try { fill(s, await call("summary", { sessionID: id }, s.directory)); } catch (e) { if (s.err !== errorText(e)) { s.err = errorText(e); redraw(); } }
  };
  const loadComments = async (s: State, mr: string) => {
    const id = idOf(s); if (!id) return;
    try { const r = await call("threads", { sessionID: id, ref: mr }, s.directory); s.review = { mr, threads: r.threads ?? [] }; } catch (e) { s.review = { mr, threads: [], err: errorText(e) }; }
    redraw();
  };
  const idOf = (s: State) => { for (const [id, other] of sessions) if (other === s) return id; return undefined; };

  const poll = setInterval(() => { for (const id of [...sessions.keys()].slice(-5)) void refresh(id); }, 15_000);
  const events = server.OnEvent<{ sessionID: string; summary: Summary }>("rpc.opencode-autofix.changed").Connect((e) => { const s = sessions.get(e.data?.sessionID); if (s) fill(s, e.data.summary); });
  ctx.Disposing.Connect(() => { clearInterval(poll); events.Disconnect(); });

  const open = (url: string) => system.OpenExternal(url);
  const toggle = async (id: string, s: State, e: MrEntry) => { if (s.summary) fill(s, await call("setEnabled", { sessionID: id, enabled: !mrEnabled(e, s.summary), ref: mrRef(e.mr) }, s.directory)); };
  const remove = async (id: string, s: State, e: MrEntry) => { try { fill(s, await call("removeMr", { sessionID: id, ref: mrRef(e.mr) }, s.directory)); s.addErr = undefined; } catch (err) { s.addErr = errorText(err); redraw(); } };
  const submit = async (id: string, s: State) => {
    const ref = addInput.Text().trim(); if (!ref) return;
    try { fill(s, await call("addMr", { sessionID: id, ref }, s.directory)); s.adding = false; s.addErr = undefined; addInput.SetText(""); } catch (e) { s.addErr = errorText(e); }
    redraw();
  };

  /** The actions of one merge request: opened from its dots button, or by right click at a point. */
  const actions = async (id: string, s: State, e: MrEntry, at: { anchorKey?: string; x?: number; y?: number }) => {
    const items: MenuEntry[] = [{ id: "open", title: "Open on GitLab", icon: "square-arrow-top-right" }, { id: "copy", title: "Copy Link", icon: "copy" }];
    if (canEnable(e)) items.push({ id: "autofix", title: "Auto-Fix", checked: mrEnabled(e, s.summary) });
    if (e.mr.added) items.push({ id: "remove", title: "Stop watching", icon: "close", danger: true });
    const picked = await menu.OpenAsync({ ...at, items, label: "Merge request actions", minWidth: 190 });
    if (picked === "open") open(e.mr.url);
    else if (picked === "copy") system.CopyText(e.mr.url);
    else if (picked === "autofix") await toggle(id, s, e);
    else if (picked === "remove") await remove(id, s, e);
  };
  const checks = async (e: MrEntry, anchorKey: string) => {
    const view = ciPanel(e.ciDetail);
    const items: MenuEntry[] = [];
    for (const [i, j] of view.failed.entries()) items.push({ id: `job-${i}`, title: j.name, icon: "circle-x" });
    for (const r of view.rows) items.push({ id: `row-${r.kind}`, title: r.label, detail: String(r.count), enabled: false });
    if (!items.length) items.push({ id: "label", title: e.ciLabel, enabled: false });
    if (view.summary) items.push({ kind: "group", title: view.summary });
    if (view.pipelineUrl) items.push({ kind: "separator" }, { id: "pipeline", title: "Open pipeline", icon: "square-arrow-top-right" });
    const picked = await menu.OpenAsync({ anchorKey, items, label: "Checks", align: "end", minWidth: 260 });
    if (picked === "pipeline") open(view.pipelineUrl!);
    else if (picked?.startsWith("job-")) { const url = view.failed[Number(picked.slice(4))]?.url; if (url) open(url); }
  };

  /** A dot (hollow, or blinking while the pipeline moves) or the pass / fail icon. */
  const status = (look: Look) => {
    if (look.icon !== "dot") return ui.icon(look.icon === "pass" ? "circle-check" : "circle-x", { size: 16, color: ui.hex(look.color) });
    return ui.frame({ w: 11, h: 11, radius: 6, ...(look.hollow ? { border: ui.hex(look.color), borderWidth: 2 } : { fill: ui.hex(look.color) }), ...(look.breathing ? { loop: "blink:1.6:0.35" } : {}) }, []);
  };
  const MR_ICONS = { open: "branch", merged: "branch-out", closed: "circle-ban-sign" } as const;

  const card = (id: string, s: State, e: MrEntry) => {
    const mr = e.mr; const ref = mrRef(mr); const button = commentsButton(mr);
    const meta = metaParts(mr).map((part) => {
      if (part.kind === "comments") return ui.button({ key: `comments-${ref}`, text: part.text, icon: "speech-bubble", variant: "ghost-muted", size: "small", disabled: !button.enabled, label: "Show comments", help: button.title, onPress: () => { if (s.review?.mr === ref) { s.review = undefined; redraw(); } else void loadComments(s, ref); } });
      return ui.text(part.text, { size: 12, tabular: true, color: part.kind === "additions" ? ui.hex(COLORS.green) : part.kind === "deletions" ? ui.hex(COLORS.red) : "text-weak", ...(part.kind === "id" && mr.project ? { help: `Project ${mr.project}` } : {}) });
    });
    return ui.frame({ key: `mr-${ref}`, direction: "row", gap: 8, pad: 12, align: "start", onContextMenu: (ev: UiEvent) => void actions(id, s, e, { x: ev.x, y: ev.y }) }, [
      ui.icon(MR_ICONS[mr.state], { size: 16, color: ui.hex(mrIcon(mr.state).color), help: `merge request ${mrIcon(mr.state).label}` }),
      ui.col({ grow: 1, shrink: true, gap: 4 }, [
        ui.box({ key: `title-${ref}`, role: "link", cursor: "pointer", focusable: true, help: mr.title, onPress: () => open(mr.url), onMiddlePress: () => open(mr.url) }, [ui.text(mr.title, { weight: "semibold", color: "text-strong", truncate: true })]),
        ui.row({ gap: 6, align: "center" }, meta),
      ]),
      ui.col({ gap: 2, align: "center" }, [
        ui.iconButton({ key: `dots-${ref}`, icon: "outline-dots", size: "small", label: "Merge request actions", menuTrigger: true, onPress: () => void actions(id, s, e, { anchorKey: `dots-${ref}` }) }),
        ui.box({ key: `ci-${ref}`, role: "button", label: `Checks: ${e.ciLabel}`, help: e.ciLabel, cursor: "pointer", focusable: true, w: 24, h: 22, center: true, radius: 4, hover: "surface-hover", onPress: () => void checks(e, `ci-${ref}`) }, [status(ciLook(e.ci))]),
      ]),
    ]);
  };

  /** Adds a thread to the prompt as the app's own draft comment on its lines (only when asked: the app attaches it to the composer). */
  const toPrompt = (t: ReviewThread) => {
    const text = hostComment(t); const startLine = t.line!; const stopLine = t.endLine ?? startLine;
    if (!comments.List(t.file).some((c) => c.comment === text && c.startLine === startLine)) comments.Add({ file: t.file!, startLine, stopLine, comment: text, side: "new" });
  };
  const thread = (id: string, t: ReviewThread) => {
    const folded = collapse.isCollapsed(t);
    const notes = t.notes.map((n, i) => {
      const who = authorLabel(n);
      const initials = ui.box({ w: 20, h: 20, radius: 10, center: true, fill: "surface-3" }, [ui.text(who.initials, { size: 10, weight: "semibold" })]);
      const head = ui.row({ gap: 6, align: "center", ...(i === 0 ? { key: `thread-${t.id}`, role: "button" as const, label: folded ? "Unfold comment" : "Fold comment", cursor: "pointer" as const, focusable: true, onPress: () => { collapse.set(t.id, !folded); redraw(); } } : {}) }, [
        i === 0 ? ui.icon(folded ? "chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }) : null,
        n.avatarUrl ? ui.image({ src: n.avatarUrl, w: 20, h: 20, radius: 10, fit: "cover" }, initials) : initials,
        ui.text(who.name, { weight: "semibold", truncate: true, shrink: true }),
        who.user ? weak(who.user, { noWrap: true }) : null,
        ui.spacer({ grow: 1 }),
        ui.iconButton({ key: `open-${t.id}-${n.id}`, icon: "square-arrow-top-right", size: "small", label: "Open comment on GitLab", help: "Open on GitLab", onPress: () => open(n.url) }),
      ]);
      return ui.col({ gap: 4 }, [head, folded ? null : ui.text(n.body, { wrap: true, selectable: true })]);
    });
    const lines = lineRange(t.line, t.endLine);
    const where = t.file && lines ? ui.row({ gap: 6, align: "center", wrap: true }, [
      ui.button({ key: `file-${t.id}`, text: `${t.file} · ${lines}`, variant: "ghost-muted", size: "small", help: "Open the file at these lines", onPress: () => workspace.OpenFile(id, t.file!, { startLine: t.line, endLine: t.endLine ?? t.line }) }),
      ui.button({ key: `prompt-${t.id}`, text: "Add to prompt", variant: "outline", size: "small", onPress: () => { toPrompt(t); redraw(); } }),
    ]) : null;
    return ui.frame({ key: `card-${t.id}`, direction: "col", gap: 6, pad: 8, radius: 8, border: "border-weak", fill: "surface-1" }, [
      ...(folded ? notes.slice(0, 1) : notes),
      t.resolved ? ui.row({}, [ui.badge({ text: "Resolved" })]) : null,
      folded ? null : where,
    ]);
  };

  return (view: View, props: PanelProps): UiNode => {
    const id = props.sessionId;
    let s = sessions.get(id);
    if (!s) { s = { directory: props.directory, adding: false }; task.defer(() => void refresh(id)); }
    // The one drawn last goes to the end: the poll reads the most recently shown sessions.
    sessions.delete(id); sessions.set(id, s);
    const state = s;
    const list = entriesOf(state.summary);
    const rows: (UiNode | null)[] = [];
    list.forEach((e, i) => { if (i) rows.push(ui.divider()); rows.push(card(id, state, e)); });
    if (!list.length) rows.push(ui.col({ pad: 12 }, [weak(state.err ? `Autofix is not available: ${state.err}` : emptyText(state.summary), { size: 13, wrap: true })]));
    rows.push(ui.divider(), ui.col({ px: 12, py: 8, gap: 6 }, [
      ui.row({ gap: 8, align: "center" }, [
        state.adding
          ? ui.field({ key: "add-input", editor: addInput, grow: 1, size: "small", label: "Merge request to add", placeholder: "group/project!123, number or address", onSubmit: () => void submit(id, state) })
          : ui.button({ key: "add", text: "Add merge request", icon: "plus-small", variant: "ghost-muted", size: "small", onPress: () => { state.adding = true; state.addErr = undefined; redraw(); task.defer(() => addInput.Focus()); } }),
        state.adding ? ui.iconButton({ key: "add-cancel", icon: "close-small", size: "small", label: "Cancel", onPress: () => { state.adding = false; state.addErr = undefined; redraw(); } }) : ui.spacer({ grow: 1 }),
        ui.iconButton({ key: "settings", icon: "settings-gear", size: "small", label: "Auto-Fix settings", help: "Auto-Fix settings", onPress: () => layout.OpenSettings("autofix") }),
      ]),
      errorLine(state.addErr),
    ]));
    if (state.review) {
      const review = state.review;
      rows.push(ui.divider(), ui.col({ px: 12, py: 8, gap: 8 }, [
        ui.row({ align: "center" }, [weak("Comments"), ui.spacer({ grow: 1 }), ui.iconButton({ key: "review-close", icon: "close-small", size: "small", label: "Close comments", onPress: () => { state.review = undefined; redraw(); } })]),
        errorLine(review.err),
        !review.err && !review.threads.length ? weak("No comments.") : null,
        ...review.threads.map((t) => thread(id, t)),
      ]));
    }
    return ui.col({ grow: 1, scrollY: true }, rows);
  };
}
