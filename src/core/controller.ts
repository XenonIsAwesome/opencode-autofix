// The core: watches one change request per enabled session, queues events until the session is idle,
// delivers one coalesced message, and exposes the agent tools. No opencode or GitLab types here.
import { HttpError } from "../http";
import { AttemptCounter, fingerprint } from "./attempts";
import { buildEvents, withMarker, type Snapshot } from "./detect";
import { EventQueue, type AutofixEvent } from "./events";
import type { ChangeRequest, ForgeProvider, Job, Pipeline, RepoRef } from "./provider";
import { DEFAULT_POLL, nextDelayMs, type PollConfig } from "./scheduler";
import { renderBatch } from "./templates";
import { ciDetail, deriveCi, mrPipeline, type CiDetail, type CiState, type MrEntry, type Summary } from "./view";

export type Status =
  | "off" | "no-git" | "unmapped" | "no-mr" | "mr-found" | "watching" | "working" | "needs-you"
  | "not-authenticated" | "auth-expired" | "offline" | "other-instance";

export interface Host {
  deliver(sessionId: string, messageId: string, text: string, description: string): Promise<void>;
  notify(sessionId: string, level: "info" | "success" | "warning" | "error", message: string): void;
  log(level: "debug" | "info" | "warn" | "error", msg: string): void;
}
export type Resolved =
  | { ok: true; provider: ForgeProvider; repo: RepoRef; branch: string; branchKey: string; mrKey: (n: number) => string; /** web address in use, for /autofix status */ hostNote?: string }
  | { ok: false; status: Status; detail: string; error?: unknown };
/** Per-MR state that survives a restart (spec section 7). Never contains tokens. */
export interface PersistedMr {
  handled: string[]; failures: { fingerprint?: string; count: number }; hadFailure: boolean; approved?: boolean; pipeline?: { id: number; status: string };
  /** last seen head commit, MR state, and the threads seen resolved */
  headSha?: string; mrState?: string; resolvedThreads?: string[];
}
export interface Deps {
  host: Host;
  resolve(dir: string): Promise<Resolved>;
  persist: {
    getToggle(sessionId: string, branchKey: string): boolean;
    setToggle(sessionId: string, branchKey: string, on: boolean): void;
    getMr(key: string): PersistedMr;
    setMr(key: string, v: PersistedMr): void;
    /** Merge requests the agent added to a session (besides the branch's own), as project path and number. Optional: without it they last until a restart. */
    getExtras?(sessionId: string): { path: string; number: number }[];
    setExtras?(sessionId: string, extras: { path: string; number: number }[]): void;
  };
  lock?: { acquire(key: string): boolean; release(key: string): void };
  poll?: PollConfig; maxAttempts?: number; logTailLines?: number;
  now?: () => number; autoStart?: boolean;
  /** Called (debounced by value) when what the sidebar shows for a session changed. */
  onChange?: (sessionId: string, summary: Summary) => void;
}

interface Sess {
  id: string; dir: string; enabled: boolean; status: Status; detail?: string;
  res?: Extract<Resolved, { ok: true }>; cr?: ChangeRequest; pinned?: number;
  queue: EventQueue; counter: AttemptCounter; idle: boolean; working: boolean;
  lastGate?: string; ticks: number; errors: number; retryAfter?: number;
  lastPollOk?: number; pipelineStatus?: string; pipelineId?: number; deliveryWarned?: boolean; lastEventAt: number; timer?: ReturnType<typeof setTimeout>;
  mrKey?: string; branchKey?: string; abort: AbortController; polling: boolean;
  /** Merge requests the agent added to this session, each watched like the branch's own (they share the session's idle/busy state). Only on the branch's unit. */
  extras: Sess[]; extrasRestored?: boolean; /** saved added MRs that are not back yet (not ended): kept in the saved list and retried */ unrestored?: { path: string; number: number }[]; retrying?: boolean; restoreNotified?: boolean; restoreTries?: Map<number, number>; /** numbers of added merge requests being set up right now (reserved before the first await) */ adding?: Set<number>; /** set on an added merge request: the session's own unit */ owner?: Sess; pinnedRepo?: RepoRef;
  jobs?: Job[]; jobsKey?: string; cid?: CiDetail;
  ci?: { state: CiState; label: string }; stats?: { sha: string; additions: number; deletions: number }; viewedAt?: number; lastEmit?: string;
}

/** Thrown while restoring a saved added MR that is merged or closed by now. */
class EndedError extends Error { constructor() { super("merge request ended"); } }
/** A refusal that retrying cannot change: the MR or project is gone, it is in another project, or the number is already taken. A saved entry that hits it is dropped. */
class PermanentError extends Error {}
/** Failed attempts after which a saved MR that still cannot be restored is given up on. */
const RESTORE_MAX_TRIES = 10;

/** A UI that asked for the summary within this window keeps view-only polling alive for a session whose autofix is off. */
const VIEW_TTL_MS = 120_000;

export class Controller {
  private s = new Map<string, Sess>();
  private d: Deps;
  constructor(deps: Deps) { this.d = { poll: DEFAULT_POLL, maxAttempts: 3, logTailLines: 200, now: Date.now, autoStart: true, ...deps }; }

  private sess(id: string): Sess {
    const s = this.s.get(id);
    if (!s) throw new Error(`unknown session ${id}`);
    return s;
  }
  /** After a restart: switch autofix back on for a session whose branch had it on (spec section 5). */
  async restore(id: string) {
    const s = this.sess(id);
    await this.restoreExtras(s);
    if (s.enabled) return;
    const res = await this.d.resolve(s.dir);
    if (res.ok && this.d.persist.getToggle(id, res.branchKey)) await this.enable(id);
  }
  /** Once per session (a second call must not re-add what is there). A saved MR that has ended meanwhile is not brought back and is dropped from the saved list. */
  private async restoreExtras(s: Sess) {
    if (s.extrasRestored) { await this.retryUnrestored(s); return; }
    const saved = this.d.persist.getExtras?.(s.id) ?? [];
    if (!saved.length) return;
    const res = await this.d.resolve(s.dir);
    if (!res.ok || s.extrasRestored) return; // not reachable now: the next call tries again
    s.extrasRestored = true;
    // The branch's own MR first: for a fork it lives in the upstream project, which is then a project an added MR may be in.
    if (!s.cr) await this.detect(s);
    s.unrestored = [...saved];
    await this.retryUnrestored(s, res);
  }
  /**
   * Bring back the saved added MRs that are not there yet: right after a restart, then on later restore/enable calls and every few polls.
   * One that ended meanwhile is dropped from the saved list; one that fails for another reason (network, 5xx) stays saved, is retried,
   * and the user is told once that it is missing.
   */
  private async retryUnrestored(s: Sess, known?: Resolved) {
    if (!s.unrestored?.length || s.retrying) return;
    s.retrying = true;
    try {
      const res = known ?? await this.d.resolve(s.dir);
      if (!res.ok) return;
      const done = new Set<number>(); const failed: string[] = []; const dropped: string[] = []; let changed = false;
      if (!s.restoreTries) s.restoreTries = new Map<number, number>();
      const tries = s.restoreTries;
      // Only a reachable forge that keeps refusing (401, 403, 410, 422; not 404, and not the transient 408 or 429) counts toward giving up; a network error, a 5xx or an outage is retried for as long as it lasts.
      const refused = (e: unknown) => { const c = (e as any)?.cause ?? e; return c instanceof HttpError && [401, 403, 410, 422].includes(c.status); };
      for (const x of [...s.unrestored]) {
        try {
          const repo = x.path === res.repo.path ? res.repo : await res.provider.findRepo(x.path);
          if (!repo) throw new PermanentError(`project ${x.path} not found`);
          await this.addUnit(s, res, repo, x.number, true); done.add(x.number);
        } catch (e) {
          if (e instanceof EndedError) { done.add(x.number); changed = true; }
          else if (e instanceof PermanentError || (refused(e) && tries.set(x.number, (tries.get(x.number) ?? 0) + 1).get(x.number)! >= RESTORE_MAX_TRIES)) {
            // gone, refused, already watched, or out of tries: stop retrying and forget it; say so unless the number is watched anyway
            done.add(x.number); changed = true; this.d.host.log("warn", `giving up restoring MR !${x.number}: ${e}`);
            if (!s.extras.some((u) => u.pinned === x.number)) dropped.push(`!${x.number}`);
          } else { failed.push(`!${x.number}`); this.d.host.log("warn", `restoring MR !${x.number} failed: ${e}`); }
        }
      }
      s.unrestored = s.unrestored.filter((x) => !done.has(x.number));
      if (changed) this.saveExtras(s);
      if (done.size) this.emit(s);
      if (dropped.length) this.d.host.notify(s.id, "warning", `Dropped the saved merge request${dropped.length > 1 ? "s" : ""} ${dropped.join(", ")}: not found any more, not in this project, or refused by the forge ${RESTORE_MAX_TRIES} times in a row.`);
      if (failed.length && !s.restoreNotified) { s.restoreNotified = true; this.d.host.notify(s.id, "warning", `Could not restore the saved merge request${failed.length > 1 ? "s" : ""} ${failed.join(", ")} yet; autofix keeps trying.`); }
    } finally { s.retrying = false; }
  }
  /** The live added MRs, plus the saved ones that could not be restored just now (so a failed restore never silently drops them). */
  private saveExtras(root: Sess) {
    const live = root.extras.map((x) => ({ path: x.pinnedRepo!.path, number: x.pinned! }));
    this.d.persist.setExtras?.(root.id, [...live, ...(root.unrestored ?? []).filter((u) => !live.some((l) => l.number === u.number))]);
  }
  dirOf(id: string): string { return this.sess(id).dir; }
  private newSess(id: string, dir: string): Sess {
    return { id, dir, enabled: false, status: "off", queue: new EventQueue(), counter: new AttemptCounter(this.d.maxAttempts), idle: true, working: false, ticks: 0, errors: 0, lastEventAt: 0, abort: new AbortController(), polling: false, extras: [] };
  }
  attach(id: string, dir: string) {
    if (this.s.has(id)) return;
    this.s.set(id, this.newSess(id, dir));
  }
  /** The session's own unit, and the units of the merge requests added to it. Idle/busy belongs to the session. */
  private root(s: Sess): Sess { return s.owner ?? s; }
  private units(s: Sess): Sess[] { const r = this.root(s); return [r, ...r.extras]; }
  private free(s: Sess): boolean { const r = this.root(s); return r.idle && !this.units(r).some((u) => u.working); }
  detach(id: string) { const s = this.s.get(id); if (!s) return; this.stop(s); this.s.delete(id); }
  /** Session deleted or archived: switch off. */
  async enable(id: string): Promise<Status> {
    const s = this.sess(id);
    s.enabled = true; s.abort = new AbortController();
    await this.detect(s);
    if (s.branchKey) this.d.persist.setToggle(id, s.branchKey, true);
    // A newer session takes over an MR that another session in this process is watching.
    if (s.mrKey) for (const o of this.s.values()) if (o !== s && o.enabled && o.mrKey === s.mrKey) { this.stop(o); o.enabled = false; o.status = "off"; this.d.host.notify(o.id, "warning", `Autofix for MR !${o.cr?.number} was taken over by another session.`); }
    this.d.host.notify(id, "info", `Autofix on${s.cr ? ` for MR !${s.cr.number}` : " (waiting for an MR)"}.`);
    void this.retryUnrestored(s).then(() => this.emit(s)).catch((e) => this.d.host.log("error", `restoring saved merge requests failed: ${e}`)); // a saved MR that was missing at restart; in the background, like the added MRs below
    // The added MRs start in parallel and do not hold the branch's own MR back: a slow or failing forge must not delay enabling the session.
    for (const x of s.extras) {
      x.enabled = true; x.abort = new AbortController();
      void this.detect(x).then(() => {
        if (!s.enabled || this.gone(x)) return;
        if (x.status === "other-instance") this.d.host.notify(s.id, "warning", `MR !${x.pinned} is watched by another instance of autofix, so it is not watched here.`);
      }).catch((e) => { this.d.host.log("error", `starting MR !${x.pinned} failed: ${e}`); x.errors++; })
        .finally(() => { if (s.enabled && !this.gone(x)) { if (this.d.autoStart) this.schedule(x, 0); this.emit(s); } }); // a failed start is retried by the poll
    }
    this.emit(s);
    if (this.d.autoStart) this.schedule(s, 0);
    return s.status;
  }
  disable(id: string, why?: string) {
    const s = this.sess(id);
    this.stop(s); s.enabled = false; s.status = "off";
    for (const x of s.extras) { x.enabled = false; x.status = "off"; }
    if (s.branchKey) this.d.persist.setToggle(id, s.branchKey, false);
    this.d.host.notify(id, "info", why ?? "Autofix off.");
    this.emit(s); for (const u of this.units(s)) this.ensureView(u);
  }
  private stop(s: Sess) {
    for (const x of s.extras) this.stop(x);
    if (s.timer) clearTimeout(s.timer); s.timer = undefined; s.abort.abort();
    if (s.mrKey) this.d.lock?.release(s.mrKey);
  }
  dispose() { for (const s of [...this.s.values()]) this.stop(s); this.s.clear(); }
  resume(id: string) { const s = this.sess(id); s.counter.resume(); if (s.status === "needs-you") s.status = "watching"; this.persistMr(s); }
  async pin(id: string, iid: number) { const s = this.sess(id); s.pinned = iid; s.lastGate = undefined; await this.detect(s); }

  /** The adapter reports session idle/busy from its host events. */
  setIdle(id: string, idle: boolean) {
    const s = this.s.get(id); if (!s) return;
    s.idle = idle;
    this.emit(s);
    if (!idle) return;
    // Clear every unit's busy flag first: a unit that flushes while a sibling still counts as working would see the session as busy.
    for (const u of this.units(s)) if (u.working) { u.working = false; if (u.status === "working") u.status = "watching"; }
    for (const u of this.units(s)) void this.flush(u);
  }

  // ---------- merge requests added by the agent ----------
  /** Start watching another merge request in this session (by number in this repository, or by address). Returns it for the tool's reply. */
  async track(id: string, ref: string | number): Promise<{ number: number; title: string; url: string; state: string }> {
    const root = this.sess(id);
    const res = await this.d.resolve(root.dir);
    if (!res.ok) throw new Error(`cannot reach the forge for this directory: ${res.detail}`);
    let repo: RepoRef = res.repo; let number: number;
    const text = String(ref).trim();
    if (/^!?\d+$/.test(text)) number = Number(text.replace("!", ""));
    else {
      // Only this project (or the fork's upstream) may be looked up at all: the provider checks the path before it asks the forge anything.
      if (!root.cr) await this.detect(root);
      const found = await res.provider.resolveChangeRequestUrl?.(text, [res.repo.path, ...(root.cr ? [root.cr.repo.path] : [])]);
      if (!found) throw new Error(`not a merge request number or an address of a merge request in this project: ${text.slice(0, 120)}`);
      repo = found.repo; number = found.number;
    }
    const unit = await this.addUnit(root, res, repo, number);
    this.saveExtras(root);
    this.emit(root);
    return { number, title: unit.cr!.title, url: unit.cr!.url, state: unit.cr!.state };
  }
  /** Stop watching a merge request that was added with track. The branch's own merge request cannot be removed. */
  untrack(id: string, number: number) {
    const root = this.sess(id);
    const i = root.extras.findIndex((x) => x.pinned === number);
    if (i < 0) {
      // A saved MR that is not restored yet can be removed too: drop it from the retry list and from what is saved.
      const k = root.unrestored?.findIndex((x) => x.number === number) ?? -1;
      if (k < 0) throw new Error(`MR !${number} is not one of the merge requests added to this session`);
      root.unrestored!.splice(k, 1); root.restoreTries?.delete(number);
      this.saveExtras(root); this.emit(root);
      return;
    }
    const [x] = root.extras.splice(i, 1); this.stop(x!); x!.enabled = false;
    this.saveExtras(root);
    this.emit(root);
  }
  /**
   * Only merge requests of this session's own project (or the upstream project of a fork) can be added: the agent's tools act with the user's
   * token, and a prompt-injected comment or log must not be able to point them at an unrelated project. A number identifies a merge request
   * in the session, so a number that is already taken is refused (tools and /autofix remove take only the number).
   */
  private async addUnit(root: Sess, res: Extract<Resolved, { ok: true }>, repo: RepoRef, number: number, restoring = false): Promise<Sess> {
    // The branch's own MR must be known before the duplicate check: otherwise its number passes and both units would watch it.
    if (!root.cr && !restoring) await this.detect(root);
    if (repo.path !== res.repo.path && repo.path !== root.cr?.repo.path) throw new PermanentError(`only merge requests of this project (${res.repo.path}) can be added, not ${repo.path}`);
    // Reserve the number before the first await: the agent may issue several add calls at once, and each must see the others.
    if (!root.adding) root.adding = new Set<number>();
    const adding = root.adding;
    if (adding.has(number)) throw new PermanentError(`MR !${number} is already being added to this session`);
    adding.add(number);
    try { return await this.addUnitReserved(root, res, repo, number, restoring); } finally { adding.delete(number); }
  }
  private async addUnitReserved(root: Sess, res: Extract<Resolved, { ok: true }>, repo: RepoRef, number: number, restoring: boolean): Promise<Sess> {
    const key = repo.path === res.repo.path ? res.mrKey(number) : `${repo.host}/${repo.path}!${number}`;
    if (this.units(root).some((u) => u.mrKey === key || u.pinned === number || u.cr?.number === number)) throw new PermanentError(`MR !${number} is already watched in this session (or another watched merge request has that number)`);
    for (const o of this.s.values()) if (o !== root && o.enabled && this.units(o).some((u) => u.mrKey === key)) throw new Error(`MR !${number} is watched by another session`);
    let cr: ChangeRequest;
    try { cr = await res.provider.getChangeRequest(repo, number); }
    catch (e) { if (e instanceof HttpError && e.status === 404) throw new PermanentError(`merge request !${number} not found in ${repo.path}`); throw new Error(`could not read merge request !${number}: ${(e as any)?.message ?? e}`, { cause: e }); }
    if (restoring && cr.state !== "open") throw new EndedError();
    const u = this.newSess(root.id, root.dir);
    u.owner = root; u.pinned = number; u.pinnedRepo = repo; u.enabled = root.enabled; u.status = root.enabled ? "watching" : "off";
    await this.detect(u);
    if (!u.cr) throw new Error(`merge request !${cr.number} could not be watched (${u.detail ?? u.status})`);
    root.extras.push(u);
    if (this.d.autoStart) { if (u.enabled) this.schedule(u, 0); else this.ensureView(u); }
    return u;
  }

  // ---------- detection ----------
  private async detect(s: Sess) {
    const res = await this.d.resolve(s.dir);
    if (!res.ok) {
      s.res = undefined; s.cr = undefined;
      // A transport/HTTP failure during resolution must feed the backoff (error count, Retry-After), not just set a status.
      if (res.error !== undefined) { this.fail(s, res.error); return; }
      s.status = res.status; s.detail = res.detail; return;
    }
    s.res = res; s.branchKey = res.branchKey;
    try {
      const cr = s.pinned ? await res.provider.getChangeRequest(s.pinnedRepo ?? res.repo, s.pinned) : await res.provider.findChangeRequest(res.repo, res.branch);
      if (!cr) { s.cr = undefined; s.status = s.enabled ? "no-mr" : "off"; s.detail = "no open MR for this branch"; return; }
      const key = s.pinnedRepo && s.pinnedRepo.path !== res.repo.path ? `${s.pinnedRepo.host}/${s.pinnedRepo.path}!${cr.number}` : res.mrKey(cr.number);
      const first = s.mrKey !== key;
      s.cr = cr; s.mrKey = key;
      if (first) { const st = this.d.persist.getMr(s.mrKey); s.queue = new EventQueue(st.handled); s.counter = new AttemptCounter(this.d.maxAttempts); s.counter.restore(st.failures.fingerprint, st.failures.count); s.lastGate = undefined; }
      if (this.d.lock && s.enabled && !this.d.lock.acquire(s.mrKey)) { s.status = "other-instance"; return; }
      s.status = !s.enabled ? "off" : s.counter.needsYou ? "needs-you" : s.working ? "working" : "watching";
      s.detail = undefined;
    } catch (e) { this.fail(s, e); }
  }

  // ---------- polling ----------
  async pollNow(id: string) { const s = this.sess(id); await this.tick(s); }
  private viewing(s: Sess) { return s.viewedAt !== undefined && this.d.now!() - s.viewedAt < VIEW_TTL_MS; }
  private ensureView(s: Sess) { if (!s.enabled && this.viewing(s) && !s.timer && this.d.autoStart) this.schedule(s, 0); }
  private schedule(s: Sess, ms?: number) {
    if (!s.enabled && !this.viewing(s)) return;
    if (s.timer) clearTimeout(s.timer);
    const delay = ms ?? nextDelayMs({ pipelineActive: s.pipelineStatus === "running" || s.pipelineStatus === "pending", msSinceLastEvent: this.d.now!() - s.lastEventAt, noMr: !s.cr, consecutiveErrors: s.errors, retryAfterSeconds: s.retryAfter }, this.d.poll);
    s.timer = setTimeout(() => { s.timer = undefined; void this.tick(s).finally(() => this.schedule(s)); }, delay);
  }
  private async tick(s: Sess) {
    if (s.polling || (!s.enabled && !this.viewing(s))) return;
    s.polling = true;
    try {
      if (!s.enabled) { await this.viewTick(s); return; }
      s.ticks++;
      // The user may have switched branches: re-resolve now and then and follow the new branch (and its remembered toggle).
      if (s.cr && s.res && s.ticks % 6 === 0 && !s.owner) await this.followBranch(s);
      if (!s.owner && s.unrestored?.length && s.ticks % 6 === 3) await this.retryUnrestored(s);
      if (!s.cr || !s.res || s.status === "other-instance" || s.status === "unmapped" || s.status === "no-git" || s.status === "not-authenticated") await this.detect(s);
      if (!s.cr || !s.res || !s.mrKey) return;
      if (this.d.lock && !this.d.lock.acquire(s.mrKey)) { s.status = "other-instance"; return; }
      const { provider, repo } = s.res;
      const cr = await provider.getChangeRequest(s.cr.repo, s.cr.number);
      s.cr = cr; s.errors = 0; s.retryAfter = undefined; s.lastPollOk = this.d.now!();
      const pipes = await provider.listPipelines(cr.repo, cr.number);
      // One notion of "the pipeline" for the indicator and the agent alike: the pipeline of the MR (see mrPipeline).
      const head = mrPipeline(pipes, cr.headPipelineId, cr.headSha);
      s.pipelineStatus = head?.status; s.pipelineId = head?.id;
      await this.refreshView(s, cr, head);
      // Cheap gate: skip the heavy calls when nothing visible changed. Discussions are re-read every 5th tick regardless,
      // because `updated_at` after new notes is not verified on every GitLab version.
      const gate = `${cr.headSha}|${head?.id}:${head?.status}|${cr.updatedAt}|${cr.hasConflicts}|${cr.state}`;
      const heavy = gate !== s.lastGate || s.ticks % 5 === 0;
      s.lastGate = gate;
      if (heavy) {
        const failedJobs: Snapshot["failedJobs"] = [];
        const st = this.d.persist.getMr(s.mrKey);
        if (head?.status === "failed" && !st.handled.includes(`pipeline:${head.id}:failed`)) {
          for (const j of await provider.listJobs(cr.repo, head.id)) if (j.status === "failed" && !j.allowFailure) failedJobs.push({ ...j, logTail: await provider.jobLog(cr.repo, j.id, this.d.logTailLines!) });
        }
        const threads = await provider.listThreads(cr.repo, cr.number);
        const events = buildEvents({ cr, headPipeline: head, failedJobs, threads }, new Set(s.queue.handledIds()), { headPipelineStatus: st.pipeline, approved: st.approved, hadFailure: st.hadFailure });
        for (const e of events) if (s.queue.push(e)) s.lastEventAt = this.d.now!();
        this.d.persist.setMr(s.mrKey, { ...st, approved: cr.approved, pipeline: head ? { id: head.id, status: head.status } : st.pipeline, hadFailure: st.hadFailure, headSha: cr.headSha, mrState: cr.state, resolvedThreads: threads.filter((t) => t.resolvable && t.resolved).map((t) => t.id).slice(-200) });
      }
      void repo;
      if (!s.working && s.status !== "needs-you") s.status = "watching";
      await this.flush(s);
    } catch (e) { this.fail(s, e); } finally { s.polling = false; this.emit(s); }
  }
  private async followBranch(s: Sess) {
    const res = await this.d.resolve(s.dir);
    if (!res.ok || res.branchKey === s.branchKey) return;
    this.d.host.log("info", `branch changed: ${s.branchKey} -> ${res.branchKey}`);
    if (s.mrKey) this.d.lock?.release(s.mrKey);
    s.cr = undefined; s.res = undefined; s.mrKey = undefined; s.pinned = undefined; s.ci = undefined; s.stats = undefined; s.pipelineStatus = undefined; s.pipelineId = undefined; s.lastGate = undefined; s.jobs = undefined; s.jobsKey = undefined; s.cid = undefined;
    const want = this.d.persist.getToggle(s.id, res.branchKey);
    if (s.enabled && !want) { s.enabled = false; s.status = "off"; this.d.host.notify(s.id, "info", `Autofix is off on branch ${res.branch}.`); }
    else if (!s.enabled && want) { s.enabled = true; this.d.host.notify(s.id, "info", `Autofix is on for branch ${res.branch}.`); }
    for (const x of s.extras) { x.enabled = s.enabled; x.status = s.enabled ? "watching" : "off"; }
    await this.detect(s);
    // The new branch's own MR may be one that is already added: keep the added one out, or both units would watch it.
    const own = (s as Sess).cr; // detect() set it; the assignments above narrowed it to undefined
    if (own) {
      const clash = s.extras.filter((x) => x.pinned === own.number || (x.mrKey !== undefined && x.mrKey === s.mrKey));
      for (const x of clash) { this.stop(x); x.enabled = false; s.extras.splice(s.extras.indexOf(x), 1); }
      if (clash.length) { this.saveExtras(s); this.d.host.notify(s.id, "info", `MR !${own.number} is this branch's own merge request now, so it is no longer listed as an added one.`); }
    }
  }
  /** Poll for display only: no events are queued or delivered, and nothing is written to the persisted MR state. */
  private async viewTick(s: Sess) {
    if (!s.cr || !s.res) await this.detect(s);
    if (!s.cr || !s.res) return;
    const { provider } = s.res;
    const cr = await provider.getChangeRequest(s.cr.repo, s.cr.number);
    s.cr = cr; s.errors = 0; s.retryAfter = undefined; s.lastPollOk = this.d.now!();
    const pipes = await provider.listPipelines(cr.repo, cr.number);
    const head = mrPipeline(pipes, cr.headPipelineId, cr.headSha);
    s.pipelineStatus = head?.status; s.pipelineId = head?.id;
    await this.refreshView(s, cr, head);
  }
  /** CI indicator state (of the MR's pipeline, not of one commit) and diff stats. Extra API calls happen only while a pipeline is active, or when the head commit changed. */
  private async refreshView(s: Sess, cr: ChangeRequest, head: Pipeline | undefined) {
    const p = s.res!.provider;
    // Jobs are read while the pipeline is active, and once more whenever its status changes, so the popover can list the failed ones and count the rest.
    let jobs: Job[] | undefined;
    const key = head ? `${head.id}:${head.status}` : undefined;
    if (head && (head.status === "running" || head.status === "pending" || s.jobsKey !== key)) {
      try { jobs = await p.listJobs(cr.repo, head.id); s.jobs = jobs; s.jobsKey = key; } catch (e) { this.d.host.log("debug", `job list for view failed: ${e}`); jobs = s.jobsKey?.startsWith(`${head.id}:`) ? s.jobs : undefined; }
    } else jobs = head ? s.jobs : undefined;
    if (!head) { s.jobs = undefined; s.jobsKey = undefined; }
    s.ci = deriveCi(head, jobs, this.d.now!());
    s.cid = ciDetail(head, jobs);
    if (p.diffStats && s.stats?.sha !== cr.headSha) {
      try { const st = await p.diffStats(cr.repo, cr.number); if (st) s.stats = { sha: cr.headSha, ...st }; } catch (e) { this.d.host.log("debug", `diff stats failed: ${e}`); }
    }
  }
  private emit(s: Sess) {
    s = this.root(s);
    if (!this.d.onChange) return;
    const sum = this.summarize(s); const key = JSON.stringify(sum);
    if (key === s.lastEmit) return;
    s.lastEmit = key; try { this.d.onChange(s.id, sum); } catch { /* a UI listener must not break polling */ }
  }
  private fail(s: Sess, e: unknown) {
    const he = e instanceof HttpError ? e : undefined;
    if (he?.status === 401) {
      // Only a 401 means the credential is bad. Tell the user once, on the transition, and back off while it stays that way.
      const was = s.status;
      s.status = "auth-expired"; s.errors++; s.retryAfter = undefined; s.detail = undefined;
      if (was !== "auth-expired" && !s.owner) this.d.host.notify(s.id, "error", "GitLab authentication expired. Run /autofix login.");
      this.emit(s);
      return;
    }
    s.errors++; s.retryAfter = he?.retryAfterSeconds; s.status = "offline";
    // A 403 is a refused request (permission, scope or a rate limit), not an expired login: say what it was and back off.
    s.detail = he?.status === 403 ? `GitLab refused the request (403): ${he.message}` : he?.message ?? String(e);
    this.d.host.log("warn", `poll failed: ${s.detail}`);
    this.emit(s);
  }

  // ---------- delivery ----------
  /** An added MR that was removed (untrack, or ended) while a flush of it was in flight must deliver nothing. */
  private gone(s: Sess): boolean { return !!s.owner && !s.owner.extras.includes(s); }
  private async flush(s: Sess) {
    if (!s.enabled || !s.cr || !s.mrKey || this.gone(s)) return;
    // In "needs you" only the failure that hit the cap is held back: a pass, a different failure, threads and conflicts still flow.
    // A thread a human resolved while the event waited must not be delivered: re-check right before sending.
    const resolvedThreads = new Set<string>();
    if (this.free(s) && s.queue.hasThreadEvents()) {
      try { for (const t of await s.res!.provider.listThreads(s.cr.repo, s.cr.number)) if (t.resolved) resolvedThreads.add(t.id); }
      catch (e) { this.d.host.log("warn", `thread re-check failed: ${e}`); }
    }
    const cur = { headSha: s.cr.headSha, pipelineId: s.pipelineId, resolvedThreads, latestPipelinePassedForHead: s.pipelineStatus === "success" };
    if (this.gone(s)) return; // removed while the thread re-check was in flight
    const batch = s.queue.take(this.free(s), cur);
    if (!batch) return;
    // Reserve the session right away, before any await below: another unit of this session that flushes meanwhile must see it busy, not deliver a second prompt.
    s.working = true;
    // Every way out other than a delivery in flight must release it, or the whole session stays blocked: a throw releases it here.
    try { await this.deliverBatch(s, batch); } catch (e) { s.working = false; throw e; }
  }
  private async deliverBatch(s: Sess, batch: AutofixEvent[]) {
    if (!s.cr) { s.working = false; return; }
    // Merged or closed: switch off and tell the user; nothing goes to the agent.
    const done = batch.find((e) => e.kind === "notice" && e.id.startsWith("mr-state:"));
    if (done && s.owner) { // an added MR ended: tell the user, drop it from the list and from what is saved; the session keeps going
      const o = s.owner; this.persistMr(s); this.stop(s); s.enabled = false; s.status = "off";
      o.extras.splice(o.extras.indexOf(s), 1); this.saveExtras(o); s.working = false;
      this.d.host.notify(s.id, "warning", (done as any).text); this.emit(o); return;
    }
    if (done) { s.working = false; this.persistMr(s); this.disable(s.id, (done as any).text); this.d.host.notify(s.id, "warning", (done as any).text); return; }
    const failed = batch.find((e): e is Extract<AutofixEvent, { kind: "pipeline-failed" }> => e.kind === "pipeline-failed");
    let toSend = batch;
    if (failed) {
      const fp = fingerprint(failed.jobs);
      if (s.status === "needs-you" && fp === s.counter.fingerprint) {
        // The same failure is still there after the cap: do not act on it again, and do not repeat the notification.
        toSend = batch.filter((e) => e.kind !== "pipeline-failed");
      } else if (s.counter.recordFailure(fp)) {
        s.status = "needs-you";
        toSend = batch.filter((e) => e.kind !== "pipeline-failed");
        this.d.host.notify(s.id, "error", `Autofix needs you: the same failure survived ${this.d.maxAttempts} fix rounds on MR !${s.cr.number}.`);
        try { await s.res!.provider.postComment(s.cr.repo, s.cr.number, withMarker(`opencode-autofix stopped after ${this.d.maxAttempts} failed fix rounds for this failure and needs a human.`)); } catch { /* reported via status */ }
      } else if (s.status === "needs-you") {
        s.status = "watching"; // a different failure: the fingerprint change reset the counter (spec section 3)
      }
    }
    if (batch.some((e) => e.kind === "pipeline-passed")) { s.counter.onPass(); if (s.status === "needs-you") s.status = "watching"; } // a pass resets the counter
    this.persistMr(s, batch.some((e) => e.kind === "pipeline-failed"));
    if (!toSend.length || this.gone(s)) { s.working = false; return; } // nothing to send, or removed while the needs-you comment was in flight
    const text = renderBatch(toSend, { number: s.cr.number, branch: s.cr.sourceBranch, headSha: s.cr.headSha, url: s.cr.url, tailLines: this.d.logTailLines!, tool: s.owner ? { mr: s.cr.number } : undefined });
    s.working = true; if (s.status !== "needs-you") s.status = "working";
    try { await this.d.host.deliver(s.id, `autofix-${toSend.map((e) => e.id).join(",").slice(0, 60)}-${this.d.now!()}`, text, `autofix: ${toSend.map((e) => e.kind).join(", ")}`); }
    catch (e) {
      s.working = false; this.d.host.log("error", `delivery failed: ${e}`);
      // Not silent: tell the user once per session why nothing reaches the agent (status keeps the reason).
      s.detail = `delivery to the agent failed: ${String((e as any)?.message ?? e).slice(0, 160)}`;
      if (!s.deliveryWarned) { s.deliveryWarned = true; this.d.host.notify(s.id, "error", `Autofix could not deliver an event to the agent (${s.detail}). See /autofix status.`); }
    }
  }
  private persistMr(s: Sess, failedNow = false) {
    if (!s.mrKey) return;
    const st = this.d.persist.getMr(s.mrKey);
    this.d.persist.setMr(s.mrKey, { ...st, handled: s.queue.handledIds().slice(-500), failures: { fingerprint: s.counter.fingerprint, count: s.counter.rounds }, hadFailure: failedNow || (st.hadFailure && s.counter.rounds > 0) });
  }

  // ---------- status and tools ----------
  report(id: string) {
    const s = this.sess(id);
    return { status: s.status, detail: s.detail, host: s.res?.hostNote, mr: s.cr ? { number: s.cr.number, title: s.cr.title, url: s.cr.url } : undefined, added: s.extras.filter((x) => x.cr).map((x) => ({ number: x.cr!.number, title: x.cr!.title, url: x.cr!.url })), pipeline: s.pipelineStatus, lastPollOk: s.lastPollOk, attempts: s.counter.rounds, maxAttempts: this.d.maxAttempts, enabled: s.enabled, errors: s.errors, retryAfter: s.retryAfter };
  }
  private entry(u: Sess): MrEntry | undefined {
    const cr = u.cr; if (!cr) return undefined;
    return { mr: { number: cr.number, title: cr.title, url: cr.url, state: cr.state, additions: u.stats?.additions, deletions: u.stats?.deletions }, ci: u.ci?.state ?? "unknown", ciLabel: u.ci?.label ?? "no pipeline", ciDetail: u.cid };
  }
  private summarize(s: Sess): Summary {
    const own = this.entry(s);
    const mrs = this.units(s).map((u) => this.entry(u)).filter((e): e is MrEntry => !!e);
    return {
      enabled: s.enabled, status: s.status, detail: s.detail,
      mr: own?.mr, ci: own?.ci ?? "unknown", ciLabel: own?.ciLabel ?? "no pipeline", ciDetail: own?.ciDetail,
      ...(s.extras.length ? { mrs } : {}),
    };
  }
  /** What the sidebar shows. Calling it marks the session as viewed, which keeps display-only polling alive while autofix is off. */
  view(id: string): Summary {
    const root = this.sess(id);
    for (const s of this.units(root)) {
      const first = s.viewedAt === undefined || !this.viewing(s);
      s.viewedAt = this.d.now!();
      // A UI asking means someone is looking: refresh now when the data is older than 10 s (or never fetched).
      if (this.d.autoStart && (first || this.d.now!() - (s.lastPollOk ?? 0) > 10_000)) { if (s.enabled) { if (!s.polling) void this.tick(s); } else this.schedule(s, 0); }
    }
    return this.summarize(root);
  }
  /** `mr` picks one of the merge requests added to the session; without it the branch's own. */
  private tool(id: string, mr?: number) {
    const root = this.sess(id);
    if (!root.enabled) throw new Error("autofix is off for this session. Ask the user to run /autofix on.");
    const s = mr === undefined || root.cr?.number === mr ? root : root.extras.find((x) => x.cr?.number === mr);
    if (!s) throw new Error(`MR !${mr} is not watched in this session. Add it with autofix_add_mr first.`);
    if (!s.cr || !s.res) throw new Error("no merge request is being watched for this branch.");
    return { s, p: s.res.provider, cr: s.cr, root };
  }
  async mrStatus(id: string, mr?: number) {
    const { p, cr, root } = this.tool(id, mr);
    const [pipes, threads] = await Promise.all([p.listPipelines(cr.repo, cr.number), p.listThreads(cr.repo, cr.number)]);
    const others = root.extras.filter((x) => x.cr && x.cr.number !== cr.number).map((x) => ({ number: x.cr!.number, title: x.cr!.title, url: x.cr!.url, state: x.cr!.state }));
    return { mr: { number: cr.number, title: cr.title, url: cr.url, state: cr.state, head: cr.headSha, conflicts: cr.hasConflicts }, pipelines: pipes.slice(0, 5), unresolvedThreads: threads.filter((t) => t.resolvable && !t.resolved).map((t) => ({ id: t.id, file: t.file, line: t.line, last: t.notes[t.notes.length - 1]?.body.slice(0, 300) })), ...(others.length ? { otherMergeRequests: others } : {}) };
  }
  async jobLog(id: string, jobId: number, lines: number, mr?: number) { const { p, cr } = this.tool(id, mr); return p.jobLog(cr.repo, jobId, Math.min(Math.max(lines, 1), 5000)); }
  async reply(id: string, threadId: string, body: string, mr?: number) { const { p, cr } = this.tool(id, mr); await p.reply(cr.repo, cr.number, threadId, withMarker(body)); }
  async resolveThread(id: string, threadId: string, mr?: number) { const { p, cr } = this.tool(id, mr); await p.resolveThread(cr.repo, cr.number, threadId); }
  async comment(id: string, body: string, mr?: number) { const { p, cr } = this.tool(id, mr); await p.postComment(cr.repo, cr.number, withMarker(body)); }
}
