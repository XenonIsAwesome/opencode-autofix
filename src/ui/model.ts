// Presentation rules shared by the TUI and the desktop UI (pure, unit tested): which icon, color and animation each state gets.
import type { CiDetail, CiJob, CiState, MrEntry, MrView, Summary } from "../core/view";

export const COLORS = { green: "#3fb950", purple: "#a371f7", red: "#f85149", blue: "#58a6ff", yellow: "#d29922", gray: "#8b949e" } as const;

export const mrIcon = (state: MrView["state"]) => ({
  open: { color: COLORS.green, label: "open", tui: "⎇" },
  merged: { color: COLORS.purple, label: "merged", tui: "⇄" },
  closed: { color: COLORS.red, label: "closed", tui: "⊗" },
})[state];

/** unknown: hollow gray; running: blue, breathing; stuck: static yellow; running-failing: red, breathing; failed: static red; passed: static green. */
export const ciLook = (ci: CiState): { color: string; hollow: boolean; breathing: boolean } => ({
  unknown: { color: COLORS.gray, hollow: true, breathing: false },
  running: { color: COLORS.blue, hollow: false, breathing: true },
  stuck: { color: COLORS.yellow, hollow: false, breathing: false },
  "running-failing": { color: COLORS.red, hollow: false, breathing: true },
  failed: { color: COLORS.red, hollow: false, breathing: false },
  passed: { color: COLORS.green, hollow: false, breathing: false },
})[ci];

export const fmtDelta = (n: number | undefined, sign: "+" | "-") => (n === undefined ? "" : `${sign}${n}`);

/** What the section says when there is no merge request to show. */
export function emptyText(s: { enabled: boolean; status: string; detail?: string } | undefined): string {
  switch (s?.status) {
    case "not-authenticated": return "Not signed in to GitLab. Run /autofix login.";
    case "auth-expired": return "GitLab sign-in expired. Run /autofix login.";
    case "no-git": return "This directory is not a git repository.";
    case "unmapped": return `No GitLab project found for this repository${s.detail ? `: ${s.detail.slice(0, 100)}` : "."}`;
    case "offline": return `GitLab is unreachable${s.detail ? `: ${s.detail.slice(0, 80)}` : "."}`;
    default: return s?.enabled ? "Autofix is on, waiting for a merge request." : "No open merge request for this branch.";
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

/** The merge requests a session shows: its `mrs`, else the single `mr` of an older plugin version. */
export function entriesOf(s: Summary | undefined): MrEntry[] {
  if (!s) return [];
  if (s.mrs?.length) return s.mrs;
  return s.mr ? [{ mr: s.mr, ci: s.ci, ciLabel: s.ciLabel, ciDetail: s.ciDetail }] : [];
}
