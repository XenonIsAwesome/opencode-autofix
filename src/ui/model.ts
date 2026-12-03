// Presentation rules shared by the TUI and the desktop UI (pure, unit tested): which icon, color and animation each state gets.
import type { CiState, MrView } from "../core/view";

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
