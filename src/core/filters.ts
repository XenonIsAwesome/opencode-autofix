// What is muted (spec SPEC-notifications 4). Pure: rules in, a judgement of one event out. No opencode or GitLab types.
import type { AutofixEvent } from "./events";
import { compilePattern } from "./saferegex";

export const EVENT_TYPES = ["ci-failed", "ci-passed", "comments", "conflicts", "approvals"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export type RuleType = "user" | "event" | "bots" | "text";
export const RULE_TYPES: readonly RuleType[] = ["user", "event", "bots", "text"];
/** Where a rule comes from: made in the app (the only ones it can edit), the global or project config file, or the plugin's options. */
export type RuleSource = "app" | "global" | "project" | "options";
export interface FilterRule { id: string; type: RuleType; value: string; source: RuleSource; by?: "user" | "agent" }
/** The `filters` object of a config file. */
export interface FilterConfig { users: string[]; events: EventType[]; bots: boolean; text: string[] }

/** Longest text rule, and how much of a comment it is matched against: together they bound the time one rule can take. */
export const MAX_PATTERN = 200;
export const MAX_TEXT = 4000;

const SHORT: Record<RuleSource, string> = { app: "a", global: "g", project: "p", options: "o" };

export const userName = (v: string) => v.trim().replace(/^@/, "").toLowerCase();
const regexOf = (value: string) => (value.length > 1 && value.startsWith("/") && value.endsWith("/") ? value.slice(1, -1) : undefined);

/** A rule's value in its stored form, or why it is not acceptable. */
export function normalizeRule(type: string, value: unknown): { type: RuleType; value: string } | { error: string } {
  if (!RULE_TYPES.includes(type as RuleType)) return { error: `unknown rule type ${String(type).slice(0, 20)}; use ${RULE_TYPES.join(", ")}` };
  if (type === "bots") return { type, value: "" };
  const v = typeof value === "string" ? value.trim() : "";
  if (type === "user") { const u = userName(v); return /^[a-z0-9_.-]{1,255}$/.test(u) ? { type, value: u } : { error: "not a user name" }; }
  if (type === "event") return EVENT_TYPES.includes(v as EventType) ? { type, value: v } : { error: `unknown event type ${v.slice(0, 20)}; use ${EVENT_TYPES.join(", ")}` };
  if (!v) return { error: "an empty text rule would mute every comment" };
  const problem = textProblem(v);
  return problem ? { error: problem } : { type: "text", value: v };
}

/** Why a text rule cannot be used (too long, or a regular expression that does not compile), or undefined. */
export function textProblem(value: string): string | undefined {
  if (value.length > MAX_PATTERN) return `text rules are limited to ${MAX_PATTERN} characters`;
  const source = regexOf(value);
  if (source === undefined) return undefined;
  try { compilePattern(source); return undefined; } catch (e) { return `invalid regular expression ${value}: ${(e as Error).message}`; }
}

export const ruleLabel = (r: Pick<FilterRule, "type" | "value">) => (r.type === "bots" ? "all bots" : `${r.type} ${r.value}`);

/** The rules of one source's `filters` object, with ids that stay the same as long as the file says the same. */
export function configRules(source: Exclude<RuleSource, "app">, f: Partial<FilterConfig> | undefined): FilterRule[] {
  if (!f) return [];
  const rule = (type: RuleType, value: string): FilterRule => ({ id: type === "bots" ? `${SHORT[source]}:bots` : `${SHORT[source]}:${type}:${value}`, type, value, source });
  return [
    ...(f.users ?? []).map((u) => rule("user", userName(u))),
    ...(f.events ?? []).map((e) => rule("event", e)),
    ...(f.bots ? [rule("bots", "")] : []),
    ...(f.text ?? []).map((t) => rule("text", t.trim())),
  ];
}

export const eventType = (e: AutofixEvent): EventType | undefined =>
  e.kind === "pipeline-failed" ? "ci-failed" : e.kind === "pipeline-passed" ? "ci-passed" : e.kind === "thread" ? "comments" : e.kind === "conflict" ? "conflicts"
    : e.id.startsWith("approval:") ? "approvals" : undefined; // the other notices (merged or closed) cannot be muted

export interface Starter { author: string; body: string; bot: boolean }

/** The rules, ready to judge. Unusable text rules are reported in `errors` and ignored. */
export function compileRules(rules: readonly FilterRule[]) {
  const errors: string[] = [];
  const text = rules.filter((r) => r.type === "text").flatMap((rule) => {
    const problem = textProblem(rule.value);
    if (problem || !rule.value) { errors.push(`filter ${rule.id}: ${problem ?? "empty text rule"}`); return []; }
    const source = regexOf(rule.value);
    const needle = rule.value.toLowerCase();
    const test = source === undefined ? (s: string) => s.toLowerCase().includes(needle) : compilePattern(source);
    return [{ rule, test }];
  });
  const first = (type: RuleType, value?: string) => rules.find((r) => r.type === type && (value === undefined || r.value === value));
  return {
    errors,
    /** Judging by the author needs to know whether it is a bot: only ask the forge when a rule cares. */
    needsBots: !!first("bots"),
    /** The rule that mutes a kind of event altogether. */
    event: (type: EventType) => first("event", type),
    /** The rule that mutes a thread, judged by the comment that started it. */
    thread(s: Starter): FilterRule | undefined {
      const user = first("user", userName(s.author));
      if (user) return user;
      if (s.bot) { const bots = first("bots"); if (bots) return bots; }
      const body = s.body.slice(0, MAX_TEXT);
      return text.find((t) => t.test(body))?.rule;
    },
  };
}
export type Rules = ReturnType<typeof compileRules>;
