import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GitLabProvider } from "../../src/gitlab/provider";
import { Http, HttpError } from "../../src/http";

let server: ReturnType<typeof Bun.serve>;
let base = "";
const calls: string[] = [];
let tokenSeen: string[] = [];
let failFirst401 = false;
let rate = 0;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      const key = `${req.method} ${u.pathname.replace("/api/v4", "")}${u.search}`;
      calls.push(key);
      tokenSeen.push(req.headers.get("authorization") ?? "");
      const j = (o: unknown, h: Record<string, string> = {}) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json", ...h } });
      if (failFirst401 && req.headers.get("authorization") === "Bearer old") return new Response("no", { status: 401 });
      if (rate-- > 0) return new Response("slow down", { status: 429, headers: { "retry-after": "7" } });
      const p = u.pathname.replace("/api/v4", "");
      if (p === "/user") return j({ id: 1, username: "bot" });
      if (p === "/projects/grp%2Ffork") return j({ id: 2, forked_from_project: { id: 1, path_with_namespace: "grp/up" } });
      if (p === "/projects/grp%2Fup") return j({ id: 1 });
      if (p === "/projects/grp%2Fnone") return new Response("{}", { status: 404 });
      if (p === "/projects/3") return j({ id: 3 });
      if (p === "/projects/grp%2Fended") return j({ id: 3 });
      if (p === "/projects/3/merge_requests") {
        if (u.searchParams.get("state") === "opened") return j([]);
        return j([
          { iid: 8, source_project_id: 3, title: "old", web_url: "u", state: "closed", source_branch: "e", target_branch: "main", sha: "a", updated_at: "2026-01-01T00:00:00Z" },
          { iid: 9, source_project_id: 3, title: "merged", web_url: "u", state: "merged", source_branch: "e", target_branch: "main", sha: "b", updated_at: "2026-02-01T00:00:00Z" },
        ]);
      }
      if (p === "/projects/2/merge_requests") return j([]);
      if (p === "/projects/1/merge_requests") return j([
        { iid: 5, source_project_id: 2, title: "fork mr", web_url: "u", state: "opened", source_branch: "f", target_branch: "main", sha: "abc", updated_at: "2026-01-02T00:00:00Z", has_conflicts: false, detailed_merge_status: "mergeable" },
        { iid: 6, source_project_id: 99, title: "other", web_url: "u", state: "opened", source_branch: "f", target_branch: "main", sha: "zzz", updated_at: "2026-01-03T00:00:00Z" },
      ]);
      if (p === "/projects/1/merge_requests/5") return j({ iid: 5, title: "t", web_url: "u", state: "opened", source_branch: "f", target_branch: "main", sha: "abc", updated_at: "x", detailed_merge_status: "conflict" });
      if (p === "/projects/1/merge_requests/5/approvals") return j({ approved: true });
      if (p === "/projects/1/merge_requests/5/discussions") {
        return u.searchParams.get("page") === "2"
          ? j([{ id: "d2", notes: [{ id: 3, system: true, body: "merged" }] }])
          : j([
              { id: "d1", notes: [{ id: 1, body: "fix this", author: { username: "bob" }, updated_at: "t1", resolvable: true, resolved: false, position: { new_path: "a.ts", new_line: 3 } }, { id: 2, body: "ok", author: { username: "bot" }, updated_at: "t2", resolvable: true, resolved: false }] },
            ], { "x-next-page": "2" });
      }
      if (p === "/projects/1/jobs/9/trace") return new Response("l1\nl2\nl3\nl4");
      if (p === "/projects/1/jobs/10/trace") return new Response("deploy with token plain-opaque-token-9f8e7d6c5b ok\nlast line");
      if (req.method === "POST" && p.endsWith("/notes")) return j({ id: 10 });
      if (req.method === "PUT" && p.includes("/discussions/")) return j({});
      return new Response("nf", { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

const mk = (token = "t") => new GitLabProvider(new Http({ baseUrl: base, getToken: async () => token }), base);

describe("gitlab provider (fake server)", () => {
  test("fork MR found upstream, filtered by source project", async () => {
    const p = mk();
    const repo = (await p.findRepo("grp/fork"))!;
    const cr = (await p.findChangeRequest(repo, "f"))!;
    expect(cr.number).toBe(5);
    expect(cr.repo.path).toBe("grp/up");
  });
  test("a branch with only ended merge requests gets the most recent one; an open one wins", async () => {
    const p = mk();
    const cr = (await p.findChangeRequest({ host: "h", path: "grp/ended" }, "e"))!;
    expect(cr.number).toBe(9); expect(cr.state).toBe("merged");
  });
  test("missing project is undefined", async () => expect(await mk().findRepo("grp/none")).toBeUndefined());
  test("conflict from detailed_merge_status, approvals optional", async () => {
    const p = mk();
    const cr = await p.getChangeRequest({ host: "h", path: "grp/up" }, 5);
    expect(cr.hasConflicts).toBe(true);
    expect(cr.approved).toBe(true);
    expect(cr.state).toBe("open");
  });
  test("threads paginate, skip system notes, mark own notes", async () => {
    const t = await mk().listThreads({ host: "h", path: "grp/up" }, 5);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ id: "d1", file: "a.ts", line: 3, resolved: false });
    expect(t[0].notes.map((n) => n.isSelf)).toEqual([false, true]);
  });
  test("log tail and write calls", async () => {
    const p = mk(); const r = { host: "h", path: "grp/up" };
    expect(await p.jobLog(r, 9, 2)).toBe("l3\nl4");
    await p.postComment(r, 5, "hi"); await p.reply(r, 5, "d1", "r"); await p.resolveThread(r, 5, "d1");
    expect(calls).toContain("PUT /projects/1/merge_requests/5/discussions/d1");
  });
  test("401 refreshes once, single-flight", async () => {
    failFirst401 = true; tokenSeen = [];
    let refreshes = 0;
    const http = new Http({ baseUrl: base, getToken: async () => "old", refresh: async () => { refreshes++; return "new"; } });
    const [a, b] = await Promise.all([http.request("GET", "/user"), http.request("GET", "/user")]);
    failFirst401 = false;
    expect(a.data.username).toBe("bot"); expect(b.data.username).toBe("bot");
    expect(refreshes).toBe(1);
  });
  test("429 surfaces Retry-After and never leaks the token", async () => {
    rate = 1;
    const http = new Http({ baseUrl: base, getToken: async () => "glpat-supersecret12345" });
    try { await http.request("GET", "/user"); throw new Error("should fail"); } catch (e: any) {
      expect(e).toBeInstanceOf(HttpError);
      expect(e.status).toBe(429); expect(e.retryAfterSeconds).toBe(7);
      expect(e.message).not.toContain("supersecret");
    }
  });
  test("job logs are scrubbed of the exact token in use, even when it has no recognisable shape", async () => {
    const p = mk("plain-opaque-token-9f8e7d6c5b"); const r = { host: "h", path: "grp/up" };
    await p.currentUser(); // any request makes the client remember the token it used
    const log = await p.jobLog(r, 10, 50);
    expect(log).not.toContain("plain-opaque-token-9f8e7d6c5b"); expect(log).toContain("[REDACTED]"); expect(log).toContain("last line");
  });
  test("parseChangeRequestUrl tells a foreign host from an address that is no merge request", () => {
    const p = mk();
    expect(p.parseChangeRequestUrl(`${base}/grp/sub/proj/-/merge_requests/12/diffs`)).toEqual({ path: "grp/sub/proj", number: 12 });
    expect(p.parseChangeRequestUrl("http://other.example/grp/proj/-/merge_requests/12")).toBe("other-host");
    expect(p.parseChangeRequestUrl(`${base}/grp/proj/-/issues/12`)).toBeUndefined();
    expect(p.parseChangeRequestUrl("not a url")).toBeUndefined();
  });
  test("resolveChangeRequestUrl: query strings, trailing paths, ports, sub-path instances and foreign hosts", async () => {
    const p = mk(); const asked: string[] = []; const ALL = ["grp/sub/proj", "grp/proj", "grp/none"];
    (p as any).findRepo = async (path: string) => { asked.push(path); return path.includes("none") ? undefined : { host: new URL(base).host, path }; };
    expect(await p.resolveChangeRequestUrl(`${base}/grp/sub/proj/-/merge_requests/12`, ALL)).toEqual({ repo: { host: new URL(base).host, path: "grp/sub/proj" }, number: 12 }); // nested groups, with the port of the instance
    expect((await p.resolveChangeRequestUrl(`${base}/grp/proj/-/merge_requests/12/diffs?tab=files#note_1`, ALL))?.number).toBe(12); // trailing path, query, fragment
    expect(await p.resolveChangeRequestUrl("http://other.example/grp/proj/-/merge_requests/12", ALL)).toBeUndefined(); // another host
    expect(await p.resolveChangeRequestUrl(`${base}/grp/proj/-/issues/12`, ALL)).toBeUndefined(); // not a merge request
    expect(await p.resolveChangeRequestUrl("not a url", ALL)).toBeUndefined();
    expect(await p.resolveChangeRequestUrl(`${base}/grp/none/-/merge_requests/1`, ALL)).toBeUndefined(); // project not visible
    asked.length = 0; // an allowed list: a project outside it is never looked up
    expect(await p.resolveChangeRequestUrl(`${base}/grp/proj/-/merge_requests/3`, ["grp/proj"])).toEqual({ repo: { host: new URL(base).host, path: "grp/proj" }, number: 3 });
    expect(await p.resolveChangeRequestUrl(`${base}/other/private/-/merge_requests/3`, ["grp/proj"])).toBeUndefined();
    expect(asked).toEqual(["grp/proj"]);
    asked.length = 0; // a predicate decides too, and again before any lookup
    expect((await p.resolveChangeRequestUrl(`${base}/grp/proj/-/merge_requests/3`, (path) => path.startsWith("grp/")))?.number).toBe(3);
    expect(await p.resolveChangeRequestUrl(`${base}/other/private/-/merge_requests/3`, (path) => path.startsWith("grp/"))).toBeUndefined();
    expect(asked).toEqual(["grp/proj"]);
    const sub = new GitLabProvider(new Http({ baseUrl: `${base}/gitlab`, getToken: async () => "t" }), `${base}/gitlab`); // an instance under a sub-path
    asked.length = 0; (sub as any).findRepo = async (path: string) => { asked.push(path); return { host: "h", path }; };
    expect((await sub.resolveChangeRequestUrl(`${base}/gitlab/grp/proj/-/merge_requests/4`, ALL))?.number).toBe(4);
    expect(asked).toEqual(["grp/proj"]); // the prefix is not part of the project path
  });
});
