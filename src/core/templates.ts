// Message templates in one file so they are easy to tune (spec section 8).
import type { AutofixEvent } from "./events";
import { redact } from "./redact";

export interface MessageContext { number: number; branch: string; headSha: string; url: string; tailLines: number; /** set for a merge request that was added to the session (not the branch's own): its tools need the number */ tool?: { mr: string | number }; /** the project of an added merge request that is in another project than the session's */ project?: string }

const PIPELINE_STEPS = `What to do:
1. Sync first: git fetch, and rebase or pull if the branch is behind its remote.
2. Find the cause, fix it, and run the relevant checks locally if practical.
3. Commit and push normally. Do not force-push.
4. Post a short summary with autofix_comment.
If the cause is unclear or the fix is outside this MR's scope, say so with autofix_comment instead of guessing.`;

const CONFLICT_STEPS = `What to do:
1. git fetch, then rebase the branch onto the target branch and resolve the conflicts.
2. Run the relevant checks locally if practical.
3. Push with --force-with-lease (the only force push allowed). Never push to the target branch.
4. Post a short summary with autofix_comment.`;

const THREAD_STEPS = `What to do: change the code if the comment asks for it, then reply in the thread with autofix_reply.
Resolve the thread with autofix_resolve_thread ONLY when your change fixes the point. A question gets an answer and no resolve.
If the comment is ambiguous, reply with a clarifying question instead of guessing.`;

export function renderBatch(events: AutofixEvent[], c: MessageContext): string {
  const added = c.tool ? `\nThis merge request was added to the session: pass mr: ${/^\d+$/.test(String(c.tool.mr)) ? c.tool.mr : JSON.stringify(c.tool.mr)} to every autofix_* tool.${c.project ? ` It belongs to project ${c.project}, not to this session's own project: its code is in a different repository, so clone or locate that repository before changing anything.` : ""} Branch ${c.branch} is not necessarily the checked-out one: check it out (a separate git worktree if the current checkout has other work) before changing code.` : "";
  const head = `[opencode-autofix] MR ${c.project ? `${c.project}!` : "!"}${c.number} (branch ${c.branch}, head ${c.headSha.slice(0, 7)})\n${c.url}${added}`;
  const blocks: string[] = [];
  for (const e of events) {
    if (e.kind === "conflict") blocks.push(`Merge conflict: ${e.source} cannot merge into ${e.target}.${e.files?.length ? `\nConflicting files: ${e.files.join(", ")}` : ""}\n\n${CONFLICT_STEPS}`);
    else if (e.kind === "pipeline-failed") {
      const jobs = e.jobs.map((j) => `- ${j.name} (stage: ${j.stage}) ${j.url}\n  --- last ${c.tailLines} lines of the log ---\n${j.logTail.split("\n").map((l) => "  " + l).join("\n")}`).join("\n");
      blocks.push(`Pipeline #${e.pipelineId} failed.\n\nFailed jobs:\n${jobs}\n\n${PIPELINE_STEPS}\nFor more log lines use autofix_job_log.`);
    } else if (e.kind === "thread") {
      const where = e.file ? `${e.file}${e.line ? `:${e.line}` : ""}` : "MR discussion";
      blocks.push(`Review thread ${e.threadId} (${where}), latest from ${e.author}:${e.diffHunk ? `\n\`\`\`diff\n${e.diffHunk}\n\`\`\`` : ""}\n${e.text}\n\n${THREAD_STEPS}`);
    } else if (e.kind === "pipeline-passed") blocks.push(`Pipeline #${e.pipelineId} passed: ${e.url}. Continue any pending comment work.`);
    else blocks.push(e.text);
  }
  return redact(`${head}\n\n${blocks.join("\n\n---\n\n")}`); // nothing credential-shaped reaches the model (spec section 6)
}
