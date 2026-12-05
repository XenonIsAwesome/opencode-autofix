// What the sidebar shows (neutral: no host or forge types). Pure functions, unit tested.
import type { Job, Pipeline } from "./provider";

/** unknown: hollow gray | running: blue breathing | stuck: static yellow | running-failing: red breathing | failed: static red | passed: static green */
export type CiState = "unknown" | "running" | "stuck" | "running-failing" | "failed" | "passed";

export interface MrView {
  number: number; title: string; url: string; state: "open" | "merged" | "closed";
  additions?: number; deletions?: number;
  /** Comments written by people on the merge request (shown as a bubble with a number after the diff stats). */
  comments?: number;
  /** Autofix is on for this merge request (each is switched on and off by itself); absent from an older plugin version (use the summary's `enabled`). */
  enabled?: boolean;
  /** How a tool or command names it: the number in the session's own project, `group/project!number` in another. Absent from an older plugin version (use `number`). */
  ref?: string;
  /** The project of a merge request that is not in the session's own project (cross-project); absent for the project's own. */
  project?: string;
  /** Added to the session (by the user or the agent), not the branch's own: can be removed from the list. */
  added?: boolean;
}
/** One job of the MR's pipeline, as the CI popover lists it. */
export interface CiJob { name: string; url: string }
/** What the CI popover (desktop) and panel (TUI) show: the failed jobs, a count per bucket and the pipeline address. */
export interface CiDetail {
  pipelineUrl?: string;
  failed: CiJob[];
  counts: { inProgress: number; passed: number; skipped: number; failed: number; allowedToFail: number };
}
/** One watched merge request with its CI. A session shows one entry per merge request (the branch's own, then the ones the agent added). */
export interface MrEntry { mr: MrView; ci: CiState; ciLabel: string; ciDetail?: CiDetail }
export interface Summary {
  enabled: boolean; status: string; detail?: string;
  /** The branch's merge request (the first entry of `mrs`); kept so a UI that only knows one MR keeps working. */
  mr?: MrView; ci: CiState; ciLabel: string; ciDetail?: CiDetail;
  /** Every merge request of the session, the branch's own first. Absent from an older plugin version. */
  mrs?: MrEntry[];
}

/** A merged-results pipeline runs on the MR's merge ref, i.e. on a commit that is not the branch head. */
const MERGE_REF = /^refs\/merge-requests\/\d+\/merge$/;

/**
 * Is this pipeline a pipeline of the MR's current state? It ran on the head commit, or on the merge ref (merged results).
 * Anything else belongs to an older commit and is stale (spec section 3: "pipelines for older commits are stale").
 * Residual: a merged-results pipeline of the previous push still counts until GitLab creates the next one.
 */
export function isCurrentPipeline(p: Pipeline, headSha: string): boolean {
  return p.sha === headSha || (p.ref !== undefined && MERGE_REF.test(p.ref));
}

/**
 * The pipeline of the merge request, shown by the CI indicator and followed by the agent: among the current pipelines,
 * the one the forge names as the MR's pipeline (GitLab head_pipeline), else the newest. It is not matched on the head
 * commit alone, because merge-request and merged-results pipelines run on another commit.
 */
export function mrPipeline(pipes: Pipeline[], headPipelineId: number | undefined, headSha: string): Pipeline | undefined {
  const cur = pipes.filter((p) => isCurrentPipeline(p, headSha));
  return cur.find((p) => p.id === headPipelineId) ?? [...cur].sort((a, b) => b.id - a.id)[0];
}

export const STUCK_AFTER_MS = 10 * 60_000;

/**
 * CI indicator state of a change request's pipeline (see mrPipeline).
 * - no pipeline, or finished without a verdict (canceled/skipped/manual): unknown
 * - pending or running: running; stuck when a job is flagged stuck, or has waited for a runner longer than `stuckAfterMs`
 * - pending or running and a job already failed with allow_failure off: running-failing
 * - finished: passed or failed
 */
export function deriveCi(pipeline: Pipeline | undefined, jobs: Job[] | undefined, now: number, stuckAfterMs = STUCK_AFTER_MS): { state: CiState; label: string } {
  if (!pipeline) return { state: "unknown", label: "no pipeline" };
  if (pipeline.status === "success") return { state: "passed", label: "pipeline passed" };
  if (pipeline.status === "failed") return { state: "failed", label: "pipeline failed" };
  if (pipeline.status === "pending" || pipeline.status === "running") {
    const bad = (jobs ?? []).filter((j) => j.status === "failed" && !j.allowFailure);
    if (bad.length) return { state: "running-failing", label: `running, ${bad.length} job${bad.length > 1 ? "s" : ""} failed (${bad.map((j) => j.name).slice(0, 3).join(", ")})` };
    const waiting = (jobs ?? []).filter((j) => (j.status === "pending" || j.status === "created") && (j.stuck || (j.status === "pending" && j.createdAt && now - Date.parse(j.createdAt) > stuckAfterMs)));
    if (waiting.length) return { state: "stuck", label: `stuck: ${waiting[0]!.name} is waiting for a runner` };
    return { state: "running", label: pipeline.status === "pending" ? "pipeline pending" : "pipeline running" };
  }
  return { state: "unknown", label: `pipeline ${pipeline.status}` };
}

const IN_PROGRESS = new Set(["running", "pending", "created", "preparing", "waiting_for_resource", "waiting_for_callback", "scheduled"]);
const SKIPPED = new Set(["skipped", "canceled", "canceling", "manual"]);

/**
 * Buckets of the pipeline's jobs for the CI popover. A failed job with allow_failure on does not fail the pipeline,
 * so it counts apart (`allowedToFail`) and is not listed as failed.
 */
export function ciDetail(pipeline: Pipeline | undefined, jobs: Job[] | undefined): CiDetail | undefined {
  if (!pipeline) return undefined;
  const counts = { inProgress: 0, passed: 0, skipped: 0, failed: 0, allowedToFail: 0 };
  const failed: CiJob[] = [];
  for (const j of jobs ?? []) {
    if (j.status === "failed") { if (j.allowFailure) counts.allowedToFail++; else { counts.failed++; failed.push({ name: j.name, url: j.url }); } }
    else if (j.status === "success") counts.passed++;
    else if (IN_PROGRESS.has(j.status)) counts.inProgress++;
    else if (SKIPPED.has(j.status)) counts.skipped++;
  }
  return { pipelineUrl: pipeline.url || undefined, failed, counts };
}
