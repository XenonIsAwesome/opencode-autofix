// Turn a provider snapshot into events (spec sections 3 and 7). Pure and testable.
import type { ChangeRequest, Job, Pipeline, Thread } from "./provider";
import { eventIds, type AutofixEvent } from "./events";
import { legacyNoteIds, news, noteRefs, NO_RESEND, observeThread, type Resend, type ThreadRecord } from "./threads";

export const MARKER = "<!-- opencode-autofix -->";
/** The note as a person reads it: without the hidden marker the plugin puts at the end of its own comments. */
export const stripMarker = (body: string) => body.split(MARKER).join("").trim();
export const withMarker = (body: string) => (body.includes(MARKER) ? body : `${body.trimEnd()}\n\n${MARKER}`);

export interface Snapshot {
  cr: ChangeRequest;
  headPipeline?: Pipeline; // the MR's pipeline
  failedJobs: (Job & { logTail: string })[]; // only meaningful when the head pipeline failed
  threads: Thread[];
}
export interface PrevView { headPipelineStatus?: { id: number; status: string }; approved?: boolean; hadFailure: boolean; conflictEpoch?: number; /** what is remembered per thread (a thread without a record is judged as never seen) */ threads?: Record<string, ThreadRecord>; resend?: Resend }

/** The event for a thread as it reads now: every comment, and who started it (what filters judge). */
export function threadEvent(t: Thread): Extract<AutofixEvent, { kind: "thread" }> {
  const first = t.notes[0]!;
  const last = [...t.notes].reverse().find((n) => !n.body.includes(MARKER)) ?? first;
  return {
    kind: "thread", id: eventIds.thread(t.id), threadId: t.id, author: last.author, text: t.notes.map((n) => `${n.author}: ${stripMarker(n.body)}`).join("\n\n"),
    file: t.file ?? undefined, line: t.line, diffHunk: t.diffHunk,
    notes: noteRefs(t), starter: { author: first.author, authorId: first.authorId, body: stripMarker(first.body) },
  };
}

export function buildEvents(s: Snapshot, handled: ReadonlySet<string>, prev: PrevView): AutofixEvent[] {
  const out: AutofixEvent[] = [];
  const { cr } = s;
  if (cr.state !== "open") return [{ kind: "notice", id: eventIds.mrState(cr.state), text: `The merge request was ${cr.state}. Autofix is switched off.` }];

  if (cr.hasConflicts) out.push({ kind: "conflict", id: eventIds.conflict(cr.headSha, prev.conflictEpoch), headSha: cr.headSha, source: cr.sourceBranch, target: cr.targetBranch });

  const p = s.headPipeline;
  // The pipeline of the merge request counts (the caller picks it with mrPipeline: head commit or merge ref only).
  if (p) {
    if (p.status === "failed") {
      const blocking = s.failedJobs.filter((j) => !j.allowFailure && j.status === "failed");
      if (blocking.length) out.push({ kind: "pipeline-failed", id: eventIds.pipeline(p.id, "failed"), pipelineId: p.id, sha: p.sha, headSha: cr.headSha, jobs: blocking.map((j) => ({ name: j.name, stage: j.stage, url: j.url, logTail: j.logTail })) });
    } else if (p.status === "success") {
      const transitioned = prev.headPipelineStatus && prev.headPipelineStatus.status !== "success";
      if (transitioned || prev.hadFailure) out.push({ kind: "pipeline-passed", id: eventIds.pipeline(p.id, "success"), pipelineId: p.id, sha: p.sha, url: p.url });
    }
  }

  const resend = prev.resend ?? NO_RESEND;
  const legacy = legacyNoteIds(handled);
  for (const t of s.threads) {
    if (!t.notes.length || (t.resolvable && t.resolved)) continue;
    const record = prev.threads?.[t.id] ?? observeThread(undefined, t, legacy, resend);
    if (news(record, noteRefs(t), resend)) out.push(threadEvent(t)); // our own notes are never news
  }

  // An approvals read that failed is "unknown": it says nothing.
  if (prev.approved !== undefined && cr.approved !== undefined && prev.approved !== cr.approved) out.push({ kind: "notice", id: `approval:${cr.approved}:${cr.updatedAt}`, text: cr.approved ? "The merge request was approved." : "Approval was removed from the merge request." });
  return out.filter((e) => !handled.has(e.id));
}
