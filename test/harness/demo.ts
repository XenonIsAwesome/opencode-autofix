// Starts a fake GitLab (MR with a failed pipeline) and a mock model, and prepares a git project that has the plugin
// and the mock provider configured, so a real opencode UI (TUI or desktop) can be driven by hand/xdotool.
// usage: bun test/harness/demo.ts <project-dir> [--tui-config <cli.json path>]
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { startMock, type Rule } from "./mock-llm";
import { newWorld, startFakeGitLab } from "./fake-gitlab";

const dir = process.argv[2]; if (!dir) throw new Error("usage: bun test/harness/demo.ts <project-dir>");
const w = newWorld();
w.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://gitlab.example/p/5" }];
w.jobs[5] = [{ id: 50, name: "unit", stage: "test", web_url: "http://gitlab.example/j/50", allow_failure: false, status: "failed" }];
w.traces[50] = "FAIL test_parse: expected 1 got 2\n";
const gl = startFakeGitLab(w, Number(process.env.DEMO_GITLAB_PORT ?? 4701));
const code = (src: string) => ({ tools: [{ name: "execute", args: { code: src } }] });
const rules: Rule[] = [
  { when: (c) => c.lastTool !== undefined, reply: { text: "I fixed the failing test and replied on the merge request." } },
  { when: (c) => c.lastUser.includes("Pipeline #5 failed"), reply: code(`return await tools.autofix_comment({ body: "Fixed test_parse: it expected 1 but the parser returned 2; corrected the off-by-one." });`) },
];
const llm = startMock(rules, Number(process.env.DEMO_LLM_PORT ?? 4702));

if (existsSync(dir)) rmSync(join(dir, ".git"), { recursive: true, force: true });
mkdirSync(join(dir, ".opencode", "plugins"), { recursive: true });
const pkg = process.env.DEMO_PKG_DIR; // load the built package (server + TUI + desktop GUI halves) instead of the single server file
if (!pkg) cpSync("dist/opencode-autofix.js", join(dir, ".opencode", "plugins", "opencode-autofix.js"));
writeFileSync(join(dir, "opencode.json"), JSON.stringify({ ...(pkg ? { plugins: [pkg] } : {}), model: "mock/mock-1", providers: { mock: { name: "Mock", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: llm.url, apiKey: "x" }, models: { "mock-1": { name: "mock-1" } } } } }));
writeFileSync(join(dir, "README.md"), "demo\n");
const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
git("init", "-q", "-b", "feat"); git("config", "user.email", "a@b"); git("config", "user.name", "n"); git("add", "."); git("commit", "-qm", "init");
git("remote", "add", "origin", `${gl.url}/g/p.git`);
console.log(JSON.stringify({ gitlab: gl.url, llm: llm.url, dir }));
setInterval(() => { /* keep alive */ }, 1 << 30);
process.on("SIGTERM", () => process.exit(0));
// expose what was posted, for the screenshots' explanation
setInterval(() => { if (w.posted.length) writeFileSync(join(dir, "..", "demo-posted.json"), JSON.stringify(w.posted, null, 1)); }, 1000);
