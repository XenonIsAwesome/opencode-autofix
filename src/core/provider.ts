// Neutral forge interface (spec section 4). No GitLab terms here: change request, number, thread.
export interface ProviderCapabilities {
  detailedMergeStatus: boolean;
  headPipeline: boolean;
  etag: boolean;
  resolveThread: boolean;
}
export interface RepoRef { host: string; path: string } // path = "group/sub/project"
export interface ChangeRequest {
  repo: RepoRef; // where the change request lives (the upstream project for fork MRs)
  number: number; title: string; url: string;
  state: "open" | "merged" | "closed";
  sourceBranch: string; targetBranch: string;
  headSha: string; updatedAt: string;
  /** The pipeline the forge reports as the change request's current pipeline (GitLab: head_pipeline), when it says so. */
  headPipelineId?: number;
  hasConflicts: boolean; /** the forge has not finished computing whether it merges (GitLab: checking, unchecked): hasConflicts is then not to be trusted as "clear" */ mergeCheckPending?: boolean; /** undefined: unknown (not asked, or the read failed) */ approved?: boolean;
  /** Number of comments (notes written by people, not system notes) on the change request, when the forge reports it (GitLab: user_notes_count). */
  commentCount?: number;
}
export interface Pipeline { id: number; sha: string; /** git ref the pipeline ran on (GitLab: refs/merge-requests/N/merge for merged-results pipelines) */ ref?: string; status: "pending" | "running" | "success" | "failed" | "canceled" | "other"; url: string }
export interface Job { id: number; name: string; stage: string; url: string; allowFailure: boolean; status: string; createdAt?: string; stuck?: boolean }
export interface DiffStats { additions: number; deletions: number }
export interface ThreadNote { id: number; author: string; /** the forge's id of the author */ authorId?: number; /** display name, when the forge has one */ name?: string; /** address of the author's picture (http or https), when there is one */ avatarUrl?: string; body: string; updatedAt: string; isSelf: boolean }
export interface Thread { id: string; resolved: boolean; resolvable: boolean; file?: string; line?: number; /** last line of a multi-line comment */ endLine?: number; diffHunk?: string; notes: ThreadNote[] }

export interface ForgeProvider {
  readonly capabilities: ProviderCapabilities;
  /** Resolve a project path to a repo, or undefined when it does not exist or is not visible. */
  findRepo(path: string): Promise<RepoRef | undefined>;
  currentUser(): Promise<string>;
  /** Is this account a bot (an access token or a service account), not a person? Without it, no author counts as one. */
  isBot?(user: { id?: number; username: string }): Promise<boolean>;
  findChangeRequest(repo: RepoRef, branch: string): Promise<ChangeRequest | undefined>;
  getChangeRequest(repo: RepoRef, number: number): Promise<ChangeRequest>;
  /** Splits a merge request address into project path and number without asking the forge anything: "other-host" when it is on another host than this forge, undefined when it is no merge request address. */
  parseChangeRequestUrl?(url: string): { path: string; number: number } | "other-host" | undefined;
  /**
   * Parse the web address of a change request on this forge into its repo and number, or undefined when it is not one of this forge or not in one of `allowedPaths`.
   * SECURITY BOUNDARY: the address comes from the agent (it can be written in a review comment by anyone), so a project that `allow` (a list of project paths, or a predicate) rejects
   * must be refused before any lookup of it. Which projects `allow` lets through is the controller's trust decision: for the agent, any project of this forge's host unless
   * `watch.agentAddressAnyProject` is false (then the same projects as for a `group/project!N` reference); for the user, always any project of the host. Everything the agent
   * does with a merge request it adds (reading it, its CI logs and comments, replying, resolving threads) runs with the user's token.
   */
  resolveChangeRequestUrl?(url: string, allow: string[] | ((projectPath: string) => boolean)): Promise<{ repo: RepoRef; number: number } | undefined>;
  /** Added/removed line counts of the change request (cheap to skip: optional). */
  diffStats?(repo: RepoRef, number: number): Promise<DiffStats | undefined>;
  listPipelines(repo: RepoRef, number: number): Promise<Pipeline[]>;
  listJobs(repo: RepoRef, pipelineId: number): Promise<Job[]>;
  jobLog(repo: RepoRef, jobId: number, tailLines: number): Promise<string>;
  listThreads(repo: RepoRef, number: number): Promise<Thread[]>;
  postComment(repo: RepoRef, number: number, body: string): Promise<void>;
  reply(repo: RepoRef, number: number, threadId: string, body: string): Promise<void>;
  resolveThread(repo: RepoRef, number: number, threadId: string): Promise<void>;
}
