// Event identity, staleness and coalescing (spec sections 7 and 8).
import type { NoteRef } from "./threads";

export type AutofixEvent =
  | { kind: "conflict"; id: string; headSha: string; source: string; target: string; files?: string[] }
  | { kind: "pipeline-failed"; id: string; pipelineId: number; sha: string; /** MR head commit when the failure was detected */ headSha: string; jobs: { name: string; stage: string; url: string; logTail: string }[] }
  | { kind: "pipeline-passed"; id: string; pipelineId: number; sha: string; url: string }
  | { kind: "thread"; id: string; threadId: string; /** who wrote the latest comment */ author: string; text: string; file?: string; line?: number; diffHunk?: string; notes?: NoteRef[]; starter?: { author: string; authorId?: number; body: string } }
  | { kind: "notice"; id: string; text: string };

export const eventIds = {
  pipeline: (id: number, status: string) => `pipeline:${id}:${status}`,
  /** A thread is not handled by this id but by its note ids (threads.ts): the id only keeps one waiting event per thread. */
  thread: (id: string) => `thread:${id}`,
  conflict: (headSha: string, epoch = 0) => (epoch ? `conflict:${headSha}:${epoch}` : `conflict:${headSha}`),
  mrState: (state: string) => `mr-state:${state}`,
};

const ORDER: Record<AutofixEvent["kind"], number> = { conflict: 0, "pipeline-failed": 1, thread: 2, "pipeline-passed": 3, notice: 3 };

export interface CurrentState { headSha: string; /** id of the MR's current pipeline */ pipelineId?: number; resolvedThreads: Set<string>; latestPipelinePassedForHead: boolean }

/** Drop events that went stale while waiting, then order: conflict, failed pipeline, threads, notices. De-duplicates by id. */
export function coalesce(pending: AutofixEvent[], now: CurrentState): AutofixEvent[] {
  const seen = new Set<string>();
  const live = pending.filter((e) => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    // A failure is stale once the MR head moved on (a push), the MR has a newer pipeline, or its current pipeline passed.
    if (e.kind === "pipeline-failed" && (e.headSha !== now.headSha || (now.pipelineId !== undefined && e.pipelineId !== now.pipelineId) || now.latestPipelinePassedForHead)) return false;
    if (e.kind === "conflict" && e.headSha !== now.headSha) return false;
    if (e.kind === "thread" && now.resolvedThreads.has(e.threadId)) return false;
    return true;
  });
  return live.map((e, i) => ({ e, i })).sort((a, b) => ORDER[a.e.kind] - ORDER[b.e.kind] || a.i - b.i).map((x) => x.e);
}

/** Events that are not "handled for good" by their id: a thread gets news again, and a merged or closed MR may be reopened and end again. */
const repeats = (e: AutofixEvent) => e.id.startsWith("thread:") || e.id.startsWith("mr-state:");

/** Delivery queue: one batch in flight, hold while the session is busy. */
export class EventQueue {
  private pending: AutofixEvent[] = [];
  private handled = new Set<string>();
  constructor(handled: Iterable<string> = []) { for (const h of handled) this.handled.add(h); }
  /** True when the event is new to the queue. A waiting event of the same id is replaced, so it is sent with the newest text. */
  push(e: AutofixEvent): boolean {
    if (this.handled.has(e.id)) return false;
    const i = this.pending.findIndex((p) => p.id === e.id);
    if (i >= 0) { this.pending[i] = e; return false; }
    this.pending.push(e);
    return true;
  }
  /** Returns the batch to deliver, or undefined while busy or empty. Marks events handled on delivery, not on completion. */
  take(sessionIdle: boolean, now: CurrentState): AutofixEvent[] | undefined {
    if (!sessionIdle) return undefined;
    const batch = coalesce(this.pending, now);
    this.pending = [];
    if (!batch.length) return undefined;
    for (const e of batch) if (!repeats(e)) this.handled.add(e.id);
    return batch;
  }
  /** A delivery failed: they wait again. */
  requeue(events: AutofixEvent[]) { for (const e of events) { this.handled.delete(e.id); this.push(e); } }
  /** Drop waiting events (muted meanwhile, or gone). */
  remove(ids: ReadonlySet<string>) { this.pending = this.pending.filter((p) => !ids.has(p.id)); }
  waiting(): AutofixEvent[] { return [...this.pending]; }
  hasThreadEvents(): boolean { return this.pending.some((e) => e.kind === "thread"); }
  handledIds(): string[] { return [...this.handled]; }
}
