// File-backed state (spec sections 7 and 10). Never holds tokens. Atomic writes, 0600 files in a 0700 directory.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, unlinkSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

export function stateDir(env = process.env): string {
  const base = env.XDG_STATE_HOME || join(env.HOME || "/tmp", ".local", "state");
  return join(base, "opencode-autofix");
}
export const safeKey = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);

/**
 * Runs `f` while this process is the only one touching `path` (plugin instances of one process run one after the other anyway: `f` is synchronous).
 * A holder that died leaves its marker behind: it is broken after `staleMs`.
 */
export function withMutex<T>(path: string, f: () => T, staleMs = 5_000): T {
  const mx = `${path}.mx`;
  const t0 = Date.now();
  let held = false;
  while (!held) {
    try { writeFileSync(mx, String(process.pid), { flag: "wx", mode: 0o600 }); held = true; }
    catch {
      try { if (Date.now() - statSync(mx).mtimeMs > staleMs) unlinkSync(mx); } catch { /* released meanwhile */ }
      if (Date.now() - t0 > 2 * staleMs) throw new Error(`could not get the state lock ${mx}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { return f(); } finally { try { unlinkSync(mx); } catch { /* broken as stale */ } }
}

export class JsonStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* best effort */ }
  }
  read<T>(name: string, fallback: T): T {
    try { return JSON.parse(readFileSync(join(this.dir, name), "utf8")) as T; } catch { return fallback; }
  }
  /** Read, change and write as one step, so concurrent writers never undo each other. `f` changes the value in place; returning `false` writes nothing. */
  update<T>(name: string, fallback: () => T, f: (value: T) => unknown): T {
    return withMutex(join(this.dir, name), () => {
      const value = this.read<T>(name, fallback());
      if (f(value) !== false) this.write(name, value);
      return value;
    });
  }
  write(name: string, value: unknown) {
    const tmp = join(this.dir, `.${name}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(tmp, join(this.dir, name));
  }
}

/**
 * Cross-process lock with a heartbeat (spec section 7). The holder is an owner, not a process: several plugin instances live in one opencode
 * process and only one of them may watch a merge request.
 */
export class Lock {
  private timer?: ReturnType<typeof setInterval>;
  private owner: string;
  /** The heartbeat runs on its own timer while the lock is held, so a long poll interval or backoff never makes a live holder look dead. */
  constructor(private path: string, private staleMs = 30_000, private pid = process.pid, private now = () => Date.now(), private heartbeatMs = 10_000, owner?: string) { this.owner = owner ?? String(pid); }
  private current(): { pid: number; owner: string; beat: number } | undefined {
    try { const c = JSON.parse(readFileSync(this.path, "utf8")); return { pid: c.pid, owner: c.owner ?? String(c.pid), beat: c.beat }; } catch { return undefined; }
  }
  /** Returns true if this owner holds the lock after the call. `take` moves it here from a live holder (the user switched autofix on here). */
  acquire(take = false): boolean {
    const got = withMutex(this.path, () => {
      const cur = this.current(); // unreadable or missing: free
      if (!take && cur && cur.owner !== this.owner && this.now() - cur.beat < this.staleMs) return false;
      this.write();
      return true;
    });
    if (got && !this.timer && this.heartbeatMs > 0) { this.timer = setInterval(() => { try { this.beat(); } catch { /* disk problem: the next beat retries */ } }, this.heartbeatMs); this.timer.unref?.(); }
    if (!got) this.stopBeat();
    return got;
  }
  private write() { writeFileSync(this.path, JSON.stringify({ pid: this.pid, owner: this.owner, beat: this.now() }), { mode: 0o600 }); }
  private stopBeat() { if (this.timer) { clearInterval(this.timer); this.timer = undefined; } }
  /** Keep the lock alive, only while it is still ours: a lock that was taken over is left alone. */
  beat() {
    withMutex(this.path, () => {
      const cur = this.current();
      if (cur && cur.owner !== this.owner) { this.stopBeat(); return; }
      this.write();
    });
  }
  holder(): number | undefined { const c = this.current(); return c && this.now() - c.beat < this.staleMs ? c.pid : undefined; }
  release() {
    this.stopBeat();
    try { withMutex(this.path, () => { if (this.current()?.owner === this.owner) unlinkSync(this.path); }); } catch { /* gone */ }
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
