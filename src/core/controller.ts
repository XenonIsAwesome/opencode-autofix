// The core: watches one change request per enabled session, queues events until the session is idle,
// delivers one coalesced message, and exposes the agent tools. No opencode or GitLab types here.
import { HttpError } from "../http";
import { AttemptCounter, fingerprint } from "./attempts";
import { buildEvents, withMarker, type Snapshot } from "./detect";
import { EventQueue, type AutofixEvent } from "./events";
import type { ChangeRequest, ForgeProvider, Job, Pipeline, RepoRef } from "./provider";
import { DEFAULT_POLL, nextDelayMs, type PollConfig } from "./scheduler";
import { renderBatch } from "./templates";
import { deriveCi, mrPipeline, type CiState, type Summary } from "./view";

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
  ci?: { state: CiState; label: string }; stats?: { sha: string; additions: number; deletions: number }; viewedAt?: number; lastEmit?: string;
}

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
    const s = this.sess(id); if (s.enabled) return;
    const res = await this.d.resolve(s.dir);
    if (res.ok && this.d.persist.getToggle(id, res.branchKey)) await this.enable(id);
  }
  dirOf(id: string): string { return this.sess(id).dir; }
  attach(id: string, dir: string) {
    if (this.s.has(id)) return;
    this.s.set(id, { id, dir, enabled: false, status: "off", queue: new EventQueue(), counter: new AttemptCounter(this.d.maxAttempts), idle: true, working: false, ticks: 0, errors: 0, lastEventAt: 0, abort: new AbortController(), polling: false });
  }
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
    this.emit(s);
    if (this.d.autoStart) this.schedule(s, 0);
    return s.status;
  }
  disable(id: string, why?: string) {
    const s = this.sess(id);
    this.stop(s); s.enabled = false; s.status = "off";
    if (s.branchKey) this.d.persist.setToggle(id, s.branchKey, false);
    this.d.host.notify(id, "info", why ?? "Autofix off.");
    this.emit(s); this.ensureView(s);
  }
  private stop(s: Sess) {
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
    if (idle) { if (s.working) { s.working = false; if (s.status === "working") s.status = "watching"; } void this.flush(s); }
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
      const cr = s.pinned ? await res.provider.getChangeRequest(res.repo, s.pinned) : await res.provider.findChangeRequest(res.repo, res.branch);
      if (!cr) { s.cr = undefined; s.status = s.enabled ? "no-mr" : "off"; s.detail = "no open MR for this branch"; return; }
      const first = s.mrKey !== res.mrKey(cr.number);
      s.cr = cr; s.mrKey = res.mrKey(cr.number);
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
      if (s.cr && s.res && s.ticks % 6 === 0) await this.followBranch(s);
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
    s.cr = undefined; s.res = undefined; s.mrKey = undefined; s.pinned = undefined; s.ci = undefined; s.stats = undefined; s.pipelineStatus = undefined; s.pipelineId = undefined; s.lastGate = undefined;
    const want = this.d.persist.getToggle(s.id, res.branchKey);
    if (s.enabled && !want) { s.enabled = false; s.status = "off"; this.d.host.notify(s.id, "info", `Autofix is off on branch ${res.branch}.`); }
    else if (!s.enabled && want) { s.enabled = true; this.d.host.notify(s.id, "info", `Autofix is on for branch ${res.branch}.`); }
    await this.detect(s);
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
    let jobs: Job[] | undefined;
    if (head && (head.status === "running" || head.status === "pending")) {
      try { jobs = await p.listJobs(cr.repo, head.id); } catch (e) { this.d.host.log("debug", `job list for view failed: ${e}`); }
    }
    s.ci = deriveCi(head, jobs, this.d.now!());
    if (p.diffStats && s.stats?.sha !== cr.headSha) {
      try { const st = await p.diffStats(cr.repo, cr.number); if (st) s.stats = { sha: cr.headSha, ...st }; } catch (e) { this.d.host.log("debug", `diff stats failed: ${e}`); }
    }
  }
  private emit(s: Sess) {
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
      if (was !== "auth-expired") this.d.host.notify(s.id, "error", "GitLab authentication expired. Run /autofix login.");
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
  private async flush(s: Sess) {
    if (!s.enabled || !s.cr || !s.mrKey) return;
    // In "needs you" only the failure that hit the cap is held back: a pass, a different failure, threads and conflicts still flow.
    // A thread a human resolved while the event waited must not be delivered: re-check right before sending.
    const resolvedThreads = new Set<string>();
    if (s.idle && !s.working && s.queue.hasThreadEvents()) {
      try { for (const t of await s.res!.provider.listThreads(s.cr.repo, s.cr.number)) if (t.resolved) resolvedThreads.add(t.id); }
      catch (e) { this.d.host.log("warn", `thread re-check failed: ${e}`); }
    }
    const cur = { headSha: s.cr.headSha, pipelineId: s.pipelineId, resolvedThreads, latestPipelinePassedForHead: s.pipelineStatus === "success" };
    const batch = s.queue.take(s.idle && !s.working, cur);
    if (!batch) return;
    // Merged or closed: switch off and tell the user; nothing goes to the agent.
    const done = batch.find((e) => e.kind === "notice" && e.id.startsWith("mr-state:"));
    if (done) { this.persistMr(s); this.disable(s.id, (done as any).text); this.d.host.notify(s.id, "warning", (done as any).text); return; }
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
    if (!toSend.length) return;
    const text = renderBatch(toSend, { number: s.cr.number, branch: s.cr.sourceBranch, headSha: s.cr.headSha, url: s.cr.url, tailLines: this.d.logTailLines! });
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
    return { status: s.status, detail: s.detail, host: s.res?.hostNote, mr: s.cr ? { number: s.cr.number, title: s.cr.title, url: s.cr.url } : undefined, pipeline: s.pipelineStatus, lastPollOk: s.lastPollOk, attempts: s.counter.rounds, maxAttempts: this.d.maxAttempts, enabled: s.enabled, errors: s.errors, retryAfter: s.retryAfter };
  }
  private summarize(s: Sess): Summary {
    const cr = s.cr;
    return {
      enabled: s.enabled, status: s.status, detail: s.detail,
      mr: cr ? { number: cr.number, title: cr.title, url: cr.url, state: cr.state, additions: s.stats?.additions, deletions: s.stats?.deletions } : undefined,
      ci: s.ci?.state ?? "unknown", ciLabel: s.ci?.label ?? "no pipeline",
    };
  }
  /** What the sidebar shows. Calling it marks the session as viewed, which keeps display-only polling alive while autofix is off. */
  view(id: string): Summary {
    const s = this.sess(id);
    const first = s.viewedAt === undefined || !this.viewing(s);
    s.viewedAt = this.d.now!();
    // A UI asking means someone is looking: refresh now when the data is older than 10 s (or never fetched).
    if (this.d.autoStart && (first || this.d.now!() - (s.lastPollOk ?? 0) > 10_000)) { if (s.enabled) { if (!s.polling) void this.tick(s); } else this.schedule(s, 0); }
    return this.summarize(s);
  }
  private tool(id: string) {
    const s = this.sess(id);
    if (!s.enabled) throw new Error("autofix is off for this session. Ask the user to run /autofix on.");
    if (!s.cr || !s.res) throw new Error("no merge request is being watched for this branch.");
    return { s, p: s.res.provider, cr: s.cr };
  }
  async mrStatus(id: string) {
    const { p, cr } = this.tool(id);
    const [pipes, threads] = await Promise.all([p.listPipelines(cr.repo, cr.number), p.listThreads(cr.repo, cr.number)]);
    return { mr: { number: cr.number, title: cr.title, url: cr.url, state: cr.state, head: cr.headSha, conflicts: cr.hasConflicts }, pipelines: pipes.slice(0, 5), unresolvedThreads: threads.filter((t) => t.resolvable && !t.resolved).map((t) => ({ id: t.id, file: t.file, line: t.line, last: t.notes[t.notes.length - 1]?.body.slice(0, 300) })) };
  }
  async jobLog(id: string, jobId: number, lines: number) { const { p, cr } = this.tool(id); return p.jobLog(cr.repo, jobId, Math.min(Math.max(lines, 1), 5000)); }
  async reply(id: string, threadId: string, body: string) { const { p, cr } = this.tool(id); await p.reply(cr.repo, cr.number, threadId, withMarker(body)); }
  async resolveThread(id: string, threadId: string) { const { p, cr } = this.tool(id); await p.resolveThread(cr.repo, cr.number, threadId); }
  async comment(id: string, body: string) { const { p, cr } = this.tool(id); await p.postComment(cr.repo, cr.number, withMarker(body)); }
}
