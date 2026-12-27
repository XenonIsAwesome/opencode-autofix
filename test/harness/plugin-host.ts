// The real server plugin (src/host/opencode.ts) on a fake opencode host and the fake GitLab. It behaves like opencode 2.x as observed on 2.6.7:
// one plugin instance per project directory, all in one process; every instance receives the events of every session; a command goes only to
// the instance of the session's own directory.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlugin } from "../../src/host/opencode";
import { newWorld, startFakeGitLab } from "./fake-gitlab";

export interface Message { sessionID: string; text: string; description: string; wakes: boolean }
export interface Instance { dir: string; command(sessionID: string, text: string): Promise<void>; tool(name: string, sessionID: string, args?: unknown): Promise<string>; rpc: Record<string, (input: any) => Promise<any>>; emit(type: string, sessionID: string): void; dispose(): void }

export function startWorld() {
  const root = mkdtempSync(join(tmpdir(), "host-"));
  const gitlab = newWorld();
  const server = startFakeGitLab(gitlab);
  const saved = { ...process.env };
  Object.assign(process.env, { XDG_STATE_HOME: join(root, "state"), XDG_DATA_HOME: join(root, "data"), XDG_CONFIG_HOME: join(root, "config"), OPENCODE_AUTOFIX_GITLAB_TOKEN: "glpat-testtoken123456" });
  const messages: Message[] = [];
  const sessions = new Map<string, string>(); // id -> directory
  const instances: Instance[] = [];
  const listeners = new Set<(e: unknown) => void>();

  const project = (name: string) => {
    const dir = join(root, name);
    mkdirSync(join(dir, ".opencode"), { recursive: true });
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q", "-b", "feat"); git("-c", "user.email=a@b", "-c", "user.name=n", "commit", "-qm", "init", "--allow-empty"); git("remote", "add", "origin", `${server.url}/g/p.git`);
    return dir;
  };

  /** Loads one plugin instance for a project directory, as opencode does when that directory is first used. */
  const load = async (dir: string, plugin = createPlugin()): Promise<Instance> => {
    let commands: any; const tools = new Map<string, any>(); let rpc: any = {};
    const queue: unknown[] = []; let wake: (() => void) | undefined;
    const listen = (e: unknown) => { queue.push(e); wake?.(); };
    listeners.add(listen);
    const ctx = {
      location: { directory: dir }, options: {},
      session: {
        synthetic: async (m: any) => { messages.push({ sessionID: m.sessionID, text: m.text, description: m.description, wakes: m.resume !== false }); },
        get: async ({ sessionID }: any) => { const d = sessions.get(sessionID); if (!d) throw new Error("not found"); return { id: sessionID, location: { directory: d } }; },
      },
      event: { subscribe: ({ signal }: { signal: AbortSignal }) => (async function* () {
        while (!signal.aborted) {
          if (queue.length) yield queue.shift();
          else await new Promise<void>((r) => { wake = r; signal.addEventListener("abort", () => r(), { once: true }); });
        }
      })() },
      command: { transform: (f: any) => f({ add: (c: any) => { commands = c; } }) },
      tool: { transform: (f: any) => f({ add: (t: any) => tools.set(t.name, t) }) },
      rpc: { register: async (_def: unknown, handlers: any) => { rpc = handlers; return { events: { emit: async () => {} } }; } },
    };
    const stop = await plugin.setup(ctx);
    const inst: Instance = {
      dir, rpc,
      command: (sessionID, text) => commands.execute({ sessionID, prompt: { text } }),
      tool: async (name, sessionID, args = {}) => (await tools.get(name).execute(args, { sessionID })).content,
      emit: (type, sessionID) => listen({ type, data: { sessionID } }),
      dispose: () => { listeners.delete(listen); stop(); },
    };
    instances.push(inst);
    return inst;
  };
  const session = (id: string, dir: string) => { sessions.set(id, dir); return id; };
  /** An event of the host: every loaded instance gets it, whatever directory its session is in. */
  const broadcast = async (type: string, sessionID: string) => { for (const l of listeners) l({ type, data: { sessionID } }); await settle(); };
  /** Lets background work (restores, polls, deliveries) finish: nothing new for a while. */
  const settle = async (quiet = 150) => { let n = -1; let c = -1; while (n !== messages.length || c !== gitlab.calls.length) { n = messages.length; c = gitlab.calls.length; await new Promise((r) => setTimeout(r, quiet)); } };

  const stop = () => {
    for (const i of instances.splice(0)) i.dispose();
    server.stop();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    rmSync(root, { recursive: true, force: true });
  };
  return {
    root, url: server.url, gitlab, messages, project, load, session, broadcast, settle, stop,
    /** The session is gone from opencode (deleted while it was not running). */
    forgetSession: (id: string) => { sessions.delete(id); },
    /** Restarts opencode: every instance is unloaded; the state on disk stays. */
    restart: () => { for (const i of instances.splice(0)) i.dispose(); messages.length = 0; },
    /** What woke the agent, and the `[autofix]` notices. */
    delivered: () => messages.filter((m) => m.wakes),
    notices: () => messages.filter((m) => m.text.startsWith("[autofix]")),
    write: (name: string, value: unknown) => { mkdirSync(join(root, "state", "opencode-autofix"), { recursive: true }); writeFileSync(join(root, "state", "opencode-autofix", name), JSON.stringify(value)); },
  };
}
export type World = ReturnType<typeof startWorld>;
