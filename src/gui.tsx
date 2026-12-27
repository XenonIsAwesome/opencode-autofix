/** @jsxImportSource solid-js */
// Desktop UI plugin (opencode 2.4+; ./gui-experimental). A pinned side-panel tab "Merge request" with the MR card.
// Layout: [branch icon] [⋮ / CI circle] [title / +add −del #iid]. All data comes from the server plugin over RPC.
import { Panel, Plugin, Style } from "@opencode/plugin/gui";
// A namespace import, not `{ SettingsPage }`: a host that does not export it must leave the plugin (and its panel) loading, with only the settings row missing.
import * as host from "@opencode/plugin/gui";
// Also a namespace import: the review plugin's `Changes` contract opens the changes window; a host without it keeps the panel list.
import * as reviewHost from "@opencode/plugin/gui/review";
import { createEffect, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import { AutofixRpc } from "./rpc";
import { bucketLook, canEnable, ciLook, ciPanel, COLORS, emptyText, entriesOf, authorLabel, commentsButton, createCollapse, EVENT_LABELS, hostComment, isFilterView, lineRange, metaParts, mrEnabled, mrIcon, mrRef, mutedLine, mutedRuleTitle, mutedGroups, onLines, recentAuthors, RESEND_LABELS, ruleSwitch, ruleText, sourceText, type FilterView } from "./ui/model";
import type { ReviewThread } from "./ui/model";
import type { Summary } from "./core/view";

export const CSS = `
.af-panel{position:relative;min-height:100%;box-sizing:border-box}
.af-card+.af-card{border-top:1px solid rgba(127,127,127,.25)}
.af-card{display:grid;grid-template-columns:auto 1fr auto;column-gap:8px;padding:12px;font-size:13px;line-height:1.3;color:var(--text-strong,inherit);position:relative}
.af-col{display:flex;flex-direction:column;align-items:center;gap:6px}
.af-col.mid{align-items:center}
.af-title{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:inherit;text-decoration:none;cursor:pointer}
.af-title:hover{text-decoration:underline}
.af-meta{display:flex;gap:6px;margin-top:3px;font-variant-numeric:tabular-nums;color:var(--text-weak,#8b949e)}
.af-dots{all:unset;cursor:pointer;display:grid;place-items:center;width:22px;height:18px;border-radius:4px;color:var(--text-weak,#8b949e)}
.af-dots:hover{background:rgba(127,127,127,.18)}
.af-cibtn{all:unset;cursor:pointer;display:grid;place-items:center;width:22px;height:18px;border-radius:4px}
.af-cibtn:hover{background:rgba(127,127,127,.18)}
.af-pop{position:absolute;z-index:60;width:260px;padding:6px;border-radius:12px;background:var(--surface-raised-stronger-non-alpha,#1e1e1e);border:1px solid rgba(127,127,127,.35);box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:13px}
.af-pop-head{display:flex;align-items:center;justify-content:space-between;padding:6px 8px 8px;color:var(--text-weak,#8b949e)}
.af-iconbtn{all:unset;cursor:pointer;display:grid;place-items:center;width:22px;height:22px;border-radius:5px}
.af-iconbtn:hover{background:rgba(127,127,127,.22);color:var(--text-strong,inherit)}
.af-pop-row{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;padding:7px 8px;border-radius:6px}
.af-pop-row.link{cursor:pointer}
.af-pop-row.link:hover{background:rgba(127,127,127,.18)}
.af-pop-row.weak{color:var(--text-weak,#8b949e)}
.af-pop-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.af-pop-count{color:var(--text-weak,#8b949e);font-variant-numeric:tabular-nums}
.af-pop-foot{padding:8px 8px 4px;color:var(--text-weak,#8b949e);font-size:12px}
.af-filters{display:flex;flex-direction:column;gap:2px;font-size:13px}
.af-sub{color:var(--text-weak,#8b949e);font-size:12px;padding:4px 0}
.af-filters .af-back{align-self:flex-start;margin:8px 0}
.af-head{font-weight:600;padding:12px 0 4px}
.af-err{color:${COLORS.red};font-size:12px;padding:2px 0}
.af-mute{display:flex;gap:6px}
.af-input{font:inherit;color:inherit;background:transparent;border:1px solid rgba(127,127,127,.5);border-radius:6px;padding:4px 8px;min-width:180px}
.af-btn{all:unset;cursor:pointer;border:1px solid rgba(127,127,127,.5);border-radius:6px;padding:3px 10px;font-size:12px}
.af-btn:hover{background:rgba(127,127,127,.18)}
.af-rule{display:flex;align-items:center;gap:8px;padding:5px 0;border-top:1px solid rgba(127,127,127,.18)}
.af-rule-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.af-caught{padding:0 0 5px 16px;font-size:12px;color:var(--text-weak,#8b949e)}
.af-rule-src{color:var(--text-weak,#8b949e);font-size:12px;white-space:nowrap}
.af-tag{border:1px solid rgba(127,127,127,.5);border-radius:999px;padding:0 7px;font-size:11px;color:var(--text-weak,#8b949e)}
.af-muted{max-height:220px;overflow:auto}
.af-ci{width:10px;height:10px;border-radius:50%;box-sizing:border-box}
.af-ci.hollow{border:2px solid ${COLORS.gray}}
.af-glyph{display:grid;place-items:center;width:14px;height:14px}
.af-ci.breathe{animation:af-breathe 1.6s ease-in-out infinite}
@keyframes af-breathe{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.8)}}
.af-menu{position:absolute;z-index:50;min-width:190px;padding:4px;border-radius:8px;background:var(--surface-raised-stronger-non-alpha,#fff);border:1px solid rgba(127,127,127,.35);box-shadow:0 6px 20px rgba(0,0,0,.25)}
.af-item{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:6px 10px;border-radius:5px;cursor:pointer;font-size:13px}
.af-item:hover{background:rgba(127,127,127,.18)}
.af-box{width:14px;height:14px;border:1.5px solid rgba(127,127,127,.8);border-radius:3px;display:grid;place-items:center;font-size:11px;line-height:1}
.af-box.on{background:${COLORS.green};border-color:${COLORS.green};color:#fff}
.af-add{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid rgba(127,127,127,.25);font-size:13px}
.af-add .af-input{flex:1;width:auto;min-width:0}
.af-add .af-err{width:100%}
.af-gear{margin-left:auto;color:var(--text-weak,#8b949e)}
.af-addbtn{all:unset;cursor:pointer;color:var(--text-weak,#8b949e)}
.af-addbtn:hover{color:var(--text-strong,inherit);text-decoration:underline}
.af-input{box-sizing:border-box;width:100%;padding:5px 8px;border-radius:6px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit;font:inherit}
.af-err{margin-top:4px;color:#f85149;font-size:12px}
.af-meta .af-cm{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:3px;border-radius:4px;padding:0 3px}
.af-meta .af-cm:hover{background:rgba(127,127,127,.18);color:var(--text-strong,inherit)}
.af-meta .af-cm:disabled{cursor:not-allowed;opacity:.5}
.af-meta .af-cm:disabled:hover{background:none;color:inherit}
.af-review{padding:8px 12px;border-top:1px solid rgba(127,127,127,.25)}
.af-rhead{display:flex;align-items:center;justify-content:space-between;color:var(--text-weak,#8b949e);padding:2px 0 6px}
.af-rc{box-sizing:border-box;width:100%;contain:inline-size;border:1px solid rgba(127,127,127,.35);border-radius:10px;background:var(--af-bg,var(--surface-raised-stronger-non-alpha,#fff));color:var(--af-fg,var(--text-strong,inherit));font-family:var(--font-family-sans,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif);font-size:13px;line-height:1.4;overflow:hidden;text-align:left;white-space:normal;margin-bottom:8px}
.af-rc-note+.af-rc-note{border-top:1px solid rgba(127,127,127,.25)}
.af-rc-head{display:flex;align-items:center;gap:8px;padding:7px 10px;background:rgba(127,127,127,.08);border-bottom:1px solid rgba(127,127,127,.2)}
.af-rc-av{width:20px;height:20px;border-radius:50%;object-fit:cover;flex:none}
.af-rc-ini{display:grid;place-items:center;font-size:10px;font-weight:600;background:rgba(127,127,127,.3)}
.af-rc-name{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.af-rc-user,.af-rc-lines{color:var(--af-weak,var(--text-weak,#8b949e));white-space:nowrap}
.af-rc-sp{flex:1}
.af-rc-open{all:unset;cursor:pointer;display:grid;place-items:center;width:22px;height:22px;border-radius:5px;color:var(--af-weak,var(--text-weak,#8b949e));flex:none}
.af-rc-open:hover{background:rgba(127,127,127,.22);color:var(--af-fg,var(--text-strong,inherit))}
.af-rc-body{padding:8px 10px;white-space:pre-wrap;word-break:break-word}
.af-rc-head.tog{cursor:pointer;user-select:none}
.af-rc-chev{width:12px;flex:none;text-align:center;color:var(--af-weak,var(--text-weak,#8b949e));font-size:11px}
.af-rc-badge{flex:none;font-size:11px;padding:0 6px;border-radius:9px;color:#3fb950;border:1px solid rgba(63,185,80,.5)}
.af-rc-collapsed .af-rc-head{border-bottom:none}
.af-rc-collapsed .af-rc-body,.af-rc-collapsed .af-rc-note+.af-rc-note{display:none}
.af-rc-ico{display:none;place-items:center;width:20px;height:20px;border-radius:50%;background:rgba(127,127,127,.25);color:var(--af-weak,var(--text-weak,#8b949e));flex:none}
.af-rc-collapsed .af-rc-ico{display:grid}
.af-rc-collapsed .af-rc-ini{display:none}
/* A folded thread in the review window takes no room in the code: only its marker (the author's picture, or a comment icon) stays, in the gutter at the left edge of the commented line. */
.af-rc-mark{display:none}
[data-af-custom] .af-rc-collapsed{height:0;margin:0;border:none;background:transparent;overflow:visible;position:relative}
[data-af-custom] .af-rc-collapsed .af-rc-note{display:none}
[data-af-custom] .af-rc-collapsed .af-rc-mark{all:unset;display:grid;place-items:center;position:absolute;left:var(--af-mark-left,3px);top:var(--af-mark-top,-20px);width:16px;height:16px;border-radius:50%;cursor:pointer;overflow:hidden;box-sizing:border-box;background:var(--af-bg,#fff);color:var(--af-weak,#6e7781);box-shadow:0 0 0 1.5px var(--af-bg,#fff),0 0 0 2.5px rgba(127,127,127,.45);z-index:6}
[data-af-custom] .af-rc-collapsed .af-rc-mark:hover{box-shadow:0 0 0 1.5px var(--af-bg,#fff),0 0 0 2.5px #4493f8}
.af-rc-mark img{width:100%;height:100%;object-fit:cover;display:block}
[data-annotation-slot]:has(.af-rc-collapsed){padding:0!important}
[data-af-custom]>[data-component="line-comment-v2"]{display:none!important}
.af-empty{padding:12px;color:var(--text-weak,#8b949e);font-size:13px}
`;

/**
 * The comment cards in the host's review window sit in the additions half of a split diff, shrunk to their text. The card and its wrappers are light-DOM
 * children of the diff's `diffs-container`, so REVIEW_CSS (page styles) makes them fill their box; the box itself belongs to the diff's shadow root, where SHADOW_CSS
 * stretches it over both halves: the additions half is as wide as the deletions half, so twice its width plus the two number columns, starting that far to the left, above the gutter.
 */
export const REVIEW_CSS = `
div:has(> [data-component="line-comment-v2"]),div:has(> div > [data-component="line-comment-v2"]){width:100%!important;max-width:none!important;box-sizing:border-box!important}
[data-component="line-comment-v2"],[data-slot="line-comment-v2-shell"],[data-slot="line-comment-v2-column"],[data-slot="line-comment-v2-text"]{width:100%!important;max-width:none!important;box-sizing:border-box!important}
`;
export const SHADOW_CSS = `
code[data-additions] [data-line-annotation]{grid-column:1 / -1!important;margin-left:calc(-100% - 2 * var(--diffs-column-number-width, 47px))!important;width:calc(200% + 2 * var(--diffs-column-number-width, 47px))!important;max-width:none!important;box-sizing:border-box!important;position:relative!important;z-index:30!important}
[data-line-annotation]{overflow:visible!important;z-index:30!important}
[data-annotation-content]{isolation:auto!important;overflow:visible!important}
`;
const COMMENT_SVG = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2C4.5 2 1.8 4.2 1.8 7c0 1.3.6 2.4 1.5 3.3L2.6 13.6 6 12.1c.6.2 1.3.3 2 .3 3.5 0 6.2-2.2 6.2-5S11.5 2 8 2Z" /></svg>';
const EXT_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" /></svg>';
/** Host comment id -> the GitLab thread it was made from. The review window draws its own card for these (see decorateComments). */
const threadOf = new Map<string, ReviewThread>();
/** Which threads are folded (shared by the review window and the panel list). */
const collapse = createCollapse();
/** Draws the cards of the review window again (set by installReviewStyle). */
let redecorate: (() => void) | undefined;
const el = (doc: Document, tag: string, cls: string, text?: string) => { const e = doc.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
/** The card of a thread, drawn by the plugin instead of the host's comment box: per note a head (picture, name, open-on-GitLab button) and the text under it. */
export function buildThreadCard(doc: Document, t: ReviewThread, open: (url: string) => void): HTMLElement {
  const card = el(doc, "div", "af-rc"); card.setAttribute("data-testid", "autofix-review-card"); card.setAttribute("data-resolved", String(t.resolved));
  let chev: HTMLElement | undefined;
  const paint = (collapsed: boolean) => { card.classList.toggle("af-rc-collapsed", collapsed); if (chev) chev.textContent = collapsed ? "\u25B8" : "\u25BE"; };
  t.notes.forEach((n, i) => {
    const who = authorLabel(n);
    const note = el(doc, "div", "af-rc-note"); const head = el(doc, "div", "af-rc-head");
    if (i === 0) { // the head of the first note folds and unfolds the whole thread
      head.classList.add("tog"); chev = el(doc, "span", "af-rc-chev", ""); head.append(chev); head.setAttribute("data-testid", "autofix-thread-toggle");
      head.addEventListener("click", () => { const next = !card.classList.contains("af-rc-collapsed"); collapse.set(t.id, next); paint(next); });
    }
    const initials = el(doc, "span", "af-rc-av af-rc-ini", who.initials);
    const icon = el(doc, "span", "af-rc-ico"); icon.innerHTML = COMMENT_SVG; // shown instead of the initials while the thread is folded
    if (n.avatarUrl) {
      const img = doc.createElement("img"); img.className = "af-rc-av"; img.src = n.avatarUrl; img.alt = ""; img.referrerPolicy = "no-referrer";
      img.onerror = () => img.replaceWith(initials, icon); head.append(img);
    } else head.append(initials, icon);
    head.append(el(doc, "span", "af-rc-name", who.name));
    if (who.user) head.append(el(doc, "span", "af-rc-user", who.user));
    const lines = i === 0 ? lineRange(t.line, t.endLine) : "";
    if (lines) head.append(el(doc, "span", "af-rc-lines", lines));
    if (i === 0 && t.resolved) head.append(el(doc, "span", "af-rc-badge", "Resolved"));
    head.append(el(doc, "span", "af-rc-sp"));
    const btn = el(doc, "button", "af-rc-open") as HTMLButtonElement; btn.type = "button"; btn.title = "Open on GitLab"; btn.setAttribute("aria-label", "Open comment on GitLab"); btn.setAttribute("data-testid", "autofix-comment-open"); btn.innerHTML = EXT_SVG;
    btn.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); open(n.url); });
    head.append(btn); note.append(head, el(doc, "div", "af-rc-body", n.body)); card.append(note);
  });
  // The marker of a folded thread (see the CSS): the first author's picture, else a comment icon; it unfolds the thread.
  const first = t.notes[0]; const lines = lineRange(t.line, t.endLine);
  const mark = el(doc, "button", "af-rc-mark") as HTMLButtonElement; mark.type = "button"; mark.setAttribute("data-testid", "autofix-thread-marker");
  mark.title = `${first ? authorLabel(first).name : "Comment"}${lines ? ` \u00B7 ${lines}` : ""}${t.resolved ? " (resolved)" : ""}`; mark.setAttribute("aria-label", `Show comment${t.resolved ? " (resolved)" : ""}`);
  const glyph = () => { const s = el(doc, "span", "af-rc-glyph"); s.innerHTML = COMMENT_SVG; return s; };
  if (first?.avatarUrl) { const img = doc.createElement("img"); img.src = first.avatarUrl; img.alt = ""; img.referrerPolicy = "no-referrer"; img.onerror = () => img.replaceWith(glyph()); mark.append(img); } else mark.append(glyph());
  mark.addEventListener("click", (e) => { e.stopPropagation(); e.preventDefault(); collapse.set(t.id, false); paint(false); });
  card.prepend(mark);
  paint(collapse.isCollapsed(t));
  return card;
}
/**
 * Puts the marker of a folded thread at the left edge of the diff, vertically on the last row of the commented line. In a split view the annotation is stretched to the diff's
 * left edge, in a unified one it sits in the code column, so where the edge is relative to the card is measured (and again whenever the diff changes).
 */
function placeMarker(w: HTMLElement, card: HTMLElement) {
  try {
    const host = w.closest("diffs-container") as HTMLElement | null; if (!host) return;
    const left = host.getBoundingClientRect().left - card.getBoundingClientRect().left;
    const cs = getComputedStyle(host); const row = Number.parseFloat(cs.lineHeight) || (Number.parseFloat(cs.fontSize) || 14) * 1.5;
    card.style.setProperty("--af-mark-left", `${Math.round(left + 3)}px`);
    card.style.setProperty("--af-mark-top", `${Math.round(-row / 2 - 8)}px`);
  } catch { /* the defaults of the marker stay */ }
}
/** Puts the plugin's card into every host comment box that was made from a GitLab thread, and hides the host's own box. */
function decorateComments(doc: Document, open: (url: string) => void) {
  for (const w of Array.from(doc.querySelectorAll("[data-comment-id]")) as HTMLElement[]) {
    const t = threadOf.get(w.getAttribute("data-comment-id") ?? ""); if (!t) continue;
    const shown = w.querySelector(":scope > .af-rc") as HTMLElement | null;
    if (shown && shown.getAttribute("data-resolved") === String(t.resolved)) { placeMarker(w, shown); continue; }
    shown?.remove(); // the thread was resolved (or reopened) since the card was drawn
    const card = buildThreadCard(doc, t, open);
    // Colours come from the host's own comment box, so the card fits whatever theme is on.
    try {
      const shell = w.querySelector('[data-slot="line-comment-v2-shell"]') as HTMLElement | null; const text = w.querySelector('[data-slot="line-comment-v2-text"]') as HTMLElement | null;
      const bg = shell && getComputedStyle(shell).backgroundColor; const fg = text && getComputedStyle(text).color;
      if (bg && bg !== "rgba(0, 0, 0, 0)") card.style.setProperty("--af-bg", bg);
      if (fg) { card.style.setProperty("--af-fg", fg); card.style.setProperty("--af-weak", `color-mix(in srgb, ${fg} 55%, transparent)`); }
    } catch { /* the defaults of the card stay */ }
    w.setAttribute("data-af-custom", ""); w.append(card); placeMarker(w, card);
  }
}

/** Adds SHADOW_CSS to the shadow root of every diff now on the page and of those that appear later. Returns what undoes it. */
export function installReviewStyle(open: (url: string) => void, doc: Document = document): () => void {
  const sheets = new WeakMap<ShadowRoot, CSSStyleSheet | HTMLStyleElement>();
  const watched = new Set<MutationObserver>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => { if (timer === undefined) timer = setTimeout(() => { timer = undefined; try { patch(doc); } catch { /* a page we cannot read keeps the host's own width */ } try { decorateComments(doc, open); } catch { /* the host's own box stays */ } }, 100); };
  // An adopted style sheet survives the diff re-rendering its root; the observer on the root puts it back should the host replace the list.
  const apply = (sr: ShadowRoot) => {
    let sheet = sheets.get(sr);
    if (!sheet) {
      try { const sh = new CSSStyleSheet(); sh.replaceSync(SHADOW_CSS); sheet = sh; } catch { const st = doc.createElement("style"); st.textContent = SHADOW_CSS; sheet = st; }
      sheets.set(sr, sheet);
      const mo = new MutationObserver(later); mo.observe(sr, { childList: true }); watched.add(mo);
    }
    if (sheet instanceof CSSStyleSheet) { if (!sr.adoptedStyleSheets.includes(sheet)) sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, sheet]; }
    else if (!sheet.isConnected) sr.append(sheet);
  };
  const patch = (root: ParentNode, depth = 0) => {
    for (const e of Array.from(root.querySelectorAll("*")) as HTMLElement[]) {
      const sr = e.shadowRoot; if (!sr || depth > 4) continue;
      if (e.localName === "diffs-container") apply(sr);
      patch(sr, depth + 1);
    }
  };
  const mo = typeof MutationObserver === "function" && doc.body ? new MutationObserver(later) : undefined;
  mo?.observe(doc.body, { childList: true, subtree: true });
  redecorate = later;
  later();
  return () => { mo?.disconnect(); if (redecorate === later) redecorate = undefined; for (const w of watched) w.disconnect(); if (timer !== undefined) clearTimeout(timer); };
}

const svg = (children: any, color: string) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke={color} stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{children}</svg>
);
/** Git-branch (open), git-merge (merged), branch with a cross (closed): the shape changes with the state, not only the color. */
function Gear() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><circle cx="8" cy="8" r="2.2" /><path d="M6.9 1.5h2.2l.3 1.8 1.2.7 1.7-.6 1.1 1.9-1.4 1.2v1.4l1.4 1.2-1.1 1.9-1.7-.6-1.2.7-.3 1.8H6.9l-.3-1.8-1.2-.7-1.7.6-1.1-1.9 1.4-1.2V7.3L2.6 6.1l1.1-1.9 1.7.6 1.2-.7z" stroke-linejoin="round" /></svg>;
}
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
// An outlined left speech bubble (like the 🗨 glyph): a rounded bubble with the tail at the bottom left.
const CommentIcon = () => <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2C4.5 2 1.8 4.2 1.8 7c0 1.3.6 2.4 1.5 3.3L2.6 13.6 6 12.1c.6.2 1.3.3 2 .3 3.5 0 6.2-2.2 6.2-5S11.5 2 8 2Z" /></svg>;
/** A user's picture; the initials in a circle when there is none or it cannot be loaded (e.g. a GitLab that needs a sign-in for pictures). */
function Avatar(props: { url?: string; initials: string }) {
  const [failed, setFailed] = createSignal(false);
  return <Show when={props.url && !failed()} fallback={<><span class="af-rc-av af-rc-ini">{props.initials}</span><span class="af-rc-ico"><CommentIcon /></span></>}><img class="af-rc-av" src={props.url} alt="" referrerpolicy="no-referrer" on:error={() => setFailed(true)} /></Show>;
}
/** One comment thread in the panel list: picture, name, open button and text per note; the head of the first note folds the thread (resolved ones start folded). */
function ThreadCard(props: { t: ReviewThread; open: (url: string) => void }) {
  const [folded, setFolded] = createSignal(collapse.isCollapsed(props.t));
  return (
    <div class="af-rc" classList={{ "af-rc-collapsed": folded() }} data-testid="autofix-thread" data-resolved={String(props.t.resolved)}>
      <For each={props.t.notes}>{(n, i) => {
        const who = authorLabel(n);
        return (
          <div class="af-rc-note">
            <div class="af-rc-head" classList={{ tog: i() === 0 }} data-testid={i() === 0 ? "autofix-thread-toggle" : undefined} on:click={() => { if (i() !== 0) return; const next = !folded(); collapse.set(props.t.id, next); setFolded(next); }}>
              <Show when={i() === 0}><span class="af-rc-chev">{folded() ? "\u25B8" : "\u25BE"}</span></Show>
              <Avatar url={n.avatarUrl} initials={who.initials} />
              <span class="af-rc-name">{who.name}</span>
              <Show when={who.user}><span class="af-rc-user">{who.user}</span></Show>
              <Show when={i() === 0 && lineRange(props.t.line, props.t.endLine)}><span class="af-rc-lines" title={props.t.file}>{lineRange(props.t.line, props.t.endLine)}</span></Show>
              <Show when={i() === 0 && props.t.resolved}><span class="af-rc-badge">Resolved</span></Show>
              <span class="af-rc-sp" />
              <button type="button" class="af-rc-open" aria-label="Open comment on GitLab" title="Open on GitLab" data-testid="autofix-comment-open" on:click={(e: MouseEvent) => { e.stopPropagation(); props.open(n.url); }}><ExtIcon /></button>
            </div>
            <div class="af-rc-body">{n.body}</div>
          </div>
        );
      }}</For>
    </div>
  );
}
const Dots = () => <svg width="14" height="4" viewBox="0 0 14 4" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2" r="1.5" /><circle cx="7" cy="2" r="1.5" /><circle cx="12" cy="2" r="1.5" /></svg>;

type Pop = { kind: "menu" | "ci"; mr: string; x: number; y: number };
const ExtIcon = () => <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" /></svg>;
const Arrow = () => <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 11l6-6M6 5h5v5" /></svg>;
const FailIcon = (p: { size?: number }) => <svg width={p.size ?? 14} height={p.size ?? 14} viewBox="0 0 16 16" fill="none" stroke={COLORS.red} stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6" /><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" /></svg>;
const PassIcon = (p: { size?: number }) => <svg width={p.size ?? 14} height={p.size ?? 14} viewBox="0 0 16 16" fill="none" stroke={COLORS.green} stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6" /><path d="M5.3 8.2l1.9 1.9 3.5-3.7" /></svg>;
/** One status glyph for the indicator and the checks panel, from one look: a dot (hollow, or breathing while it moves), the pass icon or the fail icon. */
function Status(props: { look: { color: string; hollow: boolean; breathing: boolean; icon: "dot" | "pass" | "fail" }; size?: number; title?: string; ci?: string; testid?: string }) {
  return (
    <Show when={props.look.icon === "dot"} fallback={props.look.icon === "pass" ? <PassIcon size={props.size} /> : <FailIcon size={props.size} />}>
      <span class="af-ci" classList={{ hollow: props.look.hollow, breathe: props.look.breathing }} style={{ background: props.look.hollow ? "transparent" : props.look.color, "border-color": props.look.color }} title={props.title} data-ci={props.ci} data-testid={props.testid} />
    </Show>
  );
}

/** Threads already put into the review window (per merge request, thread and number of notes): a comment the user deleted there does not come back by clicking again. */
const sent = new Set<string>();

export function MrCard(props: { ctx: any; sessionID: string | undefined; directory: string | undefined; screen?: any; session?: () => any; openSettings?: () => void }) {
  const { ctx } = props;
  const [sum, setSum] = createSignal<Summary | undefined>();
  const [pop, setPop] = createSignal<Pop | undefined>();
  const [err, setErr] = createSignal<string | undefined>();
  let panel!: HTMLDivElement;
  const call = <K extends "summary" | "setEnabled" | "addMr" | "removeMr" | "threads">(name: K, input: any): Promise<any> => {
    const rpc = ctx.client.rpc(AutofixRpc);
    return rpc[name](input, props.directory ? { location: { directory: props.directory } } : undefined);
  };
  const refresh = () => { const id = props.sessionID; if (id) void call("summary", { sessionID: id }).then((r) => { setErr(undefined); setSum(r); }).catch((e: any) => setErr(String(e?.message ?? e?.type ?? e))); };
  createEffect(() => { void props.sessionID; setSum(undefined); setPop(undefined); refresh(); });
  const poll = setInterval(refresh, 15_000);
  const stop = ctx.client.rpc(AutofixRpc).events.on("changed", (e: any) => { if (e.data?.sessionID === props.sessionID) setSum(e.data.summary); });
  const close = () => setPop(undefined);
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("click", close); document.addEventListener("keydown", esc);
  onCleanup(() => { clearInterval(poll); try { stop?.(); } catch { /* ignore */ } document.removeEventListener("click", close); document.removeEventListener("keydown", esc); });

  /** Switch autofix for one merge request (the others keep their state). */
  const toggle = async (e: { mr: { enabled?: boolean } & any }) => { const s = sum(); if (!s || !props.sessionID) return; const on = mrEnabled(e as any, s); setSum(await call("setEnabled", { sessionID: props.sessionID, enabled: !on, ref: mrRef(e.mr) })); };
  const open = (url: string) => { ctx.system.openExternal(url); close(); };
  /** A popup placed at a point of the panel (kept inside its width), or under the element that was clicked. */
  const at = (kind: Pop["kind"], mr: string, x: number, y: number, width: number): Pop => {
    const box = panel.getBoundingClientRect();
    return { kind, mr, x: Math.max(4, Math.min(x - box.left, box.width - width - 4)), y: Math.max(4, Math.min(y - box.top, window.innerHeight - box.top - (kind === "menu" ? 120 : 8))) };
  };
  const under = (e: MouseEvent, kind: Pop["kind"], mr: string, width: number) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setPop(at(kind, mr, r.right - width, r.bottom + 4, width)); };
  // Right click anywhere on the panel opens the menu of the card under the cursor, else of the first merge request.
  const context = (e: MouseEvent) => {
    const list = entriesOf(sum()); if (!list.length) return;
    e.preventDefault(); e.stopPropagation();
    const n = (e.target as HTMLElement | null)?.closest?.("[data-mr]")?.getAttribute("data-mr") || mrRef(list[0]!.mr);
    setPop(at("menu", n, e.clientX, e.clientY, 190));
  };
  // Clicking the comment count puts the merge request's line comments into the desktop's changes/review window (the session's line comments, where each shows on its file with "Add to prompt") and opens it; the comments are also listed in the panel, where each has a button to open it on GitLab.
  const toReview = (mr: string, threads: ReviewThread[]) => {
    try {
      const comments = props.screen?.comment; const session = props.session?.();
      if (!comments) return;
      let first: string | undefined;
      for (const t of onLines(threads)) {
        first ??= t.file;
        const key = `${props.sessionID}|${mr}|${t.id}|${t.notes.length}`;
        const text = hostComment(t); const start = t.line!; const end = t.endLine ?? start;
        if (sent.has(key)) { const again = comments.list(t.file).find((c: any) => c.comment === text && c.selection?.start === start); if (again?.id) threadOf.set(String(again.id), t); continue; }
        sent.add(key);
        const made = comments.list(t.file).find((c: any) => c.comment === text && c.selection?.start === start) ?? comments.add({ file: t.file, selection: { start, end, side: "additions" }, comment: text });
        if (made?.id) threadOf.set(String(made.id), t);
      }
      try { ctx.commands?.run?.("review.open"); } catch { /* not a command of this desktop */ }
      const live = ctx.use?.((reviewHost as any).Changes)?.();
      if (live?.status === "active" && session) { if (first) live.value.focus(session, first); else live.value.open(session); }
    } catch { /* the list in the panel is the fallback */ }
  };

  const [review, setReview] = createSignal<{ mr: string; threads: ReviewThread[] } | undefined>();
  const [reviewErr, setReviewErr] = createSignal<string | undefined>();
  /** Read the threads of a merge request into the list and the review window (resolved ones too: they show folded). */
  const loadComments = async (mr: string, toWindow: boolean) => {
    const id = props.sessionID; if (!id) return;
    try {
      const r = await call("threads", { sessionID: id, ref: mr });
      const all: ReviewThread[] = r.threads ?? []; setReviewErr(undefined); setReview({ mr, threads: all });
      if (toWindow) toReview(mr, all);
      else { for (const [cid, old] of threadOf) { const fresh = all.find((x) => x.id === old.id); if (fresh) threadOf.set(cid, fresh); } redecorate?.(); } // cards already in the review window follow the thread
    } catch (e: any) { setReviewErr(String(e?.message ?? e?.type ?? e)); setReview({ mr, threads: [] }); }
  };
  const showComments = async (mr: string) => {
    if (review()?.mr === mr) { setReview(undefined); return; }
    await loadComments(mr, true);
  };
  // While the list is open it follows the merge request: a thread that gets resolved folds by itself.
  createEffect(on(sum, () => { const r = untrack(review); if (r) void loadComments(r.mr, false); }, { defer: true }));
  const current = () => { const p = pop(); return p ? entriesOf(sum()).find((e) => mrRef(e.mr) === p.mr) : undefined; };
  // Merge requests of this project or of another one (group/project!number, a number or an address) are added here; the agent adds its own through its tool.
  const [adding, setAdding] = createSignal(false);
  const [addErr, setAddErr] = createSignal<string | undefined>();
  const submit = async (input: HTMLInputElement) => {
    const ref = input.value.trim(); const id = props.sessionID; if (!ref || !id) return;
    try { setSum(await call("addMr", { sessionID: id, ref })); setAddErr(undefined); setAdding(false); } catch (e: any) { setAddErr(String(e?.message ?? e?.type ?? e)); }
  };
  const remove = async (e: { mr: { added?: boolean } & any }) => { const id = props.sessionID; if (!id) return; close(); try { setSum(await call("removeMr", { sessionID: id, ref: mrRef(e.mr) })); } catch (err: any) { setAddErr(String(err?.message ?? err)); } };

  return (
    <div class="af-panel" ref={panel} on:contextmenu={context} data-testid="autofix-panel">
      <Show when={entriesOf(sum()).length} fallback={<div class="af-empty">{err() ? `Autofix is not available: ${err()}` : emptyText(sum())}</div>}>
        <For each={entriesOf(sum())}>{(entry) => {
          const mr = () => entry.mr;
          const look = () => ciLook(entry.ci);
          return (
            <div class="af-card" data-testid="autofix-mr-card" data-mr={mrRef(mr())}>
              <div class="af-col" title={`merge request ${mrIcon(mr().state).label}`}><MrGlyph state={mr().state} /></div>
              <div style={{ "min-width": "0" }}>
                <a class="af-title" href={mr().url} title={mr().title} data-testid="autofix-title" on:click={(e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); open(mr().url); }} on:auxclick={(e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); if (e.button === 1) open(mr().url); }}>{mr().title}</a>
                <div class="af-meta">
                  <For each={metaParts(mr())}>{(part) => (
                    <Show when={part.kind === "comments"} fallback={<span style={{ color: part.kind === "additions" ? COLORS.green : part.kind === "deletions" ? COLORS.red : undefined }} title={part.kind === "id" && mr().project ? `Project ${mr().project}` : undefined}>{part.text}</span>}>
                      <button type="button" class="af-cm" disabled={!commentsButton(mr()).enabled} aria-label="Show comments" title={commentsButton(mr()).title} data-testid="autofix-comments" on:click={(e: MouseEvent) => { e.stopPropagation(); if (commentsButton(mr()).enabled) void showComments(mrRef(mr())); }}><CommentIcon />{part.text}</button>
                    </Show>
                  )}</For>
                </div>
              </div>
              <div class="af-col mid">
                <button type="button" class="af-dots" aria-label="Merge request actions" data-testid="autofix-menu-button" on:click={(e: MouseEvent) => { e.stopPropagation(); if (pop()?.kind === "menu" && pop()!.mr === mrRef(mr())) close(); else under(e, "menu", mrRef(mr()), 190); }}><Dots /></button>
                <button type="button" class="af-cibtn" aria-label="Checks" data-testid="autofix-ci-button" on:click={(e: MouseEvent) => { e.stopPropagation(); if (pop()?.kind === "ci" && pop()!.mr === mrRef(mr())) close(); else under(e, "ci", mrRef(mr()), 260); }}>
                  <span class="af-glyph" title={entry.ciLabel} data-ci={entry.ci} data-testid="autofix-ci"><Status look={look()} size={16} /></span>
                </button>
              </div>
            </div>
          );
        }}</For>
      </Show>
      <div class="af-add" on:click={(e: MouseEvent) => e.stopPropagation()}>
        <Show when={adding()} fallback={<button type="button" class="af-addbtn" data-testid="autofix-add" on:click={() => { setAddErr(undefined); setAdding(true); }}>+ Add merge request</button>}>
          <input class="af-input" data-testid="autofix-add-input" placeholder="group/project!123, number or address" ref={(el: HTMLInputElement) => setTimeout(() => el.focus())} on:keydown={(e: KeyboardEvent) => { e.stopPropagation(); if (e.key === "Enter") void submit(e.currentTarget as HTMLInputElement); else if (e.key === "Escape") { setAdding(false); setAddErr(undefined); } }} />
        </Show>
        <Show when={props.openSettings}>
          <button type="button" class="af-iconbtn af-gear" aria-label="Auto-Fix settings" title="Auto-Fix settings" data-testid="autofix-settings" on:click={() => { close(); props.openSettings!(); }}><Gear /></button>
        </Show>
        <Show when={addErr()}><div class="af-err" data-testid="autofix-add-error">{addErr()}</div></Show>
      </div>
      <Show when={review()}>
        <div class="af-review" data-testid="autofix-review" on:click={(e: MouseEvent) => e.stopPropagation()}>
          <div class="af-rhead"><span>Comments</span><button type="button" class="af-iconbtn" aria-label="Close comments" on:click={() => setReview(undefined)}>×</button></div>
          <Show when={reviewErr()}><div class="af-err">{reviewErr()}</div></Show>
          <Show when={!reviewErr() && !review()!.threads.length}><div class="af-pop-row weak">No comments.</div></Show>
          <For each={review()!.threads}>{(t) => <ThreadCard t={t} open={open} />}</For>
        </div>
      </Show>
      <Show when={pop()?.kind === "menu" && current()}>
        <div class="af-menu" role="menu" style={{ left: `${pop()!.x}px`, top: `${pop()!.y}px` }} on:click={(e: MouseEvent) => e.stopPropagation()} on:contextmenu={(e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); }}>
          <button type="button" class="af-item" role="menuitem" on:click={() => open(current()!.mr.url)}>Open on GitLab</button>
          <button type="button" class="af-item" role="menuitem" on:click={() => { void ctx.system.copy(current()!.mr.url); close(); }}>Copy Link</button>
          <Show when={canEnable(current()!)}>
            <button type="button" class="af-item" role="menuitemcheckbox" aria-checked={mrEnabled(current()!, sum())} on:click={() => void toggle(current()!)}>
              <span class="af-box" classList={{ on: mrEnabled(current()!, sum()) }}>{mrEnabled(current()!, sum()) ? "✓" : ""}</span>Auto-Fix
            </button>
          </Show>
          <Show when={current()!.mr.added}><button type="button" class="af-item" role="menuitem" data-testid="autofix-remove" on:click={() => void remove(current()!)}>Stop watching</button></Show>
        </div>
      </Show>
      <Show when={pop()?.kind === "ci" && current()}>
        {(() => {
          const view = () => ciPanel(current()!.ciDetail);
          return (
            <div class="af-pop" role="dialog" aria-label="Checks" data-testid="autofix-checks" style={{ left: `${pop()!.x}px`, top: `${pop()!.y}px` }} on:click={(e: MouseEvent) => e.stopPropagation()}>
              <div class="af-pop-head">
                <span>Checks</span>
                <Show when={view().pipelineUrl}><button type="button" class="af-iconbtn" aria-label="Open pipeline" title="Open pipeline" data-testid="autofix-pipeline-link" on:click={() => open(view().pipelineUrl!)}><ExtIcon /></button></Show>
              </div>
              <Show when={!view().failed.length && !view().rows.length}><div class="af-pop-row weak">{current()!.ciLabel}</div></Show>
              <For each={view().failed}>{(j) => (
                <button type="button" class="af-pop-row link" data-testid="autofix-failed-job" on:click={() => { if (j.url) open(j.url); }}><span class="af-glyph"><Status look={bucketLook("failed")} /></span><span class="af-pop-name">{j.name}</span><Arrow /></button>
              )}</For>
              <For each={view().rows}>{(r) => <div class="af-pop-row" data-testid="autofix-ci-row"><span class="af-glyph"><Status look={bucketLook(r.kind)} /></span><span class="af-pop-name">{r.label}</span><span class="af-pop-count">{r.count}</span></div>}</For>
              <Show when={view().summary}><div class="af-pop-foot">{view().summary}</div></Show>
            </div>
          );
        })()}
      </Show>
    </div>
  );
}

/** The Muted view of the Auto-Fix settings: one list of the rules in force, each with a button to unmute and what it recently muted under it. */
export function MutedRows(props: { ctx: any; back: () => void }) {
  const [view, setView] = createSignal<FilterView | undefined>();
  const [err, setErr] = createSignal<string | undefined>();
  const fail = (e: any) => setErr(String(e?.message ?? e?.type ?? e));
  const load = (r: Promise<unknown>) => void r.then((v: unknown) => { if (isFilterView(v)) setView(v); setErr(undefined); }).catch(fail);
  load(props.ctx.client.rpc(AutofixRpc).filters({}));
  const unmute = (id: string) => load(props.ctx.client.rpc(AutofixRpc).changeFilters({ remove: id }));
  return (
    <div class="af-filters" data-testid="autofix-muted-view">
      <button type="button" class="af-btn af-back" data-testid="autofix-muted-back" on:click={() => props.back()}>← Back to Auto-Fix</button>
      <Show when={err()}><div class="af-err">{err()}</div></Show>
      <Show when={view()}>
        {(v) => (
          <>
            <Show when={!v().rules.length}><div class="af-sub">Nothing is muted.</div></Show>
            <For each={mutedGroups(v())}>{(g) => (
              <>
                <div class="af-rule" data-testid="autofix-rule">
                  <span class="af-rule-text">{mutedRuleTitle(g.rule)}</span><span class="af-rule-src">{sourceText(g.rule)}</span>
                  <Show when={g.rule.source === "app"}><button type="button" class="af-btn" data-testid="autofix-unmute" on:click={() => unmute(g.rule.id)}>Unmute</button></Show>
                </div>
                <For each={g.events}>{(m) => <div class="af-caught" data-testid="autofix-muted">↳ {mutedLine(m)}</div>}</For>
              </>
            )}</For>
          </>
        )}
      </Show>
    </div>
  );
}

/** The Auto-Fix section of the desktop's Settings. A host without the page frame gets the rows in a plain section. */
export function SettingsView(props: { ctx: any }) {
  const { ctx } = props;
  const [muted, setMuted] = createSignal(false);
  const rows = () => (
    <Show when={!muted()} fallback={<ctx.ui.SettingsSection title="Muted"><MutedRows ctx={ctx} back={() => setMuted(false)} /></ctx.ui.SettingsSection>}>
      <ctx.ui.SettingsSection title="Merge requests"><DefaultRow ctx={ctx} /></ctx.ui.SettingsSection>
      <ctx.ui.SettingsSection title="Notification filters"><FilterRows ctx={ctx} openMuted={() => setMuted(true)} /></ctx.ui.SettingsSection>
    </Show>
  );
  return <Show when={ctx.ui.SettingsLayout} fallback={rows()}><ctx.ui.SettingsLayout title="Auto-Fix">{rows()}</ctx.ui.SettingsLayout></Show>;
}

/** The "Auto-Fix on by default" row of the desktop settings. The setting lives in the plugin's state, so it applies to every project. */
export function DefaultRow(props: { ctx: any }) {
  const { ctx } = props;
  const [on, setOn] = createSignal<boolean | undefined>();
  const [err, setErr] = createSignal<string | undefined>();
  const rpc = () => ctx.client.rpc(AutofixRpc);
  void rpc().settings({}).then((r: any) => setOn(!!r.defaultEnabled)).catch((e: any) => setErr(String(e?.message ?? e?.type ?? e)));
  const flip = async (v: boolean) => { setOn(v); try { const r = await rpc().setSettings({ defaultEnabled: v }); setOn(!!r.defaultEnabled); setErr(undefined); } catch (e: any) { setOn(!v); setErr(String(e?.message ?? e?.type ?? e)); } };
  return (
    <ctx.ui.SettingsRow id="autofix-default" title="Auto-Fix on by default" description={err() ? `Not available: ${err()}` : "Start Auto-Fix by itself on every branch you have not chosen for yet. A branch where you turned it off stays off."}>
      <ctx.ui.Switch label="Auto-Fix on by default" hideLabel checked={!!on()} disabled={on() === undefined} onChange={(v: boolean) => void flip(v)} />
    </ctx.ui.SettingsRow>
  );
}

/**
 * The filters on the settings page. Nothing is shown when the server plugin has no filters (another version), so the panel never breaks.
 */
export function FilterRows(props: { ctx: any; openMuted?: () => void }) {
  const [view, setView] = createSignal<FilterView | undefined>();
  const [err, setErr] = createSignal<string | undefined>();
  const rpc = () => props.ctx.client.rpc(AutofixRpc);
  const take = (r: unknown) => { if (isFilterView(r)) setView(r); };
  const refresh = async () => { try { take(await rpc().filters({})); } catch { /* older server plugin: no filters */ } };
  void refresh();
  const timer = setInterval(() => void refresh(), 10_000); // rules and muted events also change from commands and the agent
  onCleanup(() => clearInterval(timer));
  const change = async (input: Record<string, unknown>) => {
    try { take(await rpc().changeFilters(input)); setErr(undefined); } catch (e: any) { setErr(String(e?.message ?? e?.type ?? e)); await refresh(); }
  };
  const Toggle = (p: { id: string; title: string; description?: string; on: boolean; disabled?: boolean; flip: (v: boolean) => void }) => (
    <props.ctx.ui.SettingsRow id={p.id} title={p.title} description={p.description ?? ""}>
      <props.ctx.ui.Switch label={p.title} hideLabel checked={p.on} disabled={p.disabled} onChange={p.flip} />
    </props.ctx.ui.SettingsRow>
  );
  const Mute = (p: { type: "user" | "text"; title: string; description: string; placeholder: string }) => {
    let input!: HTMLInputElement;
    const add = () => { const value = input.value.trim(); if (value) { input.value = ""; void change({ add: { type: p.type, value } }); } };
    return (
      <props.ctx.ui.SettingsRow id={`autofix-mute-${p.type}`} title={p.title} description={p.description}>
        <form class="af-mute" on:submit={(e: Event) => { e.preventDefault(); add(); }}>
          <input ref={input} class="af-input" type="text" aria-label={p.title} placeholder={p.placeholder} on:keydown={(e: KeyboardEvent) => e.stopPropagation()} />
          <button type="submit" class="af-btn">Mute</button>
        </form>
      </props.ctx.ui.SettingsRow>
    );
  };
  return (
    <Show when={view()}>
      {(v) => (
        <div class="af-filters" data-testid="autofix-filters">
          <div class="af-sub">Muted events never reach the agent. The sidebar and comment counts still show them.</div>
          <Show when={err()}><div class="af-err">{err()}</div></Show>
          <For each={v().errors}>{(e) => <div class="af-err">{e}</div>}</For>
          <For each={v().events}>{(e) => { const s = () => ruleSwitch(v(), "event", e); return <Toggle id={`autofix-event-${e}`} title={`Mute ${(EVENT_LABELS[e] ?? e).toLowerCase()}`} description={s().locked ?? (s().agent ? "added by the agent" : undefined)} on={s().on} disabled={!!s().locked} flip={(on) => void change(on ? { add: { type: "event", value: e } } : { remove: s().id })} />; }}</For>
          <Toggle id="autofix-bots" title="Mute all bots" description={ruleSwitch(v(), "bots").locked ?? (ruleSwitch(v(), "bots").agent ? "added by the agent" : "Threads started by access tokens and service accounts")} on={ruleSwitch(v(), "bots").on} disabled={!!ruleSwitch(v(), "bots").locked} flip={(on) => void change(on ? { add: { type: "bots" } } : { remove: ruleSwitch(v(), "bots").id })} />
          <For each={["onReopen", "onEdit"] as const}>{(k) => <Toggle id={`autofix-resend-${k}`} title={RESEND_LABELS[k]} on={v().resend[k]} flip={(on) => void change({ resend: { [k]: on } })} />}</For>
          <Mute type="user" title="Mute a user" description="Threads they start never reach the agent" placeholder="user name" />
          <Mute type="text" title="Mute a text" description="In a thread's first comment. /pattern/ is a regular expression" placeholder="phrase or /pattern/" />
          <Show when={props.openMuted}>
            <props.ctx.ui.SettingsRow id="autofix-muted-open" title="Muted" description="What is muted, what it caught, and unmute buttons">
              <button type="button" class="af-btn" data-testid="autofix-muted-open" on:click={() => props.openMuted!()}>View muted ({v().rules.length})</button>
            </props.ctx.ui.SettingsRow>
          </Show>
          <Show when={recentAuthors(v()).length}>
            <div class="af-head">Recent comment authors</div>
            <For each={recentAuthors(v())}>{(a) => (
              <div class="af-rule" data-testid="autofix-author">
                <span class="af-rule-text">@{a.username}</span><span class="af-tag">{a.kind}</span>
                <Show when={!a.muted} fallback={<span class="af-rule-src">muted</span>}><button type="button" class="af-btn" on:click={() => void change({ add: { type: "user", value: a.username } })}>Mute</button></Show>
              </div>
            )}</For>
          </Show>
        </div>
      )}
    </Show>
  );
}

export default Plugin.define({
  setup(ctx: any) {
    ctx.add(Style, CSS + REVIEW_CSS);
    try { const undo = installReviewStyle((url) => ctx.system.openExternal(url)); onCleanup(undo); } catch { /* no document to style */ }
    // Auto-Fix has its own section in the app's Settings (a page in its list), and the panel's gear button opens it. Hosts without SettingsPage
    // (older desktop) just do not get either; everything there is also available through `/autofix`.
    let openSettings: (() => void) | undefined;
    try {
      const SettingsPage = (host as any).SettingsPage;
      if (SettingsPage) {
        ctx.add(SettingsPage, {
          id: "autofix", title: "Auto-Fix",
          entries: [
            { id: "autofix", title: "Auto-Fix", keywords: "autofix merge request gitlab ci notifications" },
            { id: "autofix-default", title: "Auto-Fix on by default", description: "Start Auto-Fix by itself on branches you have not chosen for", keywords: "default automatic" },
            { id: "autofix-mute-bots", title: "Mute all bots", description: "Notification filters", keywords: "filter mute user text comment pipeline bot" },
          ],
          render: () => <SettingsView ctx={ctx} />,
        });
        if (ctx.layout?.settings) openSettings = () => ctx.layout.settings("autofix");
      }
    } catch { /* an older desktop has no settings pages */ }
    const tab = { id: "mr", title: "Merge request", pinned: true as const, closable: false as const, label: () => <span>Merge request</span> };
    ctx.add(Panel, {
      id: "mr", region: "side", width: "narrow",
      list: () => [tab],
      render: (p: any) => <MrCard ctx={ctx} openSettings={openSettings} sessionID={p.session.id} directory={p.session.directory} screen={p.screen} session={() => p.session} />,
    });
  },
});
