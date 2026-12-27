// Presentation rules shared by the TUI and the desktop UI (pure, unit tested): which icon, color and animation each state gets.
import type { CiDetail, CiJob, CiState, MrEntry, MrView, Summary } from "../core/view";

export const COLORS = { green: "#3fb950", purple: "#a371f7", red: "#f85149", blue: "#58a6ff", yellow: "#d29922", gray: "#8b949e" } as const;

export const mrIcon = (state: MrView["state"]) => ({
  open: { color: COLORS.green, label: "open", tui: "⎇" },
  merged: { color: COLORS.purple, label: "merged", tui: "⇄" },
  closed: { color: COLORS.red, label: "closed", tui: "⊗" },
})[state];

/**
 * unknown: hollow gray; running: blue, breathing; stuck: static yellow; running-failing: red, breathing; failed: static red, fail icon; passed: static green, pass icon.
 * A finished pipeline shows the check / cross icon instead of a dot; anything still moving or undecided stays a dot.
 */
export interface Look { color: string; hollow: boolean; breathing: boolean; icon: "dot" | "pass" | "fail" }
const CI_LOOKS: Record<CiState, Look> = {
  unknown: { color: COLORS.gray, hollow: true, breathing: false, icon: "dot" },
  running: { color: COLORS.blue, hollow: false, breathing: true, icon: "dot" },
  stuck: { color: COLORS.yellow, hollow: false, breathing: false, icon: "dot" },
  "running-failing": { color: COLORS.red, hollow: false, breathing: true, icon: "dot" },
  failed: { color: COLORS.red, hollow: false, breathing: false, icon: "fail" },
  passed: { color: COLORS.green, hollow: false, breathing: false, icon: "pass" },
};
export const ciLook = (ci: CiState): Look => CI_LOOKS[ci];

/** The same color logic for the job buckets of the checks panel: in progress = blue breathing, passed = green (pass icon), failed = red (fail icon), skipped = hollow gray, allowed to fail = hollow yellow. */
export const bucketLook = (k: "inProgress" | "passed" | "failed" | "skipped" | "allowedToFail"): Look => ({
  inProgress: ciLook("running"), passed: ciLook("passed"), failed: ciLook("failed"),
  skipped: { color: COLORS.gray, hollow: true, breathing: false, icon: "dot" },
  allowedToFail: { color: COLORS.yellow, hollow: true, breathing: false, icon: "dot" },
} satisfies Record<string, Look>)[k];

/** How tools and RPC name a merge request: its `ref`, else the number (an older plugin version sends no ref). */
export const mrRef = (m: MrView) => m.ref ?? String(m.number);
/** The project's own name for display: `project` of `group/sub/project` (the full path stays in `ref` and in tooltips). */
export const projectName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;
/** `!7` in the session's own project, `project!7` in another one (shown with the project's name only). */
export const mrName = (m: MrView) => (m.project ? `${projectName(m.project)}!${m.number}` : `!${m.number}`);
/** The id shown under the title: `#7`, or `project #7` for a merge request of another project. */
export const mrShortId = (m: MrView) => (m.project ? `${projectName(m.project)} #${m.number}` : `#${m.number}`);

/** "Lines 4–8", "Line 4" or nothing (a comment that is not on a line of the diff). */
export const lineRange = (line?: number, endLine?: number) => (line === undefined ? "" : endLine !== undefined && endLine !== line ? `Lines ${line}–${endLine}` : `Line ${line}`);
/** The parts of the line under a merge request's title, in order: id, additions, deletions, comments (a part without data is left out). */
export function metaParts(m: MrView): { kind: "id" | "additions" | "deletions" | "comments"; text: string }[] {
  const out: { kind: "id" | "additions" | "deletions" | "comments"; text: string }[] = [{ kind: "id", text: mrShortId(m) }];
  if (m.additions !== undefined) out.push({ kind: "additions", text: fmtDelta(m.additions, "+") }, { kind: "deletions", text: fmtDelta(m.deletions, "-") });
  if (m.comments !== undefined && m.comments > 0) out.push({ kind: "comments", text: String(m.comments) });
  return out;
}
/** The text of a thread as a line comment in the desktop's review window (what "Add to prompt" sends): every note as `@author: text`. The card itself is drawn by the plugin. */
export function hostComment(t: ReviewThread): string {
  return t.notes.map((n) => `@${n.author}: ${n.body}`).join("\n\n");
}
/** What a card shows for an author: the display name (else the user name), the user name when it differs, and the letters for a picture-less circle. */
export function authorLabel(n: { author: string; name?: string }): { name: string; user?: string; initials: string } {
  const name = n.name?.trim() || n.author || "?";
  const letters = name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0]!.toUpperCase()).join("");
  return { name, user: n.author && n.author !== name ? `@${n.author}` : undefined, initials: letters || "?" };
}
/**
 * Which comment threads are shown collapsed. A resolved thread starts collapsed, an open one expanded; what the user toggles stays. A thread that was open when it was
 * last seen and is resolved now collapses by itself (once: the user may open it again).
 */
export function createCollapse() {
  const chosen = new Map<string, boolean>(); const resolvedSeen = new Map<string, boolean>();
  return {
    isCollapsed(t: { id: string; resolved: boolean }): boolean {
      const was = resolvedSeen.get(t.id); resolvedSeen.set(t.id, t.resolved);
      if (was === false && t.resolved) chosen.set(t.id, true);
      return chosen.get(t.id) ?? t.resolved;
    },
    set(id: string, collapsed: boolean) { chosen.set(id, collapsed); },
  };
}
/** The threads still open (what the comment count counts): a resolvable thread that is not resolved. */
export const unresolved = (threads: ReviewThread[]) => threads.filter((t) => t.resolvable === true && !t.resolved);
/** The threads the review window can show: those on a line of a file. */
export const onLines = (threads: ReviewThread[]) => threads.filter((t) => t.file && t.line !== undefined);

export interface ReviewNote { id: number; author: string; name?: string; avatarUrl?: string; body: string; updatedAt: string; url: string }
export interface ReviewThread { id: string; resolved: boolean; resolvable?: boolean; file?: string; line?: number; endLine?: number; notes: ReviewNote[] }

export const fmtDelta = (n: number | undefined, sign: "+" | "-") => (n === undefined ? "" : `${sign}${n}`);

/** What the section says when there is no merge request to show. */
export function emptyText(s: { enabled: boolean; status: string; detail?: string } | undefined): string {
  switch (s?.status) {
    case "not-authenticated": return "Not signed in to GitLab. Run /autofix login.";
    case "auth-expired": return "GitLab sign-in expired. Run /autofix login.";
    case "no-git": return "This directory is not a git repository.";
    case "unmapped": return `No GitLab project found for this repository${s.detail ? `: ${s.detail.slice(0, 100)}` : "."}`;
    case "offline": return `GitLab is unreachable${s.detail ? `: ${s.detail.slice(0, 80)}` : "."}`;
    default: return s?.enabled ? "Autofix is on, waiting for a merge request." : "No merge request for this branch.";
  }
}

/** "14 in progress, 3 passed, 2 skipped": the buckets that are not empty (failed jobs are listed by name, so they are not counted here). */
export function ciSummaryText(d: CiDetail | undefined): string {
  if (!d) return "";
  const c = d.counts;
  return [[c.inProgress, "in progress"], [c.passed, "passed"], [c.skipped, "skipped"], [c.allowedToFail, "allowed to fail"]].filter(([n]) => (n as number) > 0).map(([n, l]) => `${n} ${l}`).join(", ");
}

export interface CiRow { kind: "inProgress" | "passed" | "skipped" | "allowedToFail"; label: string; count: number }
/** What the CI popover (desktop) and panel (TUI) contain: failed jobs first; the count rows when nothing failed; one summary line; the pipeline address. */
export function ciPanel(d: CiDetail | undefined): { failed: CiJob[]; rows: CiRow[]; summary: string; pipelineUrl?: string } {
  if (!d) return { failed: [], rows: [], summary: "" };
  const all: CiRow[] = [
    { kind: "inProgress", label: "In progress", count: d.counts.inProgress }, { kind: "passed", label: "Passed", count: d.counts.passed },
    { kind: "skipped", label: "Skipped", count: d.counts.skipped }, { kind: "allowedToFail", label: "Allowed to fail", count: d.counts.allowedToFail },
  ];
  return { failed: d.failed, rows: d.failed.length ? [] : all.filter((r) => r.count > 0), summary: d.failed.length ? ciSummaryText(d) : "", pipelineUrl: d.pipelineUrl };
}

/**
 * Can the comments of this merge request be shown? They go into the review window of the session's own project, whose files they are about, so a merge request of another
 * project (a fork's upstream included) cannot; `title` says why (the disabled button's tooltip).
 */
export function commentsButton(m: MrView): { enabled: boolean; title: string } {
  return m.project
    ? { enabled: false, title: `Comments of a merge request in another project (${m.project}) cannot be shown here: they are about files of that project. Open it on GitLab.` }
    : { enabled: true, title: "Show comments" };
}
/** Is autofix on for this merge request: its own state, else (an older plugin version) the session's. */
export const mrEnabled = (e: MrEntry, s: Summary | undefined) => e.mr.enabled ?? !!s?.enabled;

/** Autofix can only be switched on for an open merge request: a merged or closed one has nothing left to fix. */
export const canEnable = (e: MrEntry) => e.mr.state === "open";

/** The merge requests a session shows: its `mrs`, else the single `mr` of an older plugin version. */
export function entriesOf(s: Summary | undefined): MrEntry[] {
  if (!s) return [];
  if (s.mrs?.length) return s.mrs;
  return s.mr ? [{ mr: s.mr, ci: s.ci, ciLabel: s.ciLabel, ciDetail: s.ciDetail }] : [];
}

// ---------- filters (both settings panels) ----------
/** What the server's `filters` call answers. */
export interface FilterView {
  rules: { id: string; type: "user" | "event" | "bots" | "text"; value: string; source: string; by?: "user" | "agent" }[];
  resend: { onReopen: boolean; onEdit: boolean };
  errors: string[];
  events: string[];
  authors: { username: string; bot: boolean }[];
  muted: { at: number; mr: string; type: string; author?: string; rule: string; ruleId?: string }[];
  mutedTotal: number;
}
/** Is this answer one a panel can show? A server plugin of another version may answer something else, or nothing. */
export const isFilterView = (v: any): v is FilterView => !!v && Array.isArray(v.rules) && Array.isArray(v.events) && Array.isArray(v.authors) && Array.isArray(v.muted) && !!v.resend;
export const EVENT_LABELS: Record<string, string> = { "ci-failed": "Failed pipelines", "ci-passed": "Passed pipelines", comments: "Review comments", conflicts: "Merge conflicts", approvals: "Approvals" };
export const RESEND_LABELS = { onReopen: "Send a reopened thread again", onEdit: "Send an edited thread again" } as const;
export const sourceText = (r: FilterView["rules"][number]) => (r.source === "app" ? (r.by === "agent" ? "added by the agent" : "yours") : r.source === "options" ? "plugin options, read-only" : `${r.source} config, read-only`);
export const ruleText = (r: FilterView["rules"][number]) => (r.type === "bots" ? "All bots" : r.type === "event" ? (EVENT_LABELS[r.value] ?? r.value) : r.type === "user" ? `@${r.value}` : `“${r.value}”`);
/**
 * The state of an on/off rule (an event type, or all bots): on through an app rule (`id`, can be switched off), or on through a config file
 * (`locked`, read-only).
 */
export function ruleSwitch(v: FilterView, type: "event" | "bots", value = ""): { on: boolean; id?: string; locked?: string; agent?: boolean } {
  const match = v.rules.filter((r) => r.type === type && r.value === value);
  const file = match.find((r) => r.source !== "app");
  if (file) return { on: true, locked: sourceText(file) };
  const app = match[0];
  return app ? { on: true, id: app.id, agent: app.by === "agent" } : { on: false };
}
/** A rule as a line of the Muted panel. */
export const mutedRuleTitle = (r: FilterView["rules"][number]) => (r.type === "event" ? `${ruleText(r)} (event type)` : ruleText(r));
/** The Muted panel's one list: every rule in force with what it recently muted (newest first). What an unmuted rule had caught is not listed. */
export const mutedGroups = (v: FilterView) => v.rules.map((rule) => ({ rule, events: v.muted.filter((m) => m.ruleId === rule.id) }));
/** Recent comment authors with what can be done about each. */
export const recentAuthors = (v: FilterView) => v.authors.map((a) => ({ ...a, kind: a.bot ? "bot" : "person", muted: v.rules.some((r) => r.type === "user" && r.value === a.username.toLowerCase()) || (a.bot && v.rules.some((r) => r.type === "bots")) }));
const clock = (at: number) => { const d = new Date(at); const two = (n: number) => String(n).padStart(2, "0"); return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
/** One muted event, shown under its rule: who (or the event type), where and when. */
export const mutedLine = (m: FilterView["muted"][number]) => `${m.author ? `@${m.author}` : (EVENT_LABELS[m.type] ?? m.type)} · MR ${m.mr} · ${clock(m.at)}`;
