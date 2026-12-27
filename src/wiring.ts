// Glue: config + git + credentials + GitLab provider -> the core's Resolver and persistence.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { toHostMap, type Config } from "./config";
import type { Author, Claim, MutedEvent, MutedLog, PersistedMr, Resolved, SavedMr } from "./core/controller";
import { mapRemote, parseRemote } from "./core/remote";
import { gitContext, type Exec } from "./git";
import { resolveCredential, TokenStore } from "./auth/credentials";
import { refreshStored } from "./auth/service";
import { GitLabProvider } from "./gitlab/provider";
import { Http } from "./http";
import { JsonStore, Lock, safeKey } from "./state";

export interface WiringDeps { getConfig: () => Config; exec: Exec; env: Record<string, string | undefined>; store: JsonStore; tokens: TokenStore; log: (l: "debug" | "info" | "warn" | "error", m: string) => void }

export function makeResolver(d: WiringDeps) {
  const providers = new Map<string, GitLabProvider>();
  return async (dir: string): Promise<Resolved> => {
    const git = await gitContext(dir, d.exec);
    if (!git) return { ok: false, status: "no-git", detail: "not inside a git repository" };
    if (!git.branch) return { ok: false, status: "no-mr", detail: "detached HEAD has no merge request" };
    if (!git.remoteUrl) return { ok: false, status: "unmapped", detail: "the branch has no usable git remote" };
    const parsed = parseRemote(git.remoteUrl);
    if (!parsed) return { ok: false, status: "unmapped", detail: `cannot parse remote URL` };
    const cfg = d.getConfig();
    const mapped = mapRemote(parsed, toHostMap(cfg));
    const host = new URL(mapped.baseUrl).host.toLowerCase();
    const settings = cfg.hosts[host] ?? Object.values(cfg.hosts).find((h) => h.baseUrl && new URL(h.baseUrl).host.toLowerCase() === host);
    const cred = await resolveCredential(host, settings, { env: d.env, exec: d.exec, store: d.tokens });
    if (!cred) return { ok: false, host, status: "not-authenticated", detail: `no credentials for ${host}. Run /autofix login ${host}` };
    let provider = providers.get(`${host}|${cred.token.slice(-6)}`);
    if (!provider) {
      let token = cred.token;
      const http = new Http({
        baseUrl: mapped.baseUrl, getToken: async () => token,
        // On 401 re-ask the credential source once (glab refreshes its own OAuth tokens).
        refresh: async () => {
          if (cred.method === "oauth") { try { const t = await refreshStored(host, { env: d.env, exec: d.exec, store: d.tokens, getConfig: d.getConfig }); if (t) { token = t; return t; } } catch { /* fall through: re-ask the sources */ } }
          const c = await resolveCredential(host, settings, { env: d.env, exec: d.exec, store: d.tokens }); if (c) token = c.token; return token;
        },
        caFile: settings?.caFile ?? d.env.NODE_EXTRA_CA_CERTS, insecureSkipTlsVerify: settings?.insecureSkipTlsVerify,
        log: (l, m) => d.log(l, m),
      });
      provider = new GitLabProvider(http, mapped.baseUrl);
      providers.set(`${host}|${cred.token.slice(-6)}`, provider);
    }
    try {
      const repo = await provider.findRepo(mapped.projectPath);
      if (!repo) return { ok: false, host, status: "unmapped", detail: `project ${mapped.projectPath} not found on ${host} (or no access). Web address used: ${mapped.baseUrl}${parsed.scheme === "ssh" ? " (assumed from the ssh remote)" : ""}. If that is wrong (another web host, or an instance under a sub-path), set it under "hosts" with baseUrl${parsed.scheme === "ssh" ? " and sshAliases" : ""}` };
      return { ok: true, provider, repo, branch: git.branch, branchKey: `${git.root}|${git.branch}`, mrKey: (n) => `${host}/${mapped.projectPath}!${n}`, hostNote: parsed.scheme === "ssh" && !settings?.baseUrl ? `${mapped.baseUrl} (assumed from the ssh remote)` : mapped.baseUrl };
    } catch (e: any) {
      const status = e?.status === 401 ? "auth-expired" : "offline"; // only a 401 is an expired login; a 403 is a refusal
      return { ok: false, host, status, detail: String(e?.message ?? e), error: e };
    }
  };
}

/** The project path of the repository in `dir` as the forge knows it (from the git remote and the host mapping), or undefined. */
export async function projectPathFor(dir: string, cfg: Config, exec: Exec): Promise<string | undefined> {
  const git = await gitContext(dir, exec);
  const parsed = git?.remoteUrl ? parseRemote(git.remoteUrl) : undefined;
  return parsed ? mapRemote(parsed, toHostMap(cfg)).projectPath : undefined;
}

const emptyMr = (): PersistedMr => ({ handled: [], failures: { count: 0 }, hadFailure: false });
const noObject = () => ({});
/** Entries of `handled` kept per merge request. Threads are remembered by themselves, so this holds only pipelines, conflicts and notices. */
const HANDLED_MAX = 2000;
const mergeHandled = (a: string[], b: string[]) => [...new Set([...a, ...b])].slice(-HANDLED_MAX);
export const MUTED_KEPT = 50;
const AUTHORS_KEPT = 30;

/**
 * Everything remembered between restarts, shared by every plugin instance and process. Each change is one locked read-change-write, so no
 * writer undoes what another saved meanwhile.
 */
export function makePersist(store: JsonStore) {
  const mrFile = (k: string) => `mr-${safeKey(k)}.json`;
  const getMr = (k: string): PersistedMr => store.read<PersistedMr>(mrFile(k), emptyMr());
  const updateMr = (k: string, f: (st: PersistedMr) => void): PersistedMr => store.update<PersistedMr>(mrFile(k), emptyMr, (st) => { f(st); st.handled = st.handled.slice(-HANDLED_MAX); });
  type Extras = Record<string, SavedMr[]>;
  type Claims = Record<string, Claim>;
  return {
    hasToggle: (s: string, b: string) => `${s}|${b}` in store.read<Record<string, boolean>>("toggles.json", {}),
    getToggle: (s: string, b: string) => !!store.read<Record<string, boolean>>("toggles.json", {})[`${s}|${b}`],
    setToggle: (s: string, b: string, on: boolean) => { store.update<Record<string, boolean>>("toggles.json", noObject, (t) => { if (t[`${s}|${b}`] === on) return false; t[`${s}|${b}`] = on; return true; }); },
    getMr,
    /** Saving a whole state: handled ids are added to what is there, never replaced by an older copy. */
    setMr: (k: string, v: PersistedMr) => { updateMr(k, (st) => { const handled = mergeHandled(st.handled, v.handled); Object.assign(st, v, { handled }); }); },
    updateMr,
    getExtras: (sid: string) => store.read<Extras>("extras.json", {})[sid] ?? [],
    setExtras: (sid: string, extras: SavedMr[]) => { store.update<Extras>("extras.json", noObject, (all) => { if (extras.length) all[sid] = extras; else delete all[sid]; }); },
    /**
     * Which session watches a merge request. `take` (autofix was switched on for it) makes `claim` the watcher whoever had it; otherwise it is
     * only written when nobody has it. Returns who had it before.
     */
    claim: (k: string, claim: Claim, take: boolean): Claim | undefined => {
      let prev: Claim | undefined;
      store.update<Claims>("claims.json", noObject, (all) => {
        prev = all[k];
        if (!take && prev) return false;
        all[k] = claim;
        return true;
      });
      return prev;
    },
    getClaim: (k: string) => store.read<Claims>("claims.json", {})[k],
    /** Give up a claim of this session (of every merge request without a key). */
    releaseClaim: (session: string, k?: string) => { store.update<Claims>("claims.json", noObject, (all) => {
      const mine = Object.keys(all).filter((key) => (k === undefined || key === k) && all[key]!.session === session);
      for (const key of mine) delete all[key];
      return mine.length > 0;
    }); },
    /** True the first time a cause is reported, false until it is forgotten again. */
    once: (key: string): boolean => {
      let first = false;
      store.update<Record<string, number>>("notices.json", noObject, (all) => { if (key in all) return false; all[key] = Date.now(); first = true; return true; });
      return first;
    },
    /** The cause cleared: everything reported under this prefix may be reported again. */
    forget: (prefix: string) => {
      if (!Object.keys(store.read<Record<string, number>>("notices.json", {})).some((k) => k.startsWith(prefix))) return;
      store.update<Record<string, number>>("notices.json", noObject, (all) => { for (const k of Object.keys(all)) if (k.startsWith(prefix)) delete all[k]; });
    },
    addMuted: (items: MutedEvent[]) => { store.update<MutedLog>("muted.json", () => ({ total: 0, items: [] }), (log) => { log.total += items.length; log.items = [...log.items, ...items].slice(-MUTED_KEPT); }); },
    muted: () => store.read<MutedLog>("muted.json", { total: 0, items: [] }),
    noteAuthors: (authors: { username: string; bot: boolean }[]) => {
      const known = store.read<Author[]>("authors.json", []);
      if (authors.every((a) => known.some((k) => k.username === a.username && k.bot === a.bot))) return;
      store.update<Author[]>("authors.json", () => [], (list) => {
        for (const a of authors) { const i = list.findIndex((k) => k.username === a.username); if (i >= 0) list.splice(i, 1); list.unshift(a); }
        list.length = Math.min(list.length, AUTHORS_KEPT);
      });
    },
    authors: () => store.read<Author[]>("authors.json", []),
  };
}
export const makeLock = (dir: string) => {
  const locks = new Map<string, Lock>();
  const owner = `${process.pid}-${randomUUID()}`; // one per plugin instance: instances of one process must not share a lock
  const get = (k: string) => locks.get(k) ?? (locks.set(k, new Lock(join(dir, `lock-${safeKey(k)}.json`), 30_000, process.pid, () => Date.now(), 10_000, owner)), locks.get(k)!);
  return { acquire: (k: string, take?: boolean) => get(k).acquire(take), release: (k: string) => get(k).release() };
};
