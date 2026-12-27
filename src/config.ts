// Config loading and validation (spec section 10). Errors are collected, never thrown.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HostMap } from "./core/remote";
import { configRules, EVENT_TYPES, textProblem, type FilterConfig, type FilterRule } from "./core/filters";
import type { Resend } from "./core/threads";

export interface HostSettings { baseUrl?: string; sshAliases?: string[]; auth?: "oauth" | "glab" | "token"; oauthClientId?: string; caFile?: string; insecureSkipTlsVerify?: boolean }
export interface Config {
  hosts: Record<string, HostSettings>;
  polling: { fastSeconds: number; idleSeconds: number; maxBackoffSeconds: number };
  autofix: { maxAttempts: number; logTailLines: number; /** autofix starts on for a branch the user has not chosen for yet */ defaultEnabled: boolean };
  /** Projects the agent may add merge requests from besides the session's own: exact paths, or `group/*` for a group and its subgroups. */
  watch: { allowedProjects: string[]; /** the agent may add a merge request of any project of the host when it passes the merge request's web address (default true; false limits it to `allowedProjects` for addresses as well) */ agentAddressAnyProject: boolean };
  /** What is muted. The rules of the config files add up (they do not replace each other): use `loadConfig().filters`, not this. */
  filters: FilterConfig;
  resend: Resend;
}
export const DEFAULT_CONFIG: Config = {
  hosts: {},
  polling: { fastSeconds: 10, idleSeconds: 60, maxBackoffSeconds: 300 },
  autofix: { maxAttempts: 3, logTailLines: 200, defaultEnabled: false },
  watch: { allowedProjects: [], agentAddressAnyProject: true },
  filters: { users: [], events: [], bots: false, text: [] },
  resend: { onReopen: false, onEdit: false },
};

/** A project path as a forge writes it: segments of letters, digits, `_`, `.` and `-` joined by `/`; no empty segment, and no `.` or `..` segment. */
export function validProjectPath(path: string): boolean {
  return /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(path) && !path.split("/").some((seg) => seg === "." || seg === "..");
}

/** Does `path` match one of the allowed project patterns (exact path, or `group/*`)? Case-insensitive. */
export function projectAllowed(patterns: readonly string[], path: string): boolean {
  if (!validProjectPath(path)) return false;
  const p = path.toLowerCase();
  return patterns.some((raw) => { const a = raw.trim().toLowerCase().replace(/^\/+|\/+$/g, ""); return a.endsWith("/*") ? p.startsWith(a.slice(0, -1)) : a === p; });
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function validateConfig(raw: unknown, errors: string[] = []): Config {
  const out: Config = structuredClone(DEFAULT_CONFIG);
  if (raw === undefined) return out;
  if (!isObj(raw)) { errors.push("config must be a JSON object"); return out; }
  const num = (path: string, v: unknown, min: number, set: (n: number) => void) => {
    if (v === undefined) return;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min) errors.push(`${path} must be a number >= ${min}`); else set(v);
  };
  if (raw.hosts !== undefined) {
    if (!isObj(raw.hosts)) errors.push("hosts must be an object");
    else for (const [h, v] of Object.entries(raw.hosts)) {
      if (!isObj(v)) { errors.push(`hosts.${h} must be an object`); continue; }
      const s: HostSettings = {};
      if (typeof v.baseUrl === "string") { try { new URL(v.baseUrl); s.baseUrl = v.baseUrl; } catch { errors.push(`hosts.${h}.baseUrl is not a URL`); } } else if (v.baseUrl !== undefined) errors.push(`hosts.${h}.baseUrl must be a string`);
      if (Array.isArray(v.sshAliases) && v.sshAliases.every((x) => typeof x === "string")) s.sshAliases = v.sshAliases as string[]; else if (v.sshAliases !== undefined) errors.push(`hosts.${h}.sshAliases must be a string array`);
      if (v.auth !== undefined) { if (v.auth === "oauth" || v.auth === "glab" || v.auth === "token") s.auth = v.auth; else errors.push(`hosts.${h}.auth must be oauth, glab or token`); }
      if (typeof v.oauthClientId === "string") s.oauthClientId = v.oauthClientId;
      if (typeof v.caFile === "string") s.caFile = v.caFile;
      if (typeof v.insecureSkipTlsVerify === "boolean") s.insecureSkipTlsVerify = v.insecureSkipTlsVerify;
      out.hosts[h.toLowerCase()] = s;
    }
  }
  if (isObj(raw.polling)) {
    num("polling.fastSeconds", raw.polling.fastSeconds, 5, (n) => (out.polling.fastSeconds = n));
    num("polling.idleSeconds", raw.polling.idleSeconds, 5, (n) => (out.polling.idleSeconds = n));
    num("polling.maxBackoffSeconds", raw.polling.maxBackoffSeconds, 5, (n) => (out.polling.maxBackoffSeconds = n));
  } else if (raw.polling !== undefined) errors.push("polling must be an object");
  if (isObj(raw.autofix)) {
    num("autofix.maxAttempts", raw.autofix.maxAttempts, 1, (n) => (out.autofix.maxAttempts = Math.floor(n)));
    num("autofix.logTailLines", raw.autofix.logTailLines, 1, (n) => (out.autofix.logTailLines = Math.floor(n)));
    if (typeof raw.autofix.defaultEnabled === "boolean") out.autofix.defaultEnabled = raw.autofix.defaultEnabled; else if (raw.autofix.defaultEnabled !== undefined) errors.push("autofix.defaultEnabled must be true or false");
  } else if (raw.autofix !== undefined) errors.push("autofix must be an object");
  if (isObj(raw.watch)) {
    const a = raw.watch.allowedProjects;
    if (typeof raw.watch.agentAddressAnyProject === "boolean") out.watch.agentAddressAnyProject = raw.watch.agentAddressAnyProject; else if (raw.watch.agentAddressAnyProject !== undefined) errors.push("watch.agentAddressAnyProject must be true or false");
    if (Array.isArray(a) && a.every((x) => typeof x === "string" && x.trim())) out.watch.allowedProjects = a.map((x: string) => x.trim()); else if (a !== undefined) errors.push("watch.allowedProjects must be an array of project paths (or group/*)");
  } else if (raw.watch !== undefined) errors.push("watch must be an object");
  out.filters = validateFilters(raw.filters, errors);
  if (isObj(raw.resend)) {
    for (const k of ["onReopen", "onEdit"] as const) {
      const v = raw.resend[k];
      if (typeof v === "boolean") out.resend[k] = v; else if (v !== undefined) errors.push(`resend.${k} must be true or false`);
    }
  } else if (raw.resend !== undefined) errors.push("resend must be an object");
  return out;
}

/** The `filters` object of one source. Unusable entries are reported and left out; the rest applies. */
export function validateFilters(raw: unknown, errors: string[] = []): FilterConfig {
  const out: FilterConfig = { users: [], events: [], bots: false, text: [] };
  if (raw === undefined) return out;
  if (!isObj(raw)) { errors.push("filters must be an object"); return out; }
  const list = (name: "users" | "events" | "text") => {
    const v = raw[name];
    if (v === undefined) return [];
    if (!Array.isArray(v)) { errors.push(`filters.${name} must be an array of strings`); return []; }
    const good = v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim());
    if (good.length !== v.length) errors.push(`filters.${name} must be an array of strings`);
    return good;
  };
  out.users = list("users");
  for (const e of list("events")) { if ((EVENT_TYPES as readonly string[]).includes(e)) out.events.push(e as FilterConfig["events"][number]); else errors.push(`filters.events: unknown event type ${e} (use ${EVENT_TYPES.join(", ")})`); }
  for (const t of list("text")) { const problem = textProblem(t); if (problem) errors.push(`filters.text: ${problem}`); else out.text.push(t); }
  if (typeof raw.bots === "boolean") out.bots = raw.bots; else if (raw.bots !== undefined) errors.push("filters.bots must be true or false");
  return out;
}

function readJson(path: string, errors: string[]): unknown {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (e: any) { if (e.code !== "ENOENT") errors.push(`${path}: ${e.message}`); return undefined; }
}
const merge = (a: any, b: any): any => (isObj(a) && isObj(b) ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, k in b ? merge(a[k], b[k]) : a[k]])) : b ?? a);

/** Global file `<configDir>/opencode-autofix.json`, project override `<repo>/.opencode/opencode-autofix.json`, then plugin options. */
export function loadConfig(configDir: string, repoRoot: string | undefined, pluginOptions?: unknown): { config: Config; errors: string[]; /** the muting rules of every source, added up */ filters: FilterRule[] } {
  const errors: string[] = [];
  const global = readJson(join(configDir, "opencode-autofix.json"), errors);
  const project = repoRoot ? readJson(join(repoRoot, ".opencode", "opencode-autofix.json"), errors) : undefined;
  const options = isObj(pluginOptions) && Object.keys(pluginOptions).length ? pluginOptions : undefined;
  let raw = merge(global, project);
  if (options) raw = merge(raw, options);
  const filters = ([["global", global], ["project", project], ["options", options]] as const).flatMap(([source, v]) => configRules(source, isObj(v) ? validateFilters(v.filters, errors) : undefined));
  const config = validateConfig(raw, errors);
  return { config, errors: [...new Set(errors)], filters }; // each source's filters are checked by itself: the merge replaces arrays, so it would hide a mistake
}

export const toHostMap = (c: Config): HostMap => Object.fromEntries(Object.entries(c.hosts).map(([h, s]) => [h, { baseUrl: s.baseUrl, sshAliases: s.sshAliases }]));
