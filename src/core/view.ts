// What the sidebar shows (neutral: no host or forge types). Pure functions, unit tested.
import type { Job, Pipeline } from "./provider";

/** unknown: hollow gray | running: blue breathing | stuck: static yellow | running-failing: red breathing | failed: static red | passed: static green */
export type CiState = "unknown" | "running" | "stuck" | "running-failing" | "failed" | "passed";

export interface MrView {
  number: number; title: string; url: string; state: "open" | "merged" | "closed";
  additions?: number; deletions?: number;
}
export interface Summary {
  enabled: boolean; status: string; detail?: string;
  mr?: MrView; ci: CiState; ciLabel: string;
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
