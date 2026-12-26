// Stateful fake GitLab REST for end-to-end tests that do not need a real instance.
export interface FakeWorld {
  mr: any; pipelines: any[]; jobs: Record<number, any[]>; traces: Record<number, string>;
  discussions: any[]; diffs: any[]; posted: { path: string; body: any }[]; calls: string[];
  /** Fault injection: every request answers this status (with Retry-After when set) until cleared. */
  fault?: { status: number; retryAfter?: number }; faultHits?: number[];
  approved?: boolean; approvalsFail?: boolean;
  /** the session's project g/p is a fork of g/up, which holds the merge request */
  fork?: boolean;
  /** accounts for GET /users/:id (by id); an unknown id answers 404 */
  users?: Record<number, { username: string; bot?: boolean }>;
  /** answers of the discussions endpoint are held back this long (ms) */
  slowThreads?: number;
}
export function newWorld(): FakeWorld {
  return {
    mr: { iid: 7, title: "Fix it", web_url: "", state: "opened", source_branch: "feat", target_branch: "main", sha: "sha1", updated_at: "2026-01-01T00:00:00Z", has_conflicts: false, detailed_merge_status: "mergeable", source_project_id: 1 },
    pipelines: [], jobs: {}, traces: {}, discussions: [], diffs: [{ new_path: "a.ts", diff: "@@ -1,2 +1,3 @@\n-old\n+new\n+more\n ctx\n" }], posted: [], calls: [],
  };
}
export function startFakeGitLab(w: FakeWorld, port = 0) {
  const server = Bun.serve({
    port,
    async fetch(req) {
      const u = new URL(req.url); let p = u.pathname.replace("/api/v4", "");
      // Any other merge request number behaves like a copy of the first one (own title and branch), so a session can hold several.
      const other = /^\/projects\/1\/merge_requests\/(\d+)(\/.*)?$/.exec(p); const extra = other && Number(other[1]) !== w.mr.iid ? Number(other[1]) : undefined;
      if (extra !== undefined && other) p = `/projects/1/merge_requests/${w.mr.iid}${other[2] ?? ""}`;
      if (w.fork) {
        if (p === "/projects/g%2Fp") return Response.json({ id: 1, forked_from_project: { id: 2, path_with_namespace: "g/up" } });
        if (p === "/projects/g%2Fup") return Response.json({ id: 2 });
        if (p === "/projects/1/merge_requests") return Response.json([]);
        if (p === "/projects/2/merge_requests") return Response.json(u.searchParams.get("source_branch") === w.mr.source_branch ? [w.mr] : []);
        p = p.replace(/^\/projects\/2\//, "/projects/1/");
      }
      w.calls.push(`${req.method} ${p}`);
      if (w.fault) { (w.faultHits ??= []).push(Date.now()); return new Response("{}", { status: w.fault.status, headers: w.fault.retryAfter ? { "retry-after": String(w.fault.retryAfter) } : {} }); }
      const j = (o: any) => Response.json(o);
      w.mr.web_url = `http://127.0.0.1:${server.port}/g/p/-/merge_requests/7`;
      if (req.method === "POST" && p === "/__world") { const b: any = await req.json(); for (const k of ["mr", "pipelines", "jobs", "diffs"]) if (b[k] !== undefined) (k === "mr" ? Object.assign(w.mr, b.mr) : ((w as any)[k] = b[k])); return j({ ok: true }); }
      if (p === "/user") return j({ id: 1, username: "bot" });
      const us = /^\/users\/(\d+)$/.exec(p); if (us) { const found = w.users?.[+us[1]!]; return found ? j({ id: +us[1]!, ...found }) : new Response("{}", { status: 404 }); }
      if (p === "/projects/g%2Fp") return j({ id: 1 });
      if (p === "/projects/1/merge_requests") return j([w.mr]);
      if (p === "/projects/1/merge_requests/7") return j(extra === undefined ? w.mr : { ...w.mr, iid: extra, title: `${w.mr.title} (copy ${extra})`, source_branch: `other-${extra}`, web_url: w.mr.web_url.replace(/\/7$/, `/${extra}`) });
      if (p === "/projects/1/merge_requests/7/approvals") { return w.approvalsFail ? new Response("{}", { status: 500 }) : j({ approved: !!w.approved }); }
      if (p === "/projects/1/merge_requests/7/diffs") return j(w.diffs);
      if (p === "/projects/1/merge_requests/7/pipelines") return j(w.pipelines);
      const pj = /^\/projects\/1\/pipelines\/(\d+)\/jobs$/.exec(p); if (pj) return j(w.jobs[+pj[1]] ?? []);
      const tr = /^\/projects\/1\/jobs\/(\d+)\/trace$/.exec(p); if (tr) return new Response(w.traces[+tr[1]] ?? "");
      if (p === "/projects/1/merge_requests/7/discussions") { const now = structuredClone(w.discussions); if (w.slowThreads) await new Promise((r) => setTimeout(r, w.slowThreads)); return j(now); }
      if (req.method === "POST" && p === "/projects/1/merge_requests/7/notes") { const b = await req.json(); w.posted.push({ path: p, body: b }); return j({ id: 900 + w.posted.length }); }
      const dn = /^\/projects\/1\/merge_requests\/7\/discussions\/([^/]+)\/notes$/.exec(p);
      if (req.method === "POST" && dn) { const b: any = await req.json(); w.posted.push({ path: p, body: b }); const d = w.discussions.find((x) => x.id === dn[1]); d?.notes.push({ id: 800 + w.posted.length, body: b.body, author: { username: "bot" }, updated_at: new Date().toISOString(), resolvable: true, resolved: false }); return j({ id: 1 }); }
      const dr = /^\/projects\/1\/merge_requests\/7\/discussions\/([^/]+)$/.exec(p);
      if (req.method === "PUT" && dr) { const b: any = await req.json(); w.posted.push({ path: p, body: b }); const d = w.discussions.find((x) => x.id === dr[1]); d?.notes.forEach((n: any) => (n.resolved = !!b.resolved)); return j({}); }
      return new Response("{}", { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, port: server.port, stop: () => server.stop(true) };
}
