// File-backed state (spec sections 7 and 10). Never holds tokens. Atomic writes, 0600 files in a 0700 directory.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, unlinkSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

export function stateDir(env = process.env): string {
  const base = env.XDG_STATE_HOME || join(env.HOME || "/tmp", ".local", "state");
  return join(base, "opencode-autofix");
}
export const safeKey = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);

export class JsonStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  }
  read<T>(name: string, fallback: T): T {
    try { return JSON.parse(readFileSync(join(this.dir, name), "utf8")) as T; } catch { return fallback; }
  }
  write(name: string, value: unknown) {
    const tmp = join(this.dir, `.${name}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(tmp, join(this.dir, name));
  }
}

export interface MrState {
  headSha?: string;
  mrState?: string;
  handledEvents: string[];
  handledPipelines: Record<string, string>;
  failures: { fingerprint?: string; count: number };
  lastEventAt?: number;
}
export const emptyMrState = (): MrState => ({ handledEvents: [], handledPipelines: {}, failures: { count: 0 } });

/** Cross-process lock with a heartbeat (spec section 7). */
export class Lock {
  private timer?: ReturnType<typeof setInterval>;
  /** The heartbeat runs on its own timer while the lock is held, so a long poll interval or backoff never makes a live holder look dead. */
  constructor(private path: string, private staleMs = 30_000, private pid = process.pid, private now = () => Date.now(), private heartbeatMs = 10_000) {}
  /** Returns true if this process holds the lock after the call. */
  acquire(): boolean {
    try {
      if (existsSync(this.path)) {
        const cur = JSON.parse(readFileSync(this.path, "utf8"));
        if (cur.pid !== this.pid && this.now() - cur.beat < this.staleMs) return false;
      }
    } catch { /* unreadable lock file: treat as free */ }
    this.beat();
    if (!this.timer && this.heartbeatMs > 0) { this.timer = setInterval(() => { try { this.beat(); } catch { /* disk problem: the next beat retries */ } }, this.heartbeatMs); this.timer.unref?.(); }
    return true;
  }
  beat() { writeFileSync(this.path, JSON.stringify({ pid: this.pid, beat: this.now() }), { mode: 0o600 }); }
  holder(): number | undefined { try { const c = JSON.parse(readFileSync(this.path, "utf8")); return this.now() - c.beat < this.staleMs ? c.pid : undefined; } catch { return undefined; } }
  release() {
    if (this.timer) { clearInterval(this.timer); this.timer = undefined; }
    try { const c = JSON.parse(readFileSync(this.path, "utf8")); if (c.pid === this.pid) unlinkSync(this.path); } catch { /* gone */ }
  }
}

/** Rotating log, token-free by construction: callers pass already-redacted text. */
export class RotatingLog {
  constructor(private file: string, private maxBytes = 512 * 1024, private debug = !!process.env.OPENCODE_AUTOFIX_DEBUG) {}
  write(level: "debug" | "info" | "warn" | "error", msg: string) {
    if (level === "debug" && !this.debug) return;
    try {
      if (existsSync(this.file) && statSync(this.file).size > this.maxBytes) renameSync(this.file, this.file + ".1");
      writeFileSync(this.file, `${new Date().toISOString()} ${level} ${msg}\n`, { flag: "a", mode: 0o600 });
    } catch { /* logging must never throw */ }
  }
}
export const listFiles = (dir: string) => { try { return readdirSync(dir); } catch { return []; } };
