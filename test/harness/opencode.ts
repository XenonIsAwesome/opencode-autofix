// Runs a real opencode server (any installed version) with the plugin bundle, an isolated HOME and a mock provider.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Rig { dir: string; repo: string; home: string; url: string; auth: string; proc: ChildProcess; stateLog: () => string; api: (m: string, path: string, body?: unknown) => Promise<any>; stop: () => Promise<void> }

const sh = (cwd: string, ...a: string[]) => new Promise<void>((r) => spawn("git", a, { cwd }).on("close", () => r()));

export async function startRig(o: { bin: string; bundle?: string; install?: (repo: string) => void; repoDir?: string; token?: string; gitlabUrl: string; mockUrl: string; port: number; extraEnv?: Record<string, string> }): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), "rig-"));
  const repo = o.repoDir ?? join(dir, "repo"); const home = join(dir, "home");
  mkdirSync(join(repo, ".opencode", "plugins"), { recursive: true }); mkdirSync(home, { recursive: true });
  if (o.bundle) cpSync(o.bundle, join(repo, ".opencode", "plugins", "opencode-autofix.js"));
  o.install?.(repo);
  writeFileSync(join(repo, "opencode.json"), JSON.stringify({ model: "mock/mock-1", providers: { mock: { name: "Mock", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: o.mockUrl, apiKey: "x" }, models: { "mock-1": { name: "mock-1" } } } } }));
  if (!o.repoDir) {
  await sh(repo, "init", "-q", "-b", "feat"); await sh(repo, "config", "user.email", "a@b"); await sh(repo, "config", "user.name", "n");
  writeFileSync(join(repo, "README.md"), "x"); await sh(repo, "add", "."); await sh(repo, "commit", "-qm", "init");
  await sh(repo, "remote", "add", "origin", `${o.gitlabUrl}/g/p.git`);
  }
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), XDG_STATE_HOME: join(home, ".local/state"), XDG_CACHE_HOME: join(home, ".cache"), OPENCODE_AUTOFIX_GITLAB_TOKEN: o.token ?? "glpat-testtoken123456", OPENCODE_AUTOFIX_DEBUG: "1", ...o.extraEnv };
  const proc = spawn(o.bin, ["serve", "--port", String(o.port)], { cwd: repo, env });
  let out = ""; proc.stdout!.on("data", (d) => (out += d)); proc.stderr!.on("data", (d) => (out += d));
  const t0 = Date.now(); let pw = "";
  while (!pw) { const m = /server password (\S+)/.exec(out); if (m) pw = m[1]; else if (Date.now() - t0 > 30_000) throw new Error("opencode did not start: " + out.slice(-500)); else await new Promise((r) => setTimeout(r, 200)); }
  const url = `http://127.0.0.1:${o.port}`; const auth = "Basic " + Buffer.from(`opencode:${pw}`).toString("base64");
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(url + path, { method, headers: { authorization: auth, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); try { return JSON.parse(t); } catch { return t; }
  };
  return {
    dir, repo, home, url, auth, proc, api,
    stateLog: () => { const f = join(home, ".local/state/opencode-autofix/autofix.log"); return existsSync(f) ? readFileSync(f, "utf8") : ""; },
    stop: async () => { proc.kill("SIGTERM"); await new Promise((r) => setTimeout(r, 300)); proc.kill("SIGKILL"); },
  };
}
export const waitFor = async (what: string, f: () => boolean | Promise<boolean>, ms = 30_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`timeout waiting for ${what}`); };
