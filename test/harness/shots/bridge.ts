// Screenshot rig: runs the REAL server plugin (createPlugin) against the fake GitLab with a stub opencode ctx, and exposes its RPC methods and
// agent tools over HTTP so the real desktop/TUI components can be driven in a browser or a terminal. usage: bun bridge.ts <port>
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newWorld, startFakeGitLab } from "../fake-gitlab";

const root = mkdtempSync(join(tmpdir(), "shots-"));
process.env.XDG_STATE_HOME = join(root, "state"); process.env.XDG_DATA_HOME = join(root, "data"); process.env.XDG_CONFIG_HOME = join(root, "config");
process.env.OPENCODE_AUTOFIX_GITLAB_TOKEN = "glpat-testtoken123456";
const { createPlugin } = await import("../../../src/host/opencode");

const w = newWorld();
w.mr.title = "Browser extension: add popup, autofix settings and review comments";
w.mr.user_notes_count = 3;
w.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://gitlab.example/p/5" }];
w.jobs[5] = [{ id: 50, name: "unit", stage: "test", web_url: "http://gitlab.example/j/50", allow_failure: false, status: "failed" }];
w.traces[50] = "FAIL";
w.diffs = [{ new_path: "a.ts", diff: "@@ -1,2 +1,3 @@\n" + Array.from({ length: 370 }, () => "+x").join("\n") + "\n" + Array.from({ length: 47 }, () => "-y").join("\n") + "\n" }];
w.discussions = [{ id: "T1", notes: [{ id: 501, body: "test", author: { username: "XenonIsAwesome", name: "Xenon Is Awesome" }, updated_at: "2026-01-01T00:00:00Z", resolvable: true, resolved: false, system: false, position: { new_path: "src/popup.ts", new_line: 4, line_range: { start: { new_line: 4 }, end: { new_line: 8 } } } }] }, { id: "T2", notes: [{ id: 502, body: "done already", author: { username: "x" }, updated_at: "2026-01-01T00:00:00Z", resolvable: true, resolved: true, system: false, position: { new_path: "src/popup.ts", new_line: 2 } }] }, { id: "T3", notes: [{ id: 503, body: "general remark", author: { username: "y" }, updated_at: "2026-01-01T00:00:00Z", resolvable: false, resolved: false, system: false }] }];
const gl = startFakeGitLab(w, 0);

const repo = join(root, "repo"); mkdirSync(repo, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "ignore" });
writeFileSync(join(repo, "README.md"), "x"); git("init", "-q", "-b", "feat"); git("config", "user.email", "a@b"); git("config", "user.name", "n"); git("add", "."); git("commit", "-qm", "init");
git("remote", "add", "origin", `${gl.url}/g/p.git`);

const tools: Record<string, any> = {}; const rpc: Record<string, any> = {};
const ctx: any = {
  location: { directory: repo }, options: {},
  session: { synthetic: async (m: any) => { console.error("synthetic:", String(m.text).split("\n")[0]); }, get: async () => ({ location: { directory: repo } }) },
  command: { transform: () => {} },
  tool: { transform: (f: any) => f({ add: (t: any) => { tools[t.name] = t; } }) },
  rpc: { register: async (_d: any, h: any) => { Object.assign(rpc, h); return { events: { emit: async () => {} } }; } },
};
const plugin = createPlugin(); await plugin.setup(ctx);
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
Bun.serve({
  port: Number(process.argv[2] ?? 4800),
  async fetch(req) {
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const u = new URL(req.url); const body: any = req.method === "POST" ? await req.json() : {};
    try {
      if (u.pathname.startsWith("/rpc/")) return Response.json(await rpc[u.pathname.slice(5)](body), { headers: cors });
      if (u.pathname.startsWith("/tool/")) return Response.json(await tools[u.pathname.slice(6)].execute(body.args ?? {}, { sessionID: body.sessionID }), { headers: cors });
      if (u.pathname === "/tools") return Response.json(Object.keys(tools), { headers: cors });
    } catch (e: any) { return Response.json({ error: String(e?.message ?? e) }, { status: 500, headers: cors }); }
    return new Response("no", { status: 404 });
  },
});
console.log("ready");
