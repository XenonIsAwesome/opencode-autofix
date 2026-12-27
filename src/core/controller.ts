// The core: watches one change request per enabled session, queues events until the session is idle,
// delivers one coalesced message, and exposes the agent tools. No opencode or GitLab types here.
import { HttpError } from "../http";
import { AttemptCounter, fingerprint } from "./attempts";
import { buildEvents, stripMarker, threadEvent, withMarker, type Snapshot } from "./detect";
import { eventType, ruleLabel, type EventType, type FilterRule, type Rules } from "./filters";
import { legacyNoteIds, markThread, news, noteRefs, NO_RESEND, observeThread, type Resend, type ThreadRecord } from "./threads";
import { EventQueue, type AutofixEvent } from "./events";
import type { ChangeRequest, ForgeProvider, Job, Pipeline, RepoRef } from "./provider";
import { DEFAULT_POLL, nextDelayMs, type PollConfig } from "./scheduler";
import { renderBatch } from "./templates";
import { validProjectPath } from "../config";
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
  | { ok: false; status: Status; detail: string; error?: unknown; /** the forge host, when it is known */ host?: string };
/** Per-MR state that survives a restart (spec section 7). Never contains tokens. */
export interface PersistedMr {
  handled: string[]; failures: { fingerprint?: string; count: number }; hadFailure: boolean; approved?: boolean; pipeline?: { id: number; status: string };
  /** last seen head commit, MR state, and the threads seen resolved */
  headSha?: string; mrState?: string; resolvedThreads?: string[];
  /** what is remembered about each comment thread (which notes were handled) */
  threads?: Record<string, ThreadRecord>;
  /** counts the times a conflict cleared, so one that comes back is a new event */
  conflictEpoch?: number; sawConflict?: boolean;
  /** events that wait for the session and could not be detected again after a restart (they are a change since the last poll) */
  waiting?: AutofixEvent[];
}
/** A passed pipeline and an approval notice are seen only as a change from the last poll, so they are saved while they wait. Anything else is found again. */
const onlyOnce = (e: AutofixEvent) => e.kind === "pipeline-passed" || e.id.startsWith("approval:");

/** Which session watches a merge request: the one where autofix was most recently switched on for it. */
export interface Claim { session: string; /** set for the branch's own merge request (the toggle that claim stands for) */ branchKey?: string; path: string; number: number }
export interface MutedEvent { at: number; mr: string; type: EventType; author?: string; rule: string; ruleId: string }
export interface MutedLog { total: number; items: MutedEvent[] }
export interface Author { username: string; bot: boolean }
/** An added merge request as saved: project path and number, and who added it (an entry without `by`, from an older version, counts as the user's). */
export interface SavedMr { path: string; number: number; by?: "user" | "agent"; /** whether autofix was on for this merge request (older saves lack it: it follows the session) */ on?: boolean }
export interface Deps {
  host: Host;
  resolve(dir: string): Promise<Resolved>;
  persist: {
    getToggle(sessionId: string, branchKey: string): boolean;
    /** Has the user ever chosen on or off for this branch? Without it, an off toggle and no choice look alike (the default for new branches then never applies). */
    hasToggle?(sessionId: string, branchKey: string): boolean;
    setToggle(sessionId: string, branchKey: string, on: boolean): void;
    getMr(key: string): PersistedMr;
    setMr(key: string, v: PersistedMr): void;
    /** Merge requests the agent added to a session (besides the branch's own), as project path and number. Optional: without it they last until a restart. */
    getExtras?(sessionId: string): SavedMr[];
    setExtras?(sessionId: string, extras: SavedMr[]): void;
    /** One locked read-change-write of a merge request's state (without it: a plain read and write). */
    updateMr?(key: string, f: (st: PersistedMr) => void): PersistedMr;
    /** Claims and once-per-cause notices shared between instances and restarts (without them: kept in memory). */
    claim?(key: string, claim: Claim, take: boolean): Claim | undefined;
    getClaim?(key: string): Claim | undefined;
    releaseClaim?(sessionId: string, key?: string): void;
    once?(key: string): boolean;
    forget?(prefix: string): void;
    addMuted?(events: MutedEvent[]): void;
    noteAuthors?(authors: Author[]): void;
  };
  /** `take` moves the lock here from a live holder. */
  lock?: { acquire(key: string, take?: boolean): boolean; release(key: string): void };
  /** The muting rules in force for a session's directory, and the resend switches (read each time, so a change applies at once). */
  rules?: (dir: string) => Rules;
  resend?: (dir: string) => Resend;
  /** Does this session still exist? A claim of a session that is gone is free. */
  sessionExists?: (sessionId: string) => Promise<boolean>;
  poll?: PollConfig; maxAttempts?: number; logTailLines?: number;
  /** Autofix starts on by itself for a branch the user has not chosen for yet (read at the time it matters, so a settings change applies without a restart). */
  defaultEnabled?: () => boolean;
  /** Projects, besides the session's own (and a fork's upstream), whose merge requests the AGENT may add. The user's own `/autofix add` is not limited by it. */
  allowProject?: (path: string) => boolean;
  /** May the agent add a merge request of any project of the host by its web address? Default true (`watch.agentAddressAnyProject`); false limits addresses like references. */
  agentAddressAnyProject?: () => boolean;
  now?: () => number; autoStart?: boolean;
  /** Called (debounced by value) when what the sidebar shows for a session changed. */
  onChange?: (sessionId: string, summary: Summary) => void;
}

interface Sess {
  id: string; dir: string; enabled: boolean; status: Status; detail?: string;
  res?: Extract<Resolved, { ok: true }>; cr?: ChangeRequest; pinned?: number;
  queue: EventQueue; counter: AttemptCounter; idle: boolean; working: boolean;
  lastGate?: string; /** the forge host, once known */ host?: string; ticks: number; errors: number; retryAfter?: number;
  lastPollOk?: number; pipelineStatus?: string; pipelineId?: number; lastEventAt: number; timer?: ReturnType<typeof setTimeout>;
  mrKey?: string; branchKey?: string; abort: AbortController; polling: boolean;
  /** Merge requests the agent added to this session, each watched like the branch's own (they share the session's idle/busy state). Only on the branch's unit. */
  extras: Sess[]; extrasRestored?: boolean; /** saved added MRs that are not back yet (not ended): kept in the saved list and retried */ unrestored?: SavedMr[]; retrying?: boolean; restoreTries?: Map<string, number>; /** numbers of added merge requests being set up right now (reserved before the first await) */ adding?: Set<string>; /** set on an added merge request: the session's own unit */ owner?: Sess; pinnedRepo?: RepoRef; /** who added this merge request (only on an added one): the agent may not remove what the user added */ addedBy?: "user" | "agent"; /** a restored added MR whose saved state said nothing: it follows the session once that is switched on */ followsSession?: boolean;
  jobs?: Job[]; jobsKey?: string; cid?: CiDetail; /** unresolved review threads (the comment count); `key` says which state of the MR it was counted for */ unres?: { key: string; at: number; n: number }; /** when the last read of the thread list failed: it is not tried again for a minute */ unresFailedAt?: number;
  ci?: { state: CiState; label: string }; stats?: { sha: string; additions: number; deletions: number }; viewedAt?: number; lastEmit?: string;
}

/** Thrown while restoring a saved added MR that is merged or closed by now. */
class EndedError extends Error { constructor() { super("merge request ended"); } }
/** A refusal that retrying cannot change: the MR or project is gone, it is in another project, or the number is already taken. A saved entry that hits it is dropped. */
class PermanentError extends Error {}
/** Identity of a merge request in a session: iids repeat across projects, so the project is part of it. */
const mk = (path: string, n: number) => `${path.toLowerCase()}!${n}`;
/** Project paths are compared without regard to case everywhere (a typed or saved path may differ from the forge's spelling). */
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Failed attempts after which a saved MR that still cannot be restored is given up on. */
const RESTORE_MAX_TRIES = 10;

/** A UI that asked for the summary within this window keeps view-only polling alive for a session whose autofix is off. */
const VIEW_TTL_MS = 120_000;

export class Controller {
  private s = new Map<string, Sess>();
  private d: Deps;
  constructor(deps: Deps) { this.d = { poll: DEFAULT_POLL, maxAttempts: 3, logTailLines: 200, now: Date.now, autoStart: true, ...deps }; }

  private memory = { claims: new Map<string, Claim>(), notices: new Set<string>() };
  private updateMr(key: string, f: (st: PersistedMr) => void): PersistedMr {
    const { persist } = this.d;
    if (persist.updateMr) return persist.updateMr(key, f);
    const st = persist.getMr(key); f(st); persist.setMr(key, st); return st;
  }
  private getClaim(key: string): Claim | undefined { return this.d.persist.getClaim ? this.d.persist.getClaim(key) : this.memory.claims.get(key); }
  private writeClaim(key: string, claim: Claim, take: boolean): Claim | undefined {
    if (this.d.persist.claim) return this.d.persist.claim(key, claim, take);
    const prev = this.memory.claims.get(key);
    if (take || !prev) this.memory.claims.set(key, claim);
    return prev;
  }
  /** Give up this session's claim on one merge request, or on all of them. */
  private releaseClaim(sessionId: string, key?: string) {
    if (this.d.persist.releaseClaim) { this.d.persist.releaseClaim(sessionId, key); return; }
    for (const [k, c] of this.memory.claims) if (c.session === sessionId && (key === undefined || k === key)) this.memory.claims.delete(k);
  }
  private first(cause: string): boolean {
    if (this.d.persist.once) return this.d.persist.once(cause);
    if (this.memory.notices.has(cause)) return false;
    this.memory.notices.add(cause); return true;
  }
  private cleared(prefix: string) {
    if (this.d.persist.forget) { this.d.persist.forget(prefix); return; }
    for (const k of this.memory.notices) if (k.startsWith(prefix)) this.memory.notices.delete(k);
  }
  /** Tell the user once per cause: across instances and restarts, and again only after the cause cleared and came back. */
  private notice(sessionId: string, cause: string, level: "info" | "success" | "warning" | "error", message: string): boolean {
    if (!this.first(cause)) return false;
    this.d.host.notify(sessionId, level, message);
    return true;
  }
  /**
   * May this unit watch its merge request: is this session the one that claimed it, and does this instance hold the lock? `take` is for autofix
   * being switched on here: it wins over whoever had it, and switches that other session's choice off so it does not come back by itself.
   */
  private watch(s: Sess, take: boolean): boolean {
    if (!s.mrKey || !s.cr) return false;
    const claim: Claim = { session: s.id, ...(s.owner ? {} : { branchKey: s.branchKey }), path: s.cr.repo.path, number: s.cr.number };
    const prev = this.writeClaim(s.mrKey, claim, take);
    if (prev && prev.session !== s.id) {
      if (!take) return false;
      if (prev.branchKey) this.d.persist.setToggle(prev.session, prev.branchKey, false);
      else this.d.persist.setExtras?.(prev.session, (this.d.persist.getExtras?.(prev.session) ?? []).map((e) => (mk(e.path, e.number) === mk(prev.path, prev.number) ? { ...e, on: false } : e)));
    }
    return this.d.lock ? this.d.lock.acquire(s.mrKey, take) : true;
  }
  /** The session that has claimed this unit's merge request, when it is another one. */
  private claimedElsewhere(s: Sess): string | undefined { const c = s.mrKey ? this.getClaim(s.mrKey) : undefined; return c && c.session !== s.id ? c.session : undefined; }
  /** Was it switched off meanwhile, by another instance or process? */
  private switchedOff(s: Sess): boolean {
    const { persist } = this.d;
    if (!s.owner) return !!s.branchKey && !!persist.hasToggle?.(s.id, s.branchKey) && !persist.getToggle(s.id, s.branchKey);
    const saved = persist.getExtras?.(s.id)?.find((e) => this.is(s, e.path, e.number));
    return saved?.on === false;
  }
  /** Checked before anything is read for the agent or sent to it. */
  private mayWatch(s: Sess): boolean {
    if (this.switchedOff(s)) { this.stopOne(s); s.enabled = false; s.status = "off"; return false; }
    if (!this.watch(s, false)) { s.status = "other-instance"; return false; }
    if (s.status === "other-instance") s.status = "watching";
    return true;
  }
  /** A session that was deleted or archived holds nothing any more. */
  forgetSession(id: string) { this.releaseClaim(id); }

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
    if (!res.ok || !this.wants(id, res.branchKey)) return;
    // Only the branch's own merge request: each added one comes back in the state it was saved in (a saved entry without one follows the session).
    await this.enable(id, { extras: false, restore: true });
    for (const x of s.extras) if (x.followsSession) { x.followsSession = false; await this.startUnit(x); }
  }
  /** Should autofix be on for this session and branch: the user's remembered choice, else the default for branches they have not chosen for. */
  private wants(id: string, branchKey: string): boolean {
    const { persist } = this.d;
    const chosen = persist.hasToggle ? persist.hasToggle(id, branchKey) : persist.getToggle(id, branchKey);
    return chosen ? persist.getToggle(id, branchKey) : !!this.d.defaultEnabled?.();
  }
  /** Once per session (a second call must not re-add what is there). A saved MR that has ended meanwhile is not brought back and is dropped from the saved list. */
  private async restoreExtras(s: Sess) {
    if (s.extrasRestored) { await this.retryUnrestored(s); return; }
    const saved = this.d.persist.getExtras?.(s.id) ?? [];
    if (!saved.length) return;
    const res = await this.d.resolve(s.dir);
    if (!res.ok || s.extrasRestored) return; // not reachable now: the next call tries again
    s.extrasRestored = true;
    s.unrestored = [...(this.d.persist.getExtras?.(s.id) ?? saved)]; // read again: a session-wide switch may have updated the list while the forge was asked
    // The branch's own MR first: for a fork it lives in the upstream project, which is then a project an added MR may be in.
    if (!s.cr) await this.detect(s);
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
      const done = new Set<string>(); const failed: string[] = []; const dropped: string[] = []; let changed = false;
      if (!s.restoreTries) s.restoreTries = new Map<string, number>();
      const tries = s.restoreTries;
      // Only a reachable forge that keeps refusing (401, 403, 410, 422; not 404, and not the transient 408 or 429) counts toward giving up; a network error, a 5xx or an outage is retried for as long as it lasts.
      const refused = (e: unknown) => { const c = (e as any)?.cause ?? e; return c instanceof HttpError && [401, 403, 410, 422].includes(c.status); };
      for (const x of [...s.unrestored]) {
        try {
          // A hand-edited or corrupted saved entry must not reach the forge, whatever the provider does with the path.
          if (!validProjectPath(x.path)) throw new PermanentError(`not a valid project path: ${String(x.path).slice(0, 80)}`);
          const repo = samePath(x.path, res.repo.path) ? res.repo : await res.provider.findRepo(x.path);
          if (!repo) throw new PermanentError(`project ${x.path} not found`);
          await this.addUnit(s, res, repo, x.number, true, x.by ?? "user", x.on); done.add(mk(x.path, x.number));
          this.cleared(`restore:${s.id}:${mk(x.path, x.number)}`);
        } catch (e) {
          const id = mk(x.path, x.number); const label = samePath(x.path, res.repo.path) ? `!${x.number}` : `${x.path}!${x.number}`;
          if (e instanceof EndedError) { done.add(id); changed = true; }
          else if (e instanceof PermanentError || (refused(e) && tries.set(id, (tries.get(id) ?? 0) + 1).get(id)! >= RESTORE_MAX_TRIES)) {
            // gone, refused, already watched, or out of tries: stop retrying and forget it; say so unless the number is watched anyway
            done.add(id); changed = true; this.d.host.log("warn", `giving up restoring MR ${label}: ${e}`);
            if (!s.extras.some((u) => this.is(u, x.path, x.number)) && this.first(`dropped:${s.id}:${id}`)) dropped.push(label);
          } else { if (this.first(`restore:${s.id}:${id}`)) failed.push(label); this.d.host.log("warn", `restoring MR ${label} failed: ${e}`); }
        }
      }
      s.unrestored = s.unrestored.filter((x) => !done.has(mk(x.path, x.number)));
      if (changed) this.saveExtras(s);
      if (done.size) this.emit(s);
      if (dropped.length) this.d.host.notify(s.id, "warning", `Dropped the saved merge request${dropped.length > 1 ? "s" : ""} ${dropped.join(", ")}: not found any more, not in this project, or refused by the forge ${RESTORE_MAX_TRIES} times in a row.`);
      if (failed.length) { this.d.host.notify(s.id, "warning", `Could not restore the saved merge request${failed.length > 1 ? "s" : ""} ${failed.join(", ")} yet; autofix keeps trying.`); }
    } finally { s.retrying = false; }
  }
  /** The live added MRs, plus the saved ones that could not be restored just now (so a failed restore never silently drops them). */
  private saveExtras(root: Sess) {
    const live = root.extras.map((x) => ({ path: x.pinnedRepo!.path, number: x.pinned!, by: x.addedBy ?? "user", on: x.enabled }));
    this.d.persist.setExtras?.(root.id, [...live, ...(root.unrestored ?? []).filter((u) => !live.some((l) => mk(l.path, l.number) === mk(u.path, u.number)))]);
  }
  /**
   * Record the on/off state of the added merge requests after a switch. With none live there is nothing to record, and writing the empty list could erase saved ones that
   * `restore` has not read back yet (the tools start it in the background, so a switch can come first).
   */
  private saveStates(root: Sess) { if (root.extras.length) this.saveExtras(root); }
  /**
   * A session-wide switch also applies to the saved merge requests that are not live yet (restore reads them back in the background): those still waiting for a retry,
   * or, when nothing has been read back, the saved list itself. Without it they would come back in the state they had before the switch.
   */
  private switchSaved(root: Sess, on: boolean) {
    if (root.extrasRestored) { if (root.unrestored?.length) { for (const u of root.unrestored) u.on = on; this.saveExtras(root); } return; }
    const saved = this.d.persist.getExtras?.(root.id) ?? [];
    if (saved.length) this.d.persist.setExtras?.(root.id, saved.map((e) => ({ ...e, on })));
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
  /**
   * Switch autofix on. Without `ref` it is the whole session: the branch's own merge request and every added one. With `ref` it is one merge request
   * (its number, or `group/project!number`); the others keep the state they are in. `extras: false` starts only the branch's own merge request.
   */
  async enable(id: string, opt: { ref?: number | string; extras?: boolean; /** bringing back what was on, which never takes a merge request from another session */ restore?: boolean } = {}): Promise<Status> {
    const s = this.sess(id);
    if (opt.ref !== undefined) { const u = this.unitFor(s, opt.ref); if (u.enabled) return u.status; if (u !== s) { await this.startUnit(u, true); return u.status; } } // already on: nothing to do
    s.enabled = true; s.abort = new AbortController();
    await this.detect(s);
    if (!s.enabled) { this.emit(s); return s.status; } // its merge request has ended: nothing to switch on, and the choice is not remembered
    if (opt.restore && (await this.giveWay(s))) { this.emit(s); return s.status; }
    if (s.branchKey) this.d.persist.setToggle(id, s.branchKey, true);
    if (s.mrKey && !opt.restore) {
      // A newer session takes over an MR that another session is watching, here or in another instance.
      this.takeOver(s);
      if (this.watch(s, true) && s.status === "other-instance") { s.status = s.counter.needsYou ? "needs-you" : "watching"; s.detail = undefined; }
    }
    void this.retryUnrestored(s).then(() => this.emit(s)).catch((e) => this.d.host.log("error", `restoring saved merge requests failed: ${e}`)); // a saved MR that was missing at restart; in the background, like the added MRs below
    // The added MRs start in parallel and do not hold the branch's own MR back: a slow or failing forge must not delay enabling the session.
    if (opt.extras !== false && opt.ref === undefined) { for (const x of s.extras) void this.startUnit(x, !opt.restore); this.switchSaved(s, true); }
    this.saveStates(s);
    this.emit(s);
    if (this.d.autoStart) this.schedule(s, 0);
    return s.status;
  }
  /** Restoring: when another session (one that still exists) has the merge request, leave it to it and stay off. */
  private async giveWay(s: Sess): Promise<boolean> {
    const other = this.claimedElsewhere(s);
    if (other === undefined) return false;
    if (this.d.sessionExists && !(await this.d.sessionExists(other))) { this.releaseClaim(other, s.mrKey); return !this.watch(s, false) && this.claimedElsewhere(s) !== undefined; }
    s.enabled = false; s.status = "off"; s.detail = "another session watches this merge request (/autofix on moves it here)";
    return true;
  }
  /** Switched on here: every other session of this instance stops the unit that watches the same merge request, and only that one. */
  private takeOver(winner: Sess) {
    for (const o of this.s.values()) {
      if (o === this.root(winner)) continue;
      for (const u of this.units(o)) if (u.enabled && u.mrKey === winner.mrKey) { this.stopOne(u); u.enabled = false; u.status = "off"; this.emit(o); this.ensureView(u); }
    }
  }
  /** Start one added merge request (the session-level enable does it for each in parallel). `take`: the user or agent switched it on. */
  private async startUnit(x: Sess, take = false) {
    const root = this.root(x);
    x.enabled = true; x.followsSession = false; x.abort = new AbortController();
    try { await this.detect(x); if (take && x.enabled) { this.takeOver(x); if (this.watch(x, true) && x.status === "other-instance") x.status = "watching"; } } catch (e) { this.d.host.log("error", `starting MR !${x.pinned} failed: ${e}`); x.errors++; }
    if (this.gone(x)) return;
    if (this.d.autoStart) this.schedule(x, 0); // a failed start is retried by the poll
    this.saveStates(root); this.emit(root);
  }
  /** Switch autofix off: the whole session without `ref`, else one merge request (the others keep watching). `extras: false` keeps the added ones as they are. */
  disable(id: string, why?: string, o: { ref?: number | string; extras?: boolean } = {}) {
    const s = this.sess(id);
    if (o.ref !== undefined) {
      const u = this.unitFor(s, o.ref);
      if (!u.enabled) return; // already off: nothing to do, nothing to tell
      if (u !== s) {
        this.stopOne(u); u.enabled = false; u.status = "off";
        if (u.mrKey) this.releaseClaim(id, u.mrKey);
        if (why) this.d.host.notify(id, "info", why);
        this.saveStates(s); this.emit(s); this.ensureView(u); return;
      }
      o = { ...o, extras: false };
    }
    if (o.extras === false) this.stopOne(s); else this.stop(s);
    s.enabled = false; s.status = "off";
    if (o.extras !== false) { for (const x of s.extras) { x.enabled = false; x.status = "off"; } this.switchSaved(s, false); }
    if (s.branchKey) this.d.persist.setToggle(id, s.branchKey, false);
    if (o.extras !== false) this.releaseClaim(id); else if (s.mrKey) this.releaseClaim(id, s.mrKey);
    if (why) this.d.host.notify(id, "info", why);
    this.saveStates(s);
    this.emit(s); for (const u of this.units(s)) this.ensureView(u);
  }
  /** The merge request a ref names in this session: none (or the branch's own) is the session's own unit. */
  private unitFor(root: Sess, ref?: number | string): Sess {
    if (ref === undefined) return root;
    const u = this.find(root, ref);
    if (!u) throw new Error(`MR ${String(ref).trim()} is not one of the merge requests of this session.`);
    return u;
  }
  /** Is autofix on for anything in this session? */
  private anyOn(root: Sess): boolean { return this.units(root).some((u) => u.enabled); }
  /** For the tools: is autofix on for one merge request (by ref), or for all of them (no ref)? */
  isEnabled(id: string, ref?: number | string): boolean { const root = this.sess(id); return ref === undefined ? this.units(root).every((u) => u.enabled) : this.unitFor(root, ref).enabled; }
  /** Is autofix on for at least one merge request of the session? */
  anyEnabled(id: string): boolean { return this.anyOn(this.sess(id)); }
  /** Stop one unit's timer, in-flight work and lock (its siblings keep running). */
  private stopOne(s: Sess) {
    if (s.timer) clearTimeout(s.timer); s.timer = undefined; s.abort.abort();
    if (s.mrKey) this.d.lock?.release(s.mrKey);
  }
  private stop(s: Sess) {
    for (const x of s.extras) this.stop(x);
    this.stopOne(s);
  }
  dispose() { for (const s of [...this.s.values()]) this.stop(s); this.s.clear(); }
  resume(id: string) { const s = this.sess(id); if (s.mrKey) this.cleared(`needs-you:${s.mrKey}:`); s.counter.resume(); if (s.status === "needs-you") s.status = "watching"; this.persistMr(s); }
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
  /** Is this unit the merge request `number` of project `path`? */
  private is(u: Sess, path: string, number: number): boolean {
    const own = u.cr ? { path: u.cr.repo.path, n: u.cr.number } : u.pinned ? { path: (u.pinnedRepo ?? u.res?.repo)?.path ?? "", n: u.pinned } : undefined;
    return !!own && own.n === number && own.path.toLowerCase() === path.toLowerCase();
  }
  /** The projects whose merge requests need no qualifier: the session's own, and a fork's upstream. */
  private local(root: Sess, path: string): boolean {
    return [root.res?.repo.path, root.cr?.repo.path].some((p) => p !== undefined && p.toLowerCase() === path.toLowerCase());
  }
  /**
   * Does a bare number name this unit? Only the branch's own merge request and merge requests of the session's own project do. A fork's upstream is
   * allowed for the agent but is another project: its numbers may repeat the session's, so they are always qualified. When the branch's own MR lives
   * upstream and an added MR of the session's project has the same number, the added one is qualified too.
   */
  private bare(root: Sess, u: Sess): boolean {
    if (!u.cr) return false;
    if (u === root) return true;
    return root.res?.repo.path.toLowerCase() === u.cr.repo.path.toLowerCase() && root.cr?.number !== u.cr.number;
  }
  /** How tools, commands and the UI name a unit: its number in the session's own project, `group/project!number` in another. */
  refOf(root: Sess, u: Sess): string | undefined {
    const cr = u.cr; if (!cr) return undefined;
    return this.bare(root, u) ? String(cr.number) : `${cr.repo.path}!${cr.number}`;
  }
  /** The watched unit a ref names: a bare number or `!number` means this project's (or the upstream's), `group/project!number` any project. */
  private find(root: Sess, ref: number | string): Sess | undefined {
    const text = String(ref).trim();
    const q = /^(.+)!(\d+)$/.exec(text);
    const units = this.units(root);
    if (q) return units.find((u) => this.is(u, q[1]!, Number(q[2])));
    const n = Number(text.replace("!", ""));
    return Number.isInteger(n) ? units.find((u) => u.cr?.number === n && this.bare(root, u)) : undefined;
  }
  /**
   * Start watching another merge request in this session: by number in this project, `group/project!number`, or by address.
   * `by` says who asks. The agent is limited to this project, a fork's upstream and the projects the config allows (its tools run with the
   * user's token, and a prompt-injected comment must not reach an unrelated project); the user may add any project of the same forge host.
   */
  async track(id: string, ref: string | number, by: "user" | "agent" = "agent"): Promise<{ number: number; ref: string; project: string; title: string; url: string; state: string }> {
    const root = this.sess(id);
    const res = await this.d.resolve(root.dir);
    if (!res.ok) throw new Error(`cannot reach the forge for this directory: ${res.detail}`);
    if (!root.cr) await this.detect(root);
    // Only a well-formed project path is ever compared or looked up (no "..", empty or odd segments), so the check never depends on how the provider encodes it.
    // A project path in a `group/project!N` reference is limited for the agent; the address of a merge request (what a person pastes or an agent reads in a comment) is not: any project of the forge host.
    const allow = (path: string) => validProjectPath(path) && (by === "user" || this.local(root, path) || !!this.d.allowProject?.(path));
    const anyByAddress = this.d.agentAddressAnyProject?.() !== false;
    const allowAddress = (path: string) => validProjectPath(path) && (by === "user" || anyByAddress || allow(path));
    let repo: RepoRef; let number: number; let byAddress = false;
    const text = String(ref).trim();
    const q = /^([^\s/][^\s!]*)!(\d+)$/.exec(text);
    if (/^!?\d+$/.test(text)) { repo = res.repo; number = Number(text.replace("!", "")); }
    else if (q) {
      // The path is checked before the forge is asked anything about it.
      if (!validProjectPath(q[1]!)) throw new PermanentError(`not a valid project path: ${q[1]!.slice(0, 80)}`);
      if (!allow(q[1]!)) throw new PermanentError(this.refusal(root, res, q[1]!));
      const found = await res.provider.findRepo(q[1]!);
      if (!found) throw new Error(`project ${q[1]} not found (or no access)`);
      repo = found; number = Number(q[2]);
    } else {
      // Say which of the three things is wrong: not an address of a merge request, another host, or a project the agent may not watch.
      const parsed = res.provider.parseChangeRequestUrl?.(text);
      if (res.provider.parseChangeRequestUrl) {
        if (parsed === undefined) throw new Error(`not a merge request number, group/project!number or the address of a merge request (…/-/merge_requests/N): ${text.slice(0, 120)}`);
        if (parsed === "other-host") throw new PermanentError(`that merge request is on another GitLab host than this session's (${res.repo.host}): ${text.slice(0, 120)}`);
        if (!validProjectPath(parsed.path)) throw new PermanentError(`not a valid project path: ${parsed.path.slice(0, 80)}`);
        if (!allowAddress(parsed.path)) throw new PermanentError(this.refusal(root, res, parsed.path)); // the switch is off: an address is limited like a reference
      }
      const found = await res.provider.resolveChangeRequestUrl?.(text, allowAddress);
      if (!found) throw new Error(parsed && parsed !== "other-host" ? `project ${parsed.path} not found (or no access)` : `not a merge request number, group/project!number or an address of a merge request ${by === "user" ? "on this GitLab host" : "in a project autofix may watch"}: ${text.slice(0, 120)}`);
      repo = found.repo; number = found.number; byAddress = true;
    }
    const unit = await this.addUnit(root, res, repo, number, false, by, undefined, byAddress && anyByAddress);
    // The widening must be visible: the agent reached a project that is neither the session's own, a fork's upstream nor allowed in the config, by an address it was given.
    if (by === "agent" && byAddress && !this.local(root, repo.path) && !this.d.allowProject?.(repo.path)) {
      const msg = `The agent started watching MR ${repo.path}!${number} (${unit.cr?.title ?? ""}) by its web address. That project is not this session's, a fork's upstream or in watch.allowedProjects, so its events and comments now reach the agent. Remove it with /autofix remove ${repo.path}!${number}${anyByAddress ? ", or set watch.agentAddressAnyProject to false to stop the agent from doing this" : ""}.`;
      this.d.host.log("warn", msg); this.notice(root.id, `agent-add:${root.id}:${mk(repo.path, number)}`, "warning", msg);
    }
    this.cleared(`dropped:${root.id}:${mk(repo.path, number)}`);
    this.saveExtras(root);
    this.emit(root);
    return { number, ref: this.refOf(root, unit)!, project: repo.path, title: unit.cr!.title, url: unit.cr!.url, state: unit.cr!.state };
  }
  /** `!7` for a merge request of the session's project, `group/project!7` for another one, as in messages to the user. */
  private label(root: Sess, path: string, number: number): string { return root.res && root.res.repo.path.toLowerCase() === path.toLowerCase() ? `!${number}` : `${path}!${number}`; }
  private refusal(root: Sess, res: Extract<Resolved, { ok: true }>, path: string): string {
    return `only merge requests of this project (${res.repo.path})${this.d.allowProject ? " or an allowed project (config: watch.allowedProjects)" : ""} can be added by the agent by reference, not ${path}. ${this.d.agentAddressAnyProject?.() === false ? "Its web address is limited the same way (watch.agentAddressAnyProject is off)" : "Pass the web address of the merge request instead (any project of this GitLab host)"}, or the user can add it with /autofix add.`;
  }
  /** Stop watching a merge request that was added with track. The branch's own merge request cannot be removed. */
  untrack(id: string, ref: number | string, by: "user" | "agent" = "user") {
    const root = this.sess(id);
    const found = this.find(root, ref);
    const u = found === root ? undefined : found; // the branch's own merge request is not an added one: it falls through to "not one of the merge requests added"
    // What the user added is theirs to remove: a prompt-injected agent must not be able to stop watches the user set up.
    if (u && by === "agent" && (u.addedBy ?? "user") === "user") throw new Error(`MR ${String(ref).trim()} was added by the user, so only the user can remove it (/autofix remove).`);
    const i = u ? root.extras.indexOf(u) : -1;
    if (i < 0) {
      // A saved MR that is not restored yet can be removed too: drop it from the retry list and from what is saved.
      const text = String(ref).trim(); const q = /^(.+)!(\d+)$/.exec(text);
      const k = root.unrestored?.findIndex((x) => q ? mk(x.path, x.number) === mk(q[1]!, Number(q[2])) : x.number === Number(text.replace("!", "")) && !!root.res && mk(root.res.repo.path, x.number) === mk(x.path, x.number)) ?? -1;
      if (k < 0) throw new Error(`MR ${text} is not one of the merge requests added to this session`);
      if (by === "agent" && (root.unrestored![k]!.by ?? "user") === "user") throw new Error(`MR ${text} was added by the user, so only the user can remove it (/autofix remove).`);
      const [gone] = root.unrestored!.splice(k, 1); root.restoreTries?.delete(mk(gone!.path, gone!.number));
      this.cleared(`agent-add:${root.id}:${mk(gone!.path, gone!.number)}`); this.cleared(`restore:${root.id}:${mk(gone!.path, gone!.number)}`);
      this.saveExtras(root); this.emit(root);
      return;
    }
    const [x] = root.extras.splice(i, 1); this.stop(x!); x!.enabled = false;
    if (x!.mrKey) this.releaseClaim(id, x!.mrKey);
    this.cleared(`agent-add:${id}:${mk(x!.pinnedRepo!.path, x!.pinned!)}`);
    this.saveExtras(root);
    this.emit(root);
  }
  /**
   * Who may add what is decided in `track` (the agent: this project, a fork's upstream, allowed projects; the user: any project of the host).
   * A merge request is identified by project and number (iids repeat across projects), so a number that is taken in the same project is refused.
   * A saved entry that is restored was allowed when it was added.
   */
  private async addUnit(root: Sess, res: Extract<Resolved, { ok: true }>, repo: RepoRef, number: number, restoring = false, by: "user" | "agent" = "agent", on?: boolean, byAddress = false): Promise<Sess> {
    // The branch's own MR must be known before the duplicate check: otherwise its number passes and both units would watch it.
    if (!root.cr && !restoring) await this.detect(root);
    if (!restoring && by === "agent" && !byAddress && !this.local(root, repo.path) && !this.d.allowProject?.(repo.path)) throw new PermanentError(this.refusal(root, res, repo.path));
    // Reserve the merge request before the first await: the agent may issue several add calls at once, and each must see the others.
    if (!root.adding) root.adding = new Set<string>();
    const adding = root.adding; const id = mk(repo.path, number);
    if (adding.has(id)) throw new PermanentError(`MR ${this.label(root, repo.path, number)} is already being added to this session`);
    adding.add(id);
    try { return await this.addUnitReserved(root, res, repo, number, restoring, by, on); } finally { adding.delete(id); }
  }
  private async addUnitReserved(root: Sess, res: Extract<Resolved, { ok: true }>, repo: RepoRef, number: number, restoring: boolean, by: "user" | "agent", on?: boolean): Promise<Sess> {
    const key = samePath(repo.path, res.repo.path) ? res.mrKey(number) : `${repo.host}/${repo.path}!${number}`;
    if (this.units(root).some((u) => u.mrKey === key || this.is(u, repo.path, number)) || (samePath(repo.path, res.repo.path) && root.cr?.number === number)) throw new PermanentError(`MR ${this.label(root, repo.path, number)} is already watched in this session`);
    // The user's add takes the merge request over (below); the agent's, and a restore, leave it where it is.
    if (by !== "user" || restoring) for (const o of this.s.values()) if (o !== root && this.units(o).some((u) => u.enabled && u.mrKey === key)) throw new Error(`MR ${this.label(root, repo.path, number)} is watched by another session`);
    let cr: ChangeRequest;
    try { cr = await res.provider.getChangeRequest(repo, number); }
    catch (e) { if (e instanceof HttpError && e.status === 404) throw new PermanentError(`merge request !${number} not found in ${repo.path}`); throw new Error(`could not read merge request !${number}: ${(e as any)?.message ?? e}`, { cause: e }); }
    if (restoring && cr.state !== "open") throw new EndedError();
    const u = this.newSess(root.id, root.dir);
    u.owner = root; u.addedBy = by; u.pinned = number; u.pinnedRepo = repo; // A saved state is kept; an old save without one follows the session: on at once when the session is on (it may come back late, or after enable()), else it waits for restore() to switch the session on.
    u.enabled = on !== undefined ? on : restoring ? root.enabled : this.anyOn(root); u.status = u.enabled ? "watching" : "off";
    u.followsSession = restoring && on === undefined && !root.enabled;
    await this.detect(u);
    if (!u.cr) throw new Error(`merge request !${cr.number} could not be watched (${u.detail ?? u.status})`);
    // Added by the user: it is switched on here. The agent does not take a merge request from another session.
    if (!restoring && u.enabled) {
      if (by === "agent" && this.claimedElsewhere(u) !== undefined) throw new Error(`MR ${this.label(root, repo.path, number)} is watched by another session`);
      if (by === "user") this.takeOver(u);
      if (this.watch(u, by === "user") && (u.status as Status) === "other-instance") u.status = "watching";
    }
    root.extras.push(u);
    if (this.d.autoStart) { if (u.enabled) this.schedule(u, 0); else this.ensureView(u); }
    return u;
  }

  // ---------- detection ----------
  private async detect(s: Sess) {
    const res = await this.d.resolve(s.dir);
    if (!res.ok) {
      s.res = undefined; s.cr = undefined; if (res.host) s.host = res.host;
      // A transport/HTTP failure during resolution must feed the backoff (error count, Retry-After), not just set a status.
      if (res.error !== undefined) { this.fail(s, res.error); return; }
      s.status = res.status; s.detail = res.detail; return;
    }
    s.res = res; s.branchKey = res.branchKey; s.host = res.repo.host;
    try {
      const cr = s.pinned ? await res.provider.getChangeRequest(s.pinnedRepo ?? res.repo, s.pinned) : await res.provider.findChangeRequest(res.repo, res.branch);
      if (!cr) { s.cr = undefined; s.status = s.enabled ? "no-mr" : "off"; s.detail = "no MR for this branch"; return; }
      // Keyed by the project the merge request belongs to (a fork's branch may have it upstream), as an added one is: one merge request, one claim.
      const upstream = !samePath((s.pinned ? (s.pinnedRepo ?? res.repo) : cr.repo).path, res.repo.path);
      const project = s.pinned ? (s.pinnedRepo ?? res.repo) : cr.repo;
      const key = upstream ? `${project.host}/${project.path}!${cr.number}` : res.mrKey(cr.number);
      if (upstream && !s.pinned && s.mrKey !== key) this.carryOver(res.mrKey(cr.number), key);
      const first = s.mrKey !== key;
      s.cr = cr; s.mrKey = key;
      if (first) { const st = this.d.persist.getMr(s.mrKey); s.queue = new EventQueue(st.handled); for (const e of st.waiting ?? []) s.queue.push(e); s.counter = new AttemptCounter(this.d.maxAttempts); s.counter.restore(st.failures.fingerprint, st.failures.count); s.lastGate = undefined; }
      if (cr.state === "open") this.reopened(s.mrKey);
      // Autofix cannot be on for a merged or closed merge request (switching on, restoring and the default all come through here); one that ends while watched is switched off by its event instead.
      if (cr.state !== "open" && s.enabled) { s.enabled = false; s.status = "off"; s.detail = `the merge request was ${cr.state}`; return; }
      if (s.enabled && !this.watch(s, false)) { s.status = "other-instance"; return; }
      s.status = !s.enabled ? "off" : s.counter.needsYou ? "needs-you" : s.working ? "working" : "watching";
      s.detail = undefined;
    } catch (e) { this.fail(s, e); }
  }

  /** A fork branch's upstream merge request used to be saved under the fork's path: what was handled there stays handled. */
  private carryOver(from: string, to: string) {
    const old = this.d.persist.getMr(from);
    if (!old.handled.length && !old.threads) return;
    this.updateMr(to, (st) => { if (!st.handled.length && !st.threads) Object.assign(st, old); });
  }

  /** An open merge request: a later merge or close is a new one to report. */
  private reopened(key: string) {
    this.cleared(`ended:${key}`);
    if (this.d.persist.getMr(key).handled.some((h) => h.startsWith("mr-state:"))) this.updateMr(key, (st) => { st.handled = st.handled.filter((h) => !h.startsWith("mr-state:")); });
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
      if (!this.mayWatch(s)) return;
      const { provider } = s.res;
      const cr = await provider.getChangeRequest(s.cr.repo, s.cr.number);
      s.cr = cr; s.errors = 0; s.retryAfter = undefined; s.lastPollOk = this.d.now!();
      this.cleared(`auth:${s.host ?? ""}`);
      if (cr.state === "open") this.reopened(s.mrKey);
      const pipes = await provider.listPipelines(cr.repo, cr.number);
      // One notion of "the pipeline" for the indicator and the agent alike: the pipeline of the MR (see mrPipeline).
      const head = mrPipeline(pipes, cr.headPipelineId, cr.headSha);
      s.pipelineStatus = head?.status; s.pipelineId = head?.id;
      await this.refreshView(s, cr, head);
      // Cheap gate: skip the heavy calls when nothing visible changed. Discussions are re-read every 5th tick regardless,
      // because `updated_at` after new notes is not verified on every GitLab version.
      // A conflict that cleared and came back on the same head commit (the target moved again) must reach the agent again: it gets a new epoch, hence a new event id.
      // While the forge is still computing mergeability the flag is unknown, not "clear".
      let known = this.d.persist.getMr(s.mrKey);
      if ((cr.hasConflicts && !known.sawConflict) || (!cr.hasConflicts && known.sawConflict && !cr.mergeCheckPending)) {
        known = this.updateMr(s.mrKey, (st) => {
          if (cr.hasConflicts) st.sawConflict = true;
          else if (st.sawConflict) { st.sawConflict = false; st.conflictEpoch = (st.conflictEpoch ?? 0) + 1; }
        });
      }
      const gate = `${cr.headSha}|${head?.id}:${head?.status}|${cr.updatedAt}|${cr.hasConflicts}|${known.conflictEpoch ?? 0}|${cr.state}`;
      const heavy = gate !== s.lastGate || s.ticks % 5 === 0;
      if (heavy) {
        const failedJobs: Snapshot["failedJobs"] = [];
        if (head?.status === "failed" && !known.handled.includes(`pipeline:${head.id}:failed`)) {
          for (const j of await provider.listJobs(cr.repo, head.id)) if (j.status === "failed" && !j.allowFailure) failedJobs.push({ ...j, logTail: await provider.jobLog(cr.repo, j.id, this.d.logTailLines!) });
        }
        const threads = await provider.listThreads(cr.repo, cr.number);
        await this.noteAuthors(s, threads);
        const resend = this.d.resend?.(s.dir) ?? NO_RESEND;
        // Read what is saved only now, after the forge answered: a delivery may have saved something meanwhile.
        const st = this.updateMr(s.mrKey, (st) => {
          const legacy = legacyNoteIds(st.handled);
          st.threads ??= {};
          for (const t of threads) if (t.notes.length) st.threads[t.id] = observeThread(st.threads[t.id], t, legacy, resend);
        });
        const events = buildEvents({ cr, headPipeline: head, failedJobs, threads }, new Set([...st.handled, ...s.queue.handledIds()]), { headPipelineStatus: st.pipeline, approved: st.approved, hadFailure: st.hadFailure, conflictEpoch: st.conflictEpoch, threads: st.threads, resend });
        for (const e of await this.mute(s, events)) if (s.queue.push(e)) s.lastEventAt = this.d.now!();
        const waiting = s.queue.waiting().filter(onlyOnce);
        this.updateMr(s.mrKey, (st) => { if (waiting.length) st.waiting = [...(st.waiting ?? []).filter((w) => !waiting.some((e) => e.id === w.id)), ...waiting].slice(-20); if (cr.approved !== undefined) st.approved = cr.approved; if (head) st.pipeline = { id: head.id, status: head.status }; st.headSha = cr.headSha; st.mrState = cr.state; st.resolvedThreads = threads.filter((t) => t.resolvable && t.resolved).map((t) => t.id).slice(-200); });
      }
      s.lastGate = gate; // only after the whole read worked: a failed one is tried again
      if (!s.working && s.status !== "needs-you") s.status = "watching";
      await this.flush(s);
    } catch (e) { this.fail(s, e); } finally { s.polling = false; this.emit(s); }
  }
  private async followBranch(s: Sess) {
    const res = await this.d.resolve(s.dir);
    if (!res.ok || res.branchKey === s.branchKey) return;
    this.d.host.log("info", `branch changed: ${s.branchKey} -> ${res.branchKey}`);
    if (s.mrKey) { this.d.lock?.release(s.mrKey); this.releaseClaim(s.id, s.mrKey); }
    s.cr = undefined; s.res = undefined; s.mrKey = undefined; s.pinned = undefined; s.ci = undefined; s.stats = undefined; s.pipelineStatus = undefined; s.pipelineId = undefined; s.lastGate = undefined; s.jobs = undefined; s.jobsKey = undefined; s.cid = undefined; s.unres = undefined; s.unresFailedAt = undefined;
    const want = this.wants(s.id, res.branchKey);
    if (s.enabled && !want) { s.enabled = false; s.status = "off"; }
    else if (!s.enabled && want) { s.enabled = true; }
    await this.detect(s); // the added merge requests keep their own state: the branch's remembered choice is only about its own merge request
    if (s.enabled) await this.giveWay(s); // following a branch is no switching on: another session keeps its merge request
    // The new branch's own MR may be one that is already added: keep the added one out, or both units would watch it.
    const own = (s as Sess).cr; // detect() set it; the assignments above narrowed it to undefined
    if (own) {
      const clash = s.extras.filter((x) => this.is(x, own.repo.path, own.number) || (x.mrKey !== undefined && x.mrKey === s.mrKey));
      for (const x of clash) { this.stop(x); x.enabled = false; s.extras.splice(s.extras.indexOf(x), 1); }
      if (clash.length) this.saveExtras(s);
    }
  }
  /** Poll for display only: no events are queued or delivered, and nothing is written to the persisted MR state. */
  private async viewTick(s: Sess) {
    if (!s.cr || !s.res) await this.detect(s);
    if (!s.cr || !s.res) return;
    const { provider } = s.res;
    const cr = await provider.getChangeRequest(s.cr.repo, s.cr.number);
    s.cr = cr; s.errors = 0; s.retryAfter = undefined; s.lastPollOk = this.d.now!();
    // An added MR that is off is dropped too once it is merged or closed (an on one is dropped through its event).
    if (s.owner && cr.state !== "open") { this.dropEnded(s, `MR ${this.refOf(s.owner, s) ?? `!${cr.number}`} was ${cr.state}, so it is no longer watched.`); return; }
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
    // The comment count is the number of unresolved threads. The thread list is read again when the MR changed (or its comment count did), and at least once a minute, as a resolved thread does not always touch `updated_at`.
    const ukey = `${cr.updatedAt}|${cr.commentCount}`;
    // A failed read is not retried on every poll (each added merge request does this too): once a minute at most, so a rate-limited or failing forge is not asked more often because of it.
    const now = this.d.now!();
    if ((!s.unres || s.unres.key !== ukey || now - s.unres.at > 60_000) && (s.unresFailedAt === undefined || now - s.unresFailedAt >= 60_000)) {
      try { s.unres = { key: ukey, at: now, n: (await p.listThreads(cr.repo, cr.number)).filter((t) => t.resolvable && !t.resolved).length }; s.unresFailedAt = undefined; }
      catch (e) { s.unresFailedAt = now; this.d.host.log("debug", `thread count failed: ${e}`); }
    }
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
      if (was !== "auth-expired" && !s.owner) this.notice(s.id, `auth:${s.host ?? ""}`, "error", "GitLab authentication expired. Run /autofix login.");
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
  /** The rule that mutes an event, if one does. */
  private async muting(s: Sess, rules: Rules, e: AutofixEvent): Promise<{ rule: FilterRule; type: EventType; author?: string } | undefined> {
    const type = eventType(e);
    if (!type) return undefined; // merged or closed cannot be muted
    const starter = e.kind === "thread" ? e.starter : undefined;
    const rule = rules.event(type) ?? (starter ? rules.thread({ author: starter.author, body: starter.body, bot: rules.needsBots && (await this.isBot(s, starter.author, starter.authorId)) }) : undefined);
    return rule ? { rule, type, ...(starter ? { author: starter.author } : {}) } : undefined;
  }
  private async isBot(s: Sess, username: string, id?: number): Promise<boolean> {
    try { return !!(await s.res?.provider.isBot?.({ id, username })); } catch (e) { this.d.host.log("debug", `bot check for ${username} failed: ${e}`); return false; }
  }
  /** The authors of the latest comments, for the settings panel to mute in one click. */
  private async noteAuthors(s: Sess, threads: { notes: { author: string; authorId?: number; isSelf: boolean }[] }[]) {
    if (!this.d.persist.noteAuthors) return;
    const seen = new Map<string, number | undefined>();
    for (const t of threads) for (const n of t.notes) if (!n.isSelf && n.author) seen.set(n.author, n.authorId);
    const authors: Author[] = [];
    for (const [username, id] of [...seen].slice(-10)) authors.push({ username, bot: await this.isBot(s, username, id) });
    if (authors.length) this.d.persist.noteAuthors(authors);
  }
  /**
   * Takes out what is muted: it is marked handled (so removing the rule later replays nothing) and logged, and never reaches the agent.
   * Returns the events that are not muted.
   */
  private async mute(s: Sess, events: AutofixEvent[]): Promise<AutofixEvent[]> {
    const rules = this.d.rules?.(s.dir);
    if (!rules || !events.length || !s.cr) return events;
    const live: AutofixEvent[] = [];
    const muted = new Map<AutofixEvent, { rule: FilterRule; type: EventType; author?: string }>();
    for (const e of events) { const why = await this.muting(s, rules, e); if (why) muted.set(e, why); else live.push(e); }
    if (!muted.size) return live;
    const claimed = this.claimEvents(s, [...muted.keys()]);
    s.queue.remove(new Set([...muted.keys()].map((e) => e.id)));
    // A muted pass still ends the fix rounds; a muted failure never counted one.
    if (claimed.events.some((e) => e.kind === "pipeline-passed")) { s.counter.onPass(); this.cleared(`needs-you:${s.mrKey}:`); if (s.status === "needs-you") s.status = "watching"; this.persistMr(s); }
    const mr = s.owner && !this.bare(s.owner, s) ? `${s.cr.repo.path}!${s.cr.number}` : `!${s.cr.number}`;
    const log = claimed.events.map((e) => { const w = muted.get(e)!; this.d.host.log("info", `muted ${w.type} of MR ${mr} by rule ${w.rule.id} (${ruleLabel(w.rule)})`); return { at: this.d.now!(), mr, type: w.type, ...(w.author ? { author: w.author } : {}), rule: ruleLabel(w.rule), ruleId: w.rule.id }; });
    if (log.length) this.d.persist.addMuted?.(log);
    return live;
  }
  /**
   * Marks events handled, as one step over the shared state: of everything watching this merge request, only one gets each event. Returns the
   * ones that were still news, and a way to give them back when they could not be delivered.
   */
  private claimEvents(s: Sess, events: AutofixEvent[]): { events: AutofixEvent[]; giveBack(which: AutofixEvent[]): void } {
    const claimed: AutofixEvent[] = [];
    const before = new Map<string, ThreadRecord>();
    const resend = this.d.resend?.(s.dir) ?? NO_RESEND;
    this.updateMr(s.mrKey!, (st) => {
      for (const e of events) {
        if (e.kind === "thread" && e.notes) {
          const record = st.threads?.[e.threadId] ?? { max: 0, hashes: {} };
          if (!news(record, e.notes, resend)) continue;
          before.set(e.threadId, record);
          st.threads = { ...st.threads, [e.threadId]: markThread(record, e.notes) };
        } else if (e.id.startsWith("mr-state:")) { /* reported once per cause, not handled for good */ }
        else if (st.handled.includes(e.id)) continue;
        else st.handled.push(e.id);
        claimed.push(e);
      }
      if (st.waiting) st.waiting = st.waiting.filter((w) => !events.some((e) => e.id === w.id));
    });
    return {
      events: claimed,
      giveBack: (which) => this.updateMr(s.mrKey!, (st) => {
        for (const e of which) {
          if (e.kind === "thread" && before.has(e.threadId)) st.threads = { ...st.threads, [e.threadId]: before.get(e.threadId)! };
          else st.handled = st.handled.filter((h) => h !== e.id);
          if (onlyOnce(e)) st.waiting = [...(st.waiting ?? []), e];
        }
      }),
    };
  }
  private async flush(s: Sess) {
    if (!s.enabled || !s.cr || !s.mrKey || this.gone(s)) return;
    if (!s.queue.waiting().length || !this.mayWatch(s)) return;
    // In "needs you" only the failure that hit the cap is held back: a pass, a different failure, threads and conflicts still flow.
    // A thread a human resolved while the event waited must not be delivered: re-check right before sending, and send its newest text.
    const resolvedThreads = new Set<string>();
    if (this.free(s) && s.queue.hasThreadEvents()) {
      try {
        const threads = new Map((await s.res!.provider.listThreads(s.cr.repo, s.cr.number)).map((t) => [t.id, t]));
        const deleted = new Set<string>();
        for (const e of s.queue.waiting()) {
          if (e.kind !== "thread") continue;
          const t = threads.get(e.threadId);
          if (!t?.notes.length) deleted.add(e.id);
          else if (t.resolved) resolvedThreads.add(t.id);
          else s.queue.push(threadEvent(t));
        }
        s.queue.remove(deleted);
      } catch (e) { this.d.host.log("warn", `thread re-check failed: ${e}`); }
    }
    // A rule added while the events waited applies to them too.
    if (this.free(s)) await this.mute(s, s.queue.waiting());
    const cur = { headSha: s.cr.headSha, pipelineId: s.pipelineId, resolvedThreads, latestPipelinePassedForHead: s.pipelineStatus === "success" };
    if (this.gone(s) || !s.enabled) return; // removed or switched off while the forge was asked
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
    if (done && s.owner) { s.working = false; this.dropEnded(s, (done as any).text); return; }
    // The branch's own MR ended: only it is switched off; the added merge requests that are still open keep being watched.
    if (done) { s.working = false; this.persistMr(s); this.updateMr(s.mrKey!, (st) => { delete st.waiting; }); this.notice(s.id, `ended:${s.mrKey}`, "info", (done as any).text); this.disable(s.id, undefined, { extras: false }); return; }
    const claim = this.claimEvents(s, batch);
    if (!claim.events.length) { s.working = false; return; } // another watcher sent them
    const rounds = { fingerprint: s.counter.fingerprint, count: s.counter.rounds };
    const failed = claim.events.find((e): e is Extract<AutofixEvent, { kind: "pipeline-failed" }> => e.kind === "pipeline-failed");
    let toSend = claim.events;
    if (failed) {
      const fp = fingerprint(failed.jobs);
      if (s.status === "needs-you" && fp === s.counter.fingerprint) {
        // The same failure is still there after the cap: do not act on it again, and do not repeat the notification.
        toSend = toSend.filter((e) => e.kind !== "pipeline-failed");
      } else if (s.counter.recordFailure(fp)) {
        s.status = "needs-you";
        toSend = toSend.filter((e) => e.kind !== "pipeline-failed");
        if (this.notice(s.id, `needs-you:${s.mrKey}:${fp}`, "error", `Autofix needs you: the same failure survived ${this.d.maxAttempts} fix rounds on MR !${s.cr.number}.`)) {
          try { await s.res!.provider.postComment(s.cr.repo, s.cr.number, withMarker(`opencode-autofix stopped after ${this.d.maxAttempts} failed fix rounds for this failure and needs a human.`)); } catch { /* reported via status */ }
        }
      } else {
        if (s.counter.rounds === 1) this.cleared(`needs-you:${s.mrKey}:`);
        if (s.status === "needs-you") s.status = "watching"; // a different failure: the fingerprint change reset the counter (spec section 3)
      }
    }
    if (claim.events.some((e) => e.kind === "pipeline-passed")) { s.counter.onPass(); this.cleared(`needs-you:${s.mrKey}:`); if (s.status === "needs-you") s.status = "watching"; } // a pass resets the counter
    this.persistMr(s, claim.events.some((e) => e.kind === "pipeline-failed"));
    if (!toSend.length || this.gone(s)) { s.working = false; return; } // nothing to send, or removed while the needs-you comment was in flight
    const text = renderBatch(toSend, { number: s.cr.number, branch: s.cr.sourceBranch, headSha: s.cr.headSha, url: s.cr.url, tailLines: this.d.logTailLines!, tool: s.owner ? { mr: this.refOf(s.owner, s)! } : undefined, project: s.owner && !this.bare(s.owner, s) ? s.cr.repo.path : undefined });
    s.working = true; if (s.status !== "needs-you") s.status = "working";
    try {
      await this.d.host.deliver(s.id, `autofix-${toSend.map((e) => e.id).join(",").slice(0, 60)}-${this.d.now!()}`, text, `autofix: ${toSend.map((e) => e.kind).join(", ")}`);
      this.cleared(`delivery:${s.id}`);
    } catch (e) {
      s.working = false; this.d.host.log("error", `delivery failed: ${e}`);
      // Nothing was sent: give the events back, so they are sent later, once.
      claim.giveBack(toSend); s.queue.requeue(toSend);
      if (failed) { s.counter.restore(rounds.fingerprint, rounds.count); this.persistMr(s); }
      // Not silent: tell the user once why nothing reaches the agent (status keeps the reason).
      s.detail = `delivery to the agent failed: ${String((e as any)?.message ?? e).slice(0, 160)}`;
      this.notice(s.id, `delivery:${s.id}`, "error", `Autofix could not deliver an event to the agent (${s.detail}). See /autofix status.`);
    }
  }
  /** An added MR ended (merged or closed): tell the user, stop watching it, drop it from the list and from what is saved; the session keeps going. */
  private dropEnded(s: Sess, text: string) {
    const o = s.owner; if (!o || !o.extras.includes(s)) return;
    this.persistMr(s); this.stop(s); s.enabled = false; s.status = "off";
    if (s.mrKey) this.releaseClaim(o.id, s.mrKey);
    o.extras.splice(o.extras.indexOf(s), 1); this.saveExtras(o);
    this.notice(o.id, `ended:${s.mrKey}`, "warning", text); this.emit(o);
  }
  private persistMr(s: Sess, failedNow = false) {
    if (!s.mrKey) return;
    // The handled ids are written by claimEvents alone.
    this.updateMr(s.mrKey, (st) => { st.failures = { fingerprint: s.counter.fingerprint, count: s.counter.rounds }; st.hadFailure = failedNow || (st.hadFailure && s.counter.rounds > 0); });
  }

  // ---------- status and tools ----------
  report(id: string) {
    const s = this.sess(id);
    return { status: s.status, detail: s.detail, host: s.res?.hostNote, mr: s.cr ? { number: s.cr.number, title: s.cr.title, url: s.cr.url } : undefined, added: s.extras.filter((x) => x.cr).map((x) => ({ number: x.cr!.number, ref: this.refOf(s, x)!, title: x.cr!.title, url: x.cr!.url, enabled: x.enabled })), pipeline: s.pipelineStatus, lastPollOk: s.lastPollOk, attempts: s.counter.rounds, maxAttempts: this.d.maxAttempts, enabled: s.enabled, errors: s.errors, retryAfter: s.retryAfter };
  }
  private entry(u: Sess): MrEntry | undefined {
    const cr = u.cr; if (!cr) return undefined;
    const root = this.root(u);
    return { mr: { number: cr.number, ref: this.refOf(root, u), ...(this.bare(root, u) ? {} : { project: cr.repo.path }), added: !!u.owner, title: cr.title, url: cr.url, state: cr.state, additions: u.stats?.additions, deletions: u.stats?.deletions, comments: u.unres?.n, enabled: u.enabled }, ci: u.ci?.state ?? "unknown", ciLabel: u.ci?.label ?? "no pipeline", ciDetail: u.cid };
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
  private tool(id: string, mr?: number | string) {
    const root = this.sess(id);
    const s = mr === undefined || (typeof mr === "number" && root.cr?.number === mr) ? root : this.find(root, mr);
    if (!s) throw new Error(`MR ${mr} is not watched in this session. Add it with autofix_add_mr first (use group/project!number for another project).`);
    if (!s.enabled) throw new Error(`autofix is off for ${s === root ? "this branch's merge request" : `MR ${mr}`}. Ask the user to turn it on (/autofix on), or call autofix_enable.`);
    if (!s.cr || !s.res) throw new Error("no merge request is being watched for this branch.");
    return { s, p: s.res.provider, cr: s.cr, root };
  }
  async mrStatus(id: string, mr?: number | string) {
    const { s, p, cr, root } = this.tool(id, mr);
    const [pipes, threads] = await Promise.all([p.listPipelines(cr.repo, cr.number), p.listThreads(cr.repo, cr.number)]);
    const others = this.units(root).filter((x) => x.cr && x !== s).map((x) => ({ mr: this.refOf(root, x), title: x.cr!.title, url: x.cr!.url, state: x.cr!.state }));
    const rules = this.d.rules?.(s.dir);
    const unresolvedThreads = [];
    for (const t of threads.filter((t) => t.resolvable && !t.resolved)) {
      const muted = !!rules && !!(await this.muting(s, rules, threadEvent(t)));
      unresolvedThreads.push({ id: t.id, file: t.file, line: t.line, last: t.notes[t.notes.length - 1]?.body.slice(0, 300), ...(muted ? { muted: true } : {}) });
    }
    return { mr: { number: cr.number, project: cr.repo.path, title: cr.title, url: cr.url, state: cr.state, head: cr.headSha, conflicts: cr.hasConflicts }, pipelines: pipes.slice(0, 5), unresolvedThreads, ...(others.length ? { otherMergeRequests: others } : {}) };
  }
  /** The comment threads of one merge request of the session, for the UI's review view (a display call: it works with autofix off). */
  async threads(id: string, mr?: number | string) {
    const root = this.sess(id);
    const s = mr === undefined ? root : this.find(root, mr);
    if (!s?.cr || !s.res) throw new Error("no such merge request in this session.");
    return (await s.res.provider.listThreads(s.cr.repo, s.cr.number)).map((t) => ({ id: t.id, resolved: t.resolved, resolvable: t.resolvable, file: t.file, line: t.line, endLine: t.endLine, notes: t.notes.map((n) => ({ id: n.id, author: n.author, name: n.name, avatarUrl: n.avatarUrl, body: stripMarker(n.body), updatedAt: n.updatedAt, url: `${s.cr!.url}#note_${n.id}` })) }));
  }
  async jobLog(id: string, jobId: number, lines: number, mr?: number | string) { const { p, cr } = this.tool(id, mr); return p.jobLog(cr.repo, jobId, Math.min(Math.max(lines, 1), 5000)); }
  async reply(id: string, threadId: string, body: string, mr?: number | string) { const { p, cr } = this.tool(id, mr); await p.reply(cr.repo, cr.number, threadId, withMarker(body)); }
  async resolveThread(id: string, threadId: string, mr?: number | string) { const { p, cr } = this.tool(id, mr); await p.resolveThread(cr.repo, cr.number, threadId); }
  async comment(id: string, body: string, mr?: number | string) { const { p, cr } = this.tool(id, mr); await p.postComment(cr.repo, cr.number, withMarker(body)); }
}
