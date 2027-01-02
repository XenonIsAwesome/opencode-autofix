// The muting rules in force: those made in the app (plugin state, global) together with those of the config files (spec SPEC-notifications 4.3).
import type { Config } from "./config";
import { compileRules, normalizeRule, RULE_TYPES, ruleLabel, type FilterRule, type Rules } from "./core/filters";
import type { Resend } from "./core/threads";
import type { JsonStore } from "./state";

interface AppRule { id: string; type: FilterRule["type"]; value: string; by: "user" | "agent" }
interface AppFilters { next: number; rules: AppRule[]; resend: Partial<Resend> }
const empty = (): AppFilters => ({ next: 1, rules: [], resend: {} });
const FILE = "filters.json";
/** More than anyone writes by hand: a bound for an agent that keeps adding. */
const MAX_APP_RULES = 200;

export type Loaded = { config: Config; errors: string[]; filters: FilterRule[] };

/** `everywhere` gives the config rules that are in force in every project: the global file and the plugin options. */
export function makeFilters(store: JsonStore, load: (dir: string | undefined) => Loaded, everywhere: () => FilterRule[] = () => []) {
  const app = () => store.read<AppFilters>(FILE, empty());
  const change = (f: (state: AppFilters) => unknown) => store.update<AppFilters>(FILE, empty, f);
  const appRules = (): FilterRule[] => app().rules.map((r) => ({ ...r, source: "app" }));
  const list = (dir: string | undefined) => [...load(dir).filters, ...appRules()];
  /** Every file is read again for each judgement, so a change applies at once; compiling is kept while the rules stay the same. */
  let compiled: { key: string; rules: Rules } | undefined;
  const rules = (dir: string | undefined): Rules => {
    const all = list(dir);
    const key = JSON.stringify(all);
    if (compiled?.key !== key) compiled = { key, rules: compileRules(all) };
    return compiled.rules;
  };
  const resend = (dir: string | undefined): Resend => ({ ...load(dir).config.resend, ...app().resend }); // what was set in the app wins

  return {
    list, rules, resend,
    errors: (dir: string | undefined) => rules(dir).errors,
    /** Adds an app rule. The same rule twice is one rule; when the user adds one the agent made, it becomes the user's, so the agent cannot remove it. */
    add(type: string, value: unknown, by: "user" | "agent"): { rule: FilterRule; added: boolean } {
      const norm = normalizeRule(type, value);
      if ("error" in norm) throw new Error(norm.error);
      let result: { rule: AppRule; added: boolean } | undefined;
      change((s) => {
        const same = s.rules.find((r) => r.type === norm.type && r.value === norm.value);
        if (same) {
          const claimed = by === "user" && same.by === "agent";
          if (claimed) same.by = "user";
          result = { rule: same, added: false };
          return claimed;
        }
        if (s.rules.length >= MAX_APP_RULES) throw new Error(`there are already ${MAX_APP_RULES} rules; remove some first`);
        const rule = { id: `a${s.next++}`, ...norm, by };
        s.rules.push(rule);
        result = { rule, added: true };
        return true;
      });
      return { rule: { ...result!.rule, source: "app" }, added: result!.added };
    },
    /**
     * The global config file or the plugin options already mute this in every project, so the settings need no app rule beside it.
     * A project's config file does not count (an app rule applies to the other projects too), nor when there is an app rule, which the user may claim.
     */
    mutedEverywhere(type: string, value: unknown): boolean {
      const norm = normalizeRule(type, value);
      if ("error" in norm) return false;
      const same = (r: { type: string; value: string }) => r.type === norm.type && r.value === norm.value;
      return !app().rules.some(same) && everywhere().some(same);
    },
    /** Removes an app rule. The agent may remove only what it added; config-file rules are changed in their file. */
    remove(id: string, by: "user" | "agent", dir?: string): FilterRule {
      let removed: AppRule | undefined;
      change((s) => {
        const i = s.rules.findIndex((r) => r.id === id);
        if (i < 0) return false;
        if (by === "agent" && s.rules[i]!.by !== "agent") throw new Error(`rule ${id} was added by the user, so only the user can remove it (/autofix unmute ${id})`);
        [removed] = s.rules.splice(i, 1);
        return true;
      });
      if (removed) return { ...removed, source: "app" };
      const fromFile = load(dir).filters.find((r) => r.id === id);
      if (fromFile) throw new Error(`rule ${id} (${ruleLabel(fromFile)}) comes from the ${fromFile.source === "options" ? "plugin options" : `${fromFile.source} config file`}: change it there`);
      throw new Error(`no filter rule ${id} (see /autofix filter)`);
    },
    /**
     * Brings back an app rule that was removed, as it was: same id (so its catch history is kept) and same author. For the user only: no tool reaches it.
     * A rule that is malformed, or whose id is in use, is refused. When the same type and value is a rule again by now, nothing changes.
     */
    restore(input: unknown) {
      const { id, type, value, by } = (input ?? {}) as Partial<AppRule>;
      const n = typeof id === "string" ? /^a([1-9]\d{0,14})$/.exec(id)?.[1] : undefined;
      const norm = RULE_TYPES.includes(type as AppRule["type"]) ? normalizeRule(type!, value) : undefined;
      if (!n || (by !== "user" && by !== "agent") || !norm || "error" in norm || norm.value !== value) throw new Error("not a rule that can be restored");
      change((s) => {
        if (s.rules.some((r) => r.id === id)) throw new Error(`rule id ${id} is in use`);
        if (Number(n) >= s.next) throw new Error("not a rule that can be restored"); // an id that was never given out
        if (s.rules.some((r) => r.type === norm.type && r.value === norm.value)) return false;
        if (s.rules.length >= MAX_APP_RULES) throw new Error(`there are already ${MAX_APP_RULES} rules; remove some first`);
        // back in its old place: app rules are kept in the order they were made
        const later = s.rules.findIndex((r) => Number(r.id.slice(1)) > Number(n));
        s.rules.splice(later < 0 ? s.rules.length : later, 0, { id: id!, ...norm, by });
        return true;
      });
    },
    /** For the user only: no tool reaches it. */
    setResend(key: keyof Resend, on: boolean) { change((s) => { s.resend[key] = on; }); },
  };
}
export type Filters = ReturnType<typeof makeFilters>;
