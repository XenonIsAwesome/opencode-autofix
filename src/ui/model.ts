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
