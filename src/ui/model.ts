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

// ---------- Auto-Fix settings (the terminal dialog and both desktop pages) ----------
// All wording and view logic of the settings lives here, so the three surfaces cannot drift apart. A surface only draws it.

export const TEXT = {
  title: "Auto-Fix",
  dialogTitle: "Auto-Fix settings",
  subtitle: "When Auto-Fix starts, and what it tells the agent about your merge requests.",
  footer: "Changes apply right away, for every project, here and in the terminal.",
  default: { label: "Turn on for new branches", description: "Starts by itself. A branch where you switched it on or off keeps your choice." },
  tabs: { notifications: "Notifications", muted: "Muted" },
  wake: { heading: "Wake the agent when", note: "An event you switch off still shows in the merge request panel." },
  ended: { label: "Merged or closed", description: "The agent always hears about this.", badge: "Always on", mark: "always on" },
  resend: { heading: "Send a thread again when", note: "A new reply always sends it." },
  botsHeading: "Bots",
  bots: { label: "Ignore all bots", description: "Threads started by access tokens and service accounts." },
  people: { heading: "People and phrases", note: "Threads they match never reach the agent." },
  add: {
    mute: "Mute", unmute: "Unmute", person: "Person", text: "Text",
    personPlaceholder: "user name", textPlaceholder: "phrase or /pattern/",
    authors: "Recent comment authors:", textHelp: "Matches a thread’s first comment. /slashes/ make a regular expression.",
  },
  empty: { title: "Nothing is muted", description: "Mute a person or a phrase to keep noise away from the agent." },
  undo: "Undo",
} as const;

export type SettingsTab = "notifications" | "muted";
export type RuleType = "user" | "event" | "bots" | "text";
export interface Rule { id: string; type: RuleType; value: string; source: string; by?: "user" | "agent" }

/** What the server's `filters` call answers. */
export interface FilterView {
  rules: Rule[];
  resend: { onReopen: boolean; onEdit: boolean };
  errors: string[];
  events: string[];
  authors: { username: string; bot: boolean }[];
  muted: { at: number; mr: string; type: string; author?: string; rule: string; ruleId?: string }[];
  mutedTotal: number;
}
/** Is this answer one a panel can show? A server plugin of another version may answer something else, or nothing. */
export const isFilterView = (v: any): v is FilterView => !!v && Array.isArray(v.rules) && Array.isArray(v.events) && Array.isArray(v.authors) && Array.isArray(v.muted) && !!v.resend;

/** The events that can be switched off, in the order they are listed. */
export const EVENT_ROWS = [
  { key: "ci-failed", label: "A pipeline fails", description: "Sent with the end of each failed job’s log." },
  { key: "ci-passed", label: "A pipeline passes", description: "Lets the agent carry on, for example with replies." },
  { key: "comments", label: "Someone comments", description: "Unresolved review threads." },
  { key: "conflicts", label: "A merge conflict appears", description: "The branch no longer merges cleanly." },
  { key: "approvals", label: "It gets approved", description: "Approvals given or removed." },
] as const;
export const RESEND_ROWS = [
  { key: "onReopen", label: "It is reopened", description: "A resolved thread is opened again." },
  { key: "onEdit", label: "A comment is edited", description: "Any comment in the thread changes." },
] as const;

export const sourceText = (r: Rule) => (r.source === "app" ? (r.by === "agent" ? "added by the agent" : "yours") : r.source === "options" ? "plugin options, read-only" : `${r.source} config, read-only`);
/** Where a read-only rule is set, as in "change it there". */
export const sourceName = (source: string) => (source === "options" ? "plugin options" : `${source} config file`);
export const changeThereText = (source: string) => `Set in the ${sourceName(source)}: change it there.`;

/**
 * The state of the rule behind a switch (an event type, or all bots): `on` means the rule exists, through an app rule (`id`, can be removed) or through a
 * config file or the plugin's options (`locked`, read-only; `source` says which).
 */
export function ruleSwitch(v: FilterView, type: "event" | "bots", value = ""): { on: boolean; id?: string; locked?: string; source?: string; agent?: boolean } {
  const match = v.rules.filter((r) => r.type === type && r.value === value);
  const file = match.find((r) => r.source !== "app");
  if (file) return { on: true, locked: sourceText(file), source: file.source };
  const app = match[0];
  return app ? { on: true, id: app.id, agent: app.by === "agent" } : { on: false };
}
export interface EventRow { key: string; label: string; description: string; on: boolean; locked?: string; source?: string }
/** The "Wake the agent when" rows. The switch is the reverse of the stored rule: on means the agent is woken, off means an `event` rule exists. */
export function eventRows(v: FilterView): EventRow[] {
  return EVENT_ROWS.filter((e) => v.events.includes(e.key)).map((e) => { const s = ruleSwitch(v, "event", e.key); return { ...e, on: !s.on, locked: s.locked, source: s.source }; });
}
/** "4 of 5 on". "Merged or closed" is not one of them. */
export const eventCount = (v: FilterView) => { const rows = eventRows(v); return `${rows.filter((r) => r.on).length} of ${rows.length} on`; };

export const ruleKind = (r: Pick<Rule, "type" | "value">) => (r.type === "user" ? "Person" : r.value.length > 1 && r.value.startsWith("/") && r.value.endsWith("/") ? "Pattern" : "Text");
export const ruleName = (r: Pick<Rule, "type" | "value">) => (r.type === "user" ? `@${r.value}` : r.value);
/** The rules of the Muted list: people, texts and patterns from any source (event and bot rules are switches, not rows). */
export const peopleRules = (v: FilterView) => v.rules.filter((r) => r.type === "user" || r.type === "text");
export const tabTitle = (v: FilterView | undefined) => { const n = v ? peopleRules(v).length : 0; return n ? `${TEXT.tabs.muted} ${n}` : TEXT.tabs.muted; };
export const ruleCount = (v: FilterView) => { const n = peopleRules(v).length; return n ? `${n} ${n === 1 ? "rule" : "rules"}` : ""; };

const EVENT_NAMES: Record<string, string> = Object.fromEntries(EVENT_ROWS.map((e) => [e.key, e.key === "ci-failed" ? "a failed pipeline" : e.key === "ci-passed" ? "a passed pipeline" : e.key]));
const clock = (at: number) => { const d = new Date(at); const two = (n: number) => String(n).padStart(2, "0"); return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
/** "last caught @author in !7, MM-DD HH:mm" (local time) from the newest entry of the muted log for this rule, or undefined when the log has none. */
export function lastCaught(v: FilterView, ruleId: string): string | undefined {
  const m = v.muted.filter((x) => x.ruleId === ruleId).reduce<FilterView["muted"][number] | undefined>((a, b) => (a && a.at >= b.at ? a : b), undefined);
  return m ? `last caught ${m.author ? `@${m.author}` : (EVENT_NAMES[m.type] ?? m.type)} in ${m.mr}, ${clock(m.at)}` : undefined;
}

export interface RuleRow {
  id: string; type: RuleType; value: string;
  kind: "Person" | "Text" | "Pattern"; name: string;
  /** Made by a config file or the plugin's options: shown, but it cannot be unmuted here. */
  readOnly: boolean;
  /** "Config file" or "Plugin options", on a read-only rule. */
  lock?: string;
  source: string;
  /** who added it, in one word: you, agent, config, options */
  short: string;
  detail: string;
}
export function ruleRows(v: FilterView): RuleRow[] {
  return peopleRules(v).map((r) => {
    const readOnly = r.source !== "app";
    const caught = lastCaught(v, r.id);
    return {
      id: r.id, type: r.type, value: r.value, kind: ruleKind(r), name: ruleName(r), readOnly, source: r.source,
      lock: readOnly ? (r.source === "options" ? "Plugin options" : "Config file") : undefined,
      short: r.source === "app" ? (r.by === "agent" ? "agent" : "you") : r.source === "options" ? "options" : "config",
      detail: readOnly
        ? [`From the ${sourceName(r.source)}`, "read-only", caught].filter(Boolean).join(" · ")
        : [r.by === "agent" ? "Added by the agent" : "Added by you", caught ?? "nothing caught yet"].join(" · "),
    };
  });
}
/** Recent comment authors who can be muted in one step: at most 8, without anyone already muted (bots included while all bots are ignored). */
export function authorSuggestions(v: FilterView): string[] {
  const allBots = v.rules.some((r) => r.type === "bots");
  return v.authors.filter((a) => !(a.bot && allBots) && !v.rules.some((r) => r.type === "user" && r.value === a.username.toLowerCase())).slice(0, 8).map((a) => a.username);
}

// ---------- the settings' state and changes ----------
/** The four calls of the server plugin the settings use (src/rpc.ts). */
export interface SettingsApi {
  settings(): Promise<any>;
  setSettings(input: { defaultEnabled: boolean }): Promise<any>;
  filters(): Promise<any>;
  changeFilters(input: Record<string, unknown>): Promise<any>;
}
export interface SettingsState {
  /** undefined while it is not known: the switch is disabled then */
  defaultOn?: boolean;
  /** why the switch cannot be used (a server plugin without `settings`) */
  defaultError?: string;
  /** undefined with a server plugin that has no `filters`: only the top switch is shown then */
  view?: FilterView;
  /** the server's message for a refused change */
  error?: string;
  /** the rule just unmuted, until the next add, unmute or tab switch */
  undo?: { id: string; type: RuleType; value: string; by?: "user" | "agent"; name: string };
}
export const errorMessage = (e: any) => String(e?.message ?? e?.type ?? e);

/**
 * The state behind one open settings view. Every change applies at once: it is sent to the server and the answer is shown, and after a refused one the
 * state is read again. `changed` is called whenever `state()` is a new object.
 */
export function createSettings(api: SettingsApi, changed: (s: SettingsState) => void = () => {}) {
  let state: SettingsState = {};
  let shown = JSON.stringify(state);
  let edits = 0; // a read that started before a change is out of date
  const set = (patch: Partial<SettingsState>) => {
    const next = { ...state, ...patch };
    const now = JSON.stringify(next);
    if (now === shown) return;
    state = next; shown = now; changed(state);
  };
  const viewOf = (r: unknown): Partial<SettingsState> => (isFilterView(r) ? { view: r } : {});

  const refresh = async () => {
    const at = edits;
    const [settings, filters] = await Promise.allSettled([Promise.resolve().then(() => api.settings()), Promise.resolve().then(() => api.filters())]);
    if (at !== edits) return;
    const patch: Partial<SettingsState> = {};
    if (settings.status === "fulfilled" && typeof settings.value?.defaultEnabled === "boolean") { patch.defaultOn = settings.value.defaultEnabled; patch.defaultError = undefined; }
    // A failed read after a good one is a passing problem: what is shown stays.
    else if (state.defaultOn === undefined) patch.defaultError = `Not available: ${settings.status === "rejected" ? errorMessage(settings.reason) : "this version of the plugin has no such setting"}`;
    if (filters.status === "fulfilled") Object.assign(patch, viewOf(filters.value));
    set(patch);
  };

  /** One change of the filters. Refused: the server's message, and what is really there. */
  const change = async (input: Record<string, unknown>): Promise<FilterView | undefined> => {
    edits++;
    set({ error: undefined }); // so that the same refusal is shown again
    try {
      const r = await api.changeFilters(input);
      set({ ...viewOf(r), error: undefined });
      return isFilterView(r) ? r : undefined;
    } catch (e) {
      edits++;
      set({ error: errorMessage(e) });
      await refresh();
      return undefined;
    }
  };

  return {
    state: () => state,
    refresh,
    async setDefault(on: boolean) {
      const before = state.defaultOn;
      if (before === undefined) return;
      edits++;
      set({ defaultOn: on, error: undefined });
      try { const r = await api.setSettings({ defaultEnabled: on }); edits++; set({ defaultOn: typeof r?.defaultEnabled === "boolean" ? r.defaultEnabled : on, error: undefined }); }
      catch (e) { edits++; set({ defaultOn: before, error: errorMessage(e) }); await refresh(); }
    },
    /** `wake` on: the agent is woken by this event (the mute rule is removed); off: the rule is added. */
    async setEvent(key: string, wake: boolean) {
      if (!state.view) return;
      const s = ruleSwitch(state.view, "event", key);
      if (s.locked || s.on === !wake) return;
      await change(wake ? { remove: s.id } : { add: { type: "event", value: key } });
    },
    async setBots(ignore: boolean) {
      if (!state.view) return;
      const s = ruleSwitch(state.view, "bots");
      if (s.locked || s.on === ignore) return;
      await change(ignore ? { add: { type: "bots" } } : { remove: s.id });
    },
    async setResend(key: "onReopen" | "onEdit", on: boolean) { await change({ resend: { [key]: on } }); },
    /** Adds a person or a text. A leading `@` of a user name is dropped; blank input does nothing; the server keeps one of the same rule. */
    async mute(type: "user" | "text", input: string): Promise<boolean> {
      const value = type === "user" ? input.trim().replace(/^@/, "").trim() : input.trim();
      if (!value) return false;
      set({ undo: undefined });
      return !!(await change({ add: { type, value } }));
    },
    async unmute(id: string) {
      const rule = state.view?.rules.find((r) => r.id === id && r.source === "app");
      if (!rule) return;
      set({ undo: undefined });
      if (await change({ remove: id })) set({ undo: { id: rule.id, type: rule.type, value: rule.value, by: rule.by, name: ruleName(rule) } });
    },
    /** Brings the unmuted rule back as it was (same id, author and catch history). */
    async undo() {
      const u = state.undo;
      if (!u) return;
      set({ undo: undefined });
      const after = await change({ restore: { id: u.id, type: u.type, value: u.value, by: u.by ?? "user" } });
      // An older server plugin ignores `restore`: add the rule again.
      if (after && !after.rules.some((r) => r.type === u.type && r.value === u.value)) await change({ add: { type: u.type, value: u.value } });
    },
    dismissUndo() { set({ undo: undefined }); },
  };
}
export type Settings = ReturnType<typeof createSettings>;
