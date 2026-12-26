import type { ChangeRequest, DiffStats, ForgeProvider, Job, Pipeline, ProviderCapabilities, RepoRef, Thread } from "../core/provider";
import { Http } from "../http";

const enc = encodeURIComponent;

function mapPipelineStatus(s: string): Pipeline["status"] {
  if (["pending", "created", "waiting_for_resource", "preparing", "scheduled"].includes(s)) return "pending";
  if (s === "running") return "running";
  if (s === "success") return "success";
  if (s === "failed") return "failed";
  if (s === "canceled" || s === "canceling") return "canceled";
  return "other";
}

export class GitLabProvider implements ForgeProvider {
  readonly capabilities: ProviderCapabilities = { detailedMergeStatus: true, headPipeline: true, etag: false, resolveThread: true };
  private ids = new Map<string, { id: number; forkedFrom?: { id: number; path: string } }>();
  private me?: { id: number; username: string };
  private bots = new Map<string, boolean>(); // answers of GitLab
  private botRetry = new Map<string, number>(); // when a user that could not be read may be asked about again
  constructor(private http: Http, readonly baseUrl: string) {}

  private async user() {
    if (!this.me) this.me = (await this.http.request("GET", "/user")).data;
    return this.me as { id: number; username: string };
  }
  async currentUser() { return (await this.user()).username as string; }

  /** `GET /users/:id` says `bot`; when it cannot be read or has no such field, the names GitLab gives token bots decide, and it is asked again later. */
  async isBot(user: { id?: number; username: string }): Promise<boolean> {
    const known = this.bots.get(user.username);
    if (known !== undefined) return known;
    const byName = /^(project|group)_\d+_bot(\d*|_[0-9a-z]+)$/i.test(user.username);
    if (user.id === undefined || Date.now() < (this.botRetry.get(user.username) ?? 0)) return byName;
    try {
      const { data } = await this.http.request("GET", `/users/${user.id}`);
      if (typeof data?.bot === "boolean") { this.bots.set(user.username, data.bot); return data.bot; }
    } catch { /* not permanent: asked again after the pause */ }
    this.botRetry.set(user.username, Date.now() + 5 * 60_000);
    return byName;
  }

  private async project(repo: RepoRef) {
    let p = this.ids.get(repo.path);
    if (!p) {
      const d = (await this.http.request("GET", `/projects/${enc(repo.path)}`)).data;
      p = { id: d.id, forkedFrom: d.forked_from_project ? { id: d.forked_from_project.id, path: d.forked_from_project.path_with_namespace } : undefined };
      this.ids.set(repo.path, p);
    }
    return p;
  }

  async findRepo(path: string): Promise<RepoRef | undefined> {
    const repo = { host: new URL(this.baseUrl).host, path };
    try { await this.project(repo); return repo; } catch (e: any) { if (e.status === 404) return undefined; throw e; }
  }

  /** `https://host[/prefix]/group/project/-/merge_requests/12` on this instance -> repo and number. Sub-path instances: the prefix of baseUrl is dropped. */
  parseChangeRequestUrl(url: string): { path: string; number: number } | "other-host" | undefined {
    let u: URL; try { u = new URL(url.trim()); } catch { return undefined; }
    const base = new URL(this.baseUrl);
    const m = /^(.+?)\/-\/merge_requests\/(\d+)(?:\/|$)/.exec(u.pathname.replace(/^\//, ""));
    if (!m) return undefined;
    if (u.host.toLowerCase() !== base.host.toLowerCase()) return "other-host";
    const prefix = base.pathname.replace(/^\/|\/$/g, "");
    return { path: prefix && m[1]!.startsWith(prefix + "/") ? m[1]!.slice(prefix.length + 1) : m[1]!, number: Number(m[2]) };
  }
  async resolveChangeRequestUrl(url: string, allow: string[] | ((projectPath: string) => boolean)): Promise<{ repo: RepoRef; number: number } | undefined> {
    const parsed = this.parseChangeRequestUrl(url);
    if (!parsed || parsed === "other-host") return undefined;
    const { path } = parsed;
    if (!(typeof allow === "function" ? allow(path) : allow.some((a) => a.toLowerCase() === path.toLowerCase()))) return undefined; // before any lookup of a project that is not allowed
    const repo = await this.findRepo(path);
    return repo ? { repo, number: parsed.number } : undefined;
  }

  /** The branch's open merge request; when it has none, the most recent merged or closed one, so the sidebar still shows what became of it. */
  async findChangeRequest(repo: RepoRef, branch: string): Promise<ChangeRequest | undefined> {
    const proj = await this.project(repo);
    const search = async (state: "opened" | "all") => {
      const found: ChangeRequest[] = [];
      const query = { state, source_branch: branch, order_by: "updated_at", sort: "desc" };
      const own = await this.http.request("GET", `/projects/${proj.id}/merge_requests`, { query });
      for (const m of own.data) found.push(this.mapMr(repo, m));
      if (proj.forkedFrom) {
        const up = { host: repo.host, path: proj.forkedFrom.path };
        const r = await this.http.request("GET", `/projects/${proj.forkedFrom.id}/merge_requests`, { query });
        for (const m of r.data) if (m.source_project_id === proj.id) found.push(this.mapMr(up, m));
      }
      found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return found[0];
    };
    return (await search("opened")) ?? (await search("all"));
  }

  async getChangeRequest(repo: RepoRef, number: number): Promise<ChangeRequest> {
    const proj = await this.project(repo);
    const { data } = await this.http.request("GET", `/projects/${proj.id}/merge_requests/${number}`);
    const cr = this.mapMr(repo, data);
    try {
      const a = (await this.http.request("GET", `/projects/${proj.id}/merge_requests/${number}/approvals`)).data;
      cr.approved = !!a.approved;
    } catch { /* unknown: approvals are optional (CE has no approval rules on some versions), and a failed read must not read as "not approved" */ }
    return cr;
  }

  private mapMr(repo: RepoRef, m: any): ChangeRequest {
    const state = m.state === "merged" ? "merged" : m.state === "closed" ? "closed" : "open";
    const conflicts = m.detailed_merge_status ? m.detailed_merge_status === "conflict" : m.has_conflicts ?? m.merge_status === "cannot_be_merged";
    return { repo, number: m.iid, title: m.title, url: m.web_url, state, sourceBranch: m.source_branch, targetBranch: m.target_branch, headSha: m.sha ?? m.diff_refs?.head_sha ?? "", updatedAt: m.updated_at, hasConflicts: !!(m.has_conflicts ?? conflicts), mergeCheckPending: ["checking", "unchecked", "preparing"].includes(m.detailed_merge_status) || ["checking", "unchecked"].includes(m.merge_status) || undefined, commentCount: typeof m.user_notes_count === "number" ? m.user_notes_count : undefined, headPipelineId: m.head_pipeline?.id ?? m.pipeline?.id };
  }

  async listPipelines(repo: RepoRef, number: number): Promise<Pipeline[]> {
    const proj = await this.project(repo);
    const list = await this.http.paginate(`/projects/${proj.id}/merge_requests/${number}/pipelines`, {}, 2);
    return list.map((p) => ({ id: p.id, sha: p.sha, ref: p.ref, status: mapPipelineStatus(p.status), url: p.web_url }));
  }

  async listJobs(repo: RepoRef, pipelineId: number): Promise<Job[]> {
    const proj = await this.project(repo);
    const jobs = await this.http.paginate(`/projects/${proj.id}/pipelines/${pipelineId}/jobs`);
    return jobs.map((j) => ({ id: j.id, name: j.name, stage: j.stage, url: j.web_url, allowFailure: !!j.allow_failure, status: j.status, createdAt: j.created_at, stuck: j.stuck === true }));
  }

  async diffStats(repo: RepoRef, number: number): Promise<DiffStats | undefined> {
    const proj = await this.project(repo);
    let files: any[];
    try { files = await this.http.paginate(`/projects/${proj.id}/merge_requests/${number}/diffs`, {}, 30); }
    catch (e: any) {
      if (e.status !== 404) throw e;
      // GitLab < 15.7 has no /diffs: the deprecated /changes returns everything in one object.
      files = (await this.http.request("GET", `/projects/${proj.id}/merge_requests/${number}/changes`)).data?.changes ?? [];
    }
    let additions = 0, deletions = 0;
    for (const f of files) for (const l of String(f.diff ?? "").split("\n")) {
      if (l.startsWith("+") && !l.startsWith("+++")) additions++;
      else if (l.startsWith("-") && !l.startsWith("---")) deletions++;
    }
    return { additions, deletions };
  }

  async jobLog(repo: RepoRef, jobId: number, tailLines: number): Promise<string> {
    const proj = await this.project(repo);
    const { data } = await this.http.request("GET", `/projects/${proj.id}/jobs/${jobId}/trace`, { text: true });
    // Job logs can echo secrets (a leaked env var, a token in a URL): scrub them before they can reach the model.
    return this.http.redactText(String(data).split("\n").slice(-tailLines).join("\n"));
  }

  async listThreads(repo: RepoRef, number: number): Promise<Thread[]> {
    const proj = await this.project(repo);
    const me = (await this.user()).username;
    const ds = await this.http.paginate(`/projects/${proj.id}/merge_requests/${number}/discussions`);
    const out: Thread[] = [];
    for (const d of ds) {
      const notes = (d.notes as any[]).filter((n) => !n.system);
      if (!notes.length) continue;
      const first = notes[0];
      out.push({
        id: d.id, resolvable: !!first.resolvable, resolved: first.resolvable ? notes.every((n) => !n.resolvable || n.resolved) : false,
        file: first.position?.new_path ?? first.position?.old_path, line: first.position?.line_range?.start?.new_line ?? first.position?.new_line ?? first.position?.old_line ?? undefined, endLine: first.position?.line_range?.end?.new_line ?? first.position?.line_range?.end?.old_line ?? undefined,
        notes: notes.map((n) => ({ id: n.id, author: n.author?.username ?? "", authorId: typeof n.author?.id === "number" ? n.author.id : undefined, name: typeof n.author?.name === "string" && n.author.name ? n.author.name : undefined, avatarUrl: this.avatar(n.author?.avatar_url), body: this.http.redactText(String(n.body ?? "")), updatedAt: n.updated_at, isSelf: n.author?.username === me })),
      });
    }
    return out;
  }

  /** A user's picture as an absolute http(s) address (GitLab sends a path for pictures it hosts itself), else undefined. */
  private avatar(u: unknown): string | undefined {
    if (typeof u !== "string" || !u) return undefined;
    try { const a = new URL(u, new URL(this.baseUrl).origin); return a.protocol === "http:" || a.protocol === "https:" ? a.href : undefined; } catch { return undefined; }
  }

  async postComment(repo: RepoRef, number: number, body: string) {
    const proj = await this.project(repo);
    await this.http.request("POST", `/projects/${proj.id}/merge_requests/${number}/notes`, { body: { body } });
  }
  async reply(repo: RepoRef, number: number, threadId: string, body: string) {
    const proj = await this.project(repo);
    await this.http.request("POST", `/projects/${proj.id}/merge_requests/${number}/discussions/${threadId}/notes`, { body: { body } });
  }
  async resolveThread(repo: RepoRef, number: number, threadId: string) {
    const proj = await this.project(repo);
    await this.http.request("PUT", `/projects/${proj.id}/merge_requests/${number}/discussions/${threadId}`, { body: { resolved: true } });
  }
}
