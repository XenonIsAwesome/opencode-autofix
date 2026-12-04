// Glue: config + git + credentials + GitLab provider -> the core's Resolver and persistence.
import { join } from "node:path";
import { toHostMap, type Config } from "./config";
import type { Resolved } from "./core/controller";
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
    if (!cred) return { ok: false, status: "not-authenticated", detail: `no credentials for ${host}. Run /autofix login ${host}` };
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
      if (!repo) return { ok: false, status: "unmapped", detail: `project ${mapped.projectPath} not found on ${host} (or no access). Web address used: ${mapped.baseUrl}${parsed.scheme === "ssh" ? " (assumed from the ssh remote)" : ""}. If that is wrong (another web host, or an instance under a sub-path), set it under "hosts" with baseUrl${parsed.scheme === "ssh" ? " and sshAliases" : ""}` };
      return { ok: true, provider, repo, branch: git.branch, branchKey: `${git.root}|${git.branch}`, mrKey: (n) => `${host}/${mapped.projectPath}!${n}`, hostNote: parsed.scheme === "ssh" && !settings?.baseUrl ? `${mapped.baseUrl} (assumed from the ssh remote)` : mapped.baseUrl };
    } catch (e: any) {
      const status = e?.status === 401 ? "auth-expired" : "offline"; // only a 401 is an expired login; a 403 is a refusal
      return { ok: false, status, detail: String(e?.message ?? e), error: e };
    }
  };
}

/** The project path of the repository in `dir` as the forge knows it (from the git remote and the host mapping), or undefined. */
export async function projectPathFor(dir: string, cfg: Config, exec: Exec): Promise<string | undefined> {
  const git = await gitContext(dir, exec);
  const parsed = git?.remoteUrl ? parseRemote(git.remoteUrl) : undefined;
  return parsed ? mapRemote(parsed, toHostMap(cfg)).projectPath : undefined;
}

export function makePersist(store: JsonStore) {
  return {
    hasToggle: (s: string, b: string) => `${s}|${b}` in store.read<Record<string, boolean>>("toggles.json", {}),
    getToggle: (s: string, b: string) => !!store.read<Record<string, boolean>>("toggles.json", {})[`${s}|${b}`],
    setToggle: (s: string, b: string, on: boolean) => { const t = store.read<Record<string, boolean>>("toggles.json", {}); t[`${s}|${b}`] = on; store.write("toggles.json", t); },
    getMr: (k: string) => { const m = store.read<any>(`mr-${safeKey(k)}.json`, null); return m ?? { handled: [], failures: { count: 0 }, hadFailure: false }; },
    setMr: (k: string, v: any) => store.write(`mr-${safeKey(k)}.json`, v),
    getExtras: (sid: string) => store.read<Record<string, { path: string; number: number }[]>>("extras.json", {})[sid] ?? [],
    setExtras: (sid: string, extras: { path: string; number: number }[]) => { const all = store.read<Record<string, { path: string; number: number }[]>>("extras.json", {}); if (extras.length) all[sid] = extras; else delete all[sid]; store.write("extras.json", all); },
  };
}
export const makeLock = (dir: string) => {
  const locks = new Map<string, Lock>();
  const get = (k: string) => locks.get(k) ?? (locks.set(k, new Lock(join(dir, `lock-${safeKey(k)}.json`))), locks.get(k)!);
  return { acquire: (k: string) => get(k).acquire(), release: (k: string) => get(k).release() };
};
