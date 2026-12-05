// Prepares a profile and project for REAL opencode (TUI / desktop) screenshots: fake GitLab (an MR with a comment on lines 4-8, +370/-47, a failed pipeline),
// a mock model that turns autofix on when asked, and the built plugin package in the global config (opencode.json for desktop, cli.json for the TUI).
// usage: bun real-demo.ts <workdir>
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { startMock, type Rule } from "../mock-llm";
import { newWorld, startFakeGitLab } from "../fake-gitlab";

const work = resolve(process.argv[2] ?? "/tmp/shots-real"); rmSync(work, { recursive: true, force: true });
const proj = join(work, "project"); const home = join(work, "home"); mkdirSync(proj, { recursive: true });
const pkg = resolve(import.meta.dir, "../../..");
const w = newWorld();
w.mr.title = "Browser extension: add popup, autofix settings and review comments"; w.mr.user_notes_count = 4;
w.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://gitlab.example/p/5" }];
w.jobs[5] = [{ id: 50, name: "unit", stage: "test", web_url: "http://gitlab.example/j/50", allow_failure: false, status: "failed" }];
w.traces[50] = "FAIL test_parse: expected 1 got 2\n";
w.diffs = [{ new_path: "a.ts", diff: "@@ -1,2 +1,3 @@\n" + Array.from({ length: 370 }, () => "+x").join("\n") + "\n" + Array.from({ length: 47 }, () => "-y").join("\n") + "\n" }];
w.discussions = [{ id: "T1", notes: [{ id: 501, body: "test", author: { username: "XenonIsAwesome", name: "Xenon Is Awesome", avatar_url: "http://127.0.0.1:4703/xenon.svg" }, updated_at: "2026-01-01T00:00:00Z", resolvable: true, resolved: false, system: false, position: { new_path: "src/popup.ts", new_line: 4, line_range: { start: { new_line: 4 }, end: { new_line: 8 } } } }] }, { id: "T4", notes: [
  { id: 504, body: "Please rename `line9` to something descriptive: next to `line10` it reads like a typo, and the popup code is the first thing a new reader opens.\n\n<!-- opencode-autofix -->", author: { username: "reviewer", name: "Riley Reviewer" }, updated_at: "2026-01-01T00:00:00Z", resolvable: true, resolved: false, system: false, position: { new_path: "src/popup.ts", new_line: 9 } },
  { id: 505, body: "Renamed in the next push.\n\n<!-- opencode-autofix -->", author: { username: "bot", name: "Autofix Bot" }, updated_at: "2026-01-02T00:00:00Z", resolvable: true, resolved: false, system: false },
] }, { id: "T5", notes: [{ id: 506, body: "Typo in the title, fixed in the last commit.", author: { username: "sam", name: "Sam Maintainer" }, updated_at: "2026-01-03T00:00:00Z", resolvable: true, resolved: true, system: false, position: { new_path: "src/popup.ts", new_line: 11 } }] }];
const gl = startFakeGitLab(w, 4701);
// A picture for the comment's author (GitLab serves avatars from its own address).
Bun.serve({ port: 4703, fetch: () => new Response('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#fc6d26"/><circle cx="32" cy="24" r="12" fill="#fff"/><path d="M8 64c2-18 14-24 24-24s22 6 24 24z" fill="#fff"/></svg>', { headers: { "content-type": "image/svg+xml" } }) });
const code = (src: string) => ({ tools: [{ name: "execute", args: { code: src } }] });
const rules: Rule[] = [
  { when: (c) => c.lastTool !== undefined, reply: { text: "Autofix is on for this merge request now." } },
  { when: (c) => c.lastUser.toLowerCase().includes("turn on autofix"), reply: code(`return await tools.autofix_enable({});`) },
  { when: () => true, reply: { text: "ok" } },
];
const llm = startMock(rules, 4702);
const provider = { mock: { name: "Mock", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: llm.url, apiKey: "x" }, models: { "mock-1": { name: "mock-1" } } } };
mkdirSync(join(home, ".config", "opencode"), { recursive: true });
writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: [pkg], model: "mock/mock-1", providers: provider }));
writeFileSync(join(home, ".config", "opencode", "cli.json"), JSON.stringify({ plugins: [pkg] }));
writeFileSync(join(proj, "opencode.json"), JSON.stringify({ model: "mock/mock-1", providers: provider }));
writeFileSync(join(proj, "README.md"), "demo\n");
const git = (...a: string[]) => execFileSync("git", ["-C", proj, ...a], { stdio: "ignore" });
git("init", "-q", "-b", "feat"); git("config", "user.email", "a@b"); git("config", "user.name", "n"); git("add", "."); git("commit", "-qm", "init"); git("remote", "add", "origin", `${gl.url}/g/p.git`);
// The desktop app opens the profile's home folder as its project, so that is a git repo too: a file the comment is on (lines 4-8) with an uncommitted change.
mkdirSync(join(home, "src"), { recursive: true });
writeFileSync(join(home, ".gitignore"), ".config\n.local\n.cache\n.pki\n.gtk*\n.fontconfig\n.npm\n");
const lines = (extra: string) => Array.from({ length: 12 }, (_, i) => `export const line${i + 1} = ${i + 1}; ${extra}`).join("\n") + "\n";
writeFileSync(join(home, "src", "popup.ts"), lines(""));
const hgit = (...a: string[]) => execFileSync("git", ["-C", home, ...a], { stdio: "ignore" });
hgit("init", "-q", "-b", "feat"); hgit("config", "user.email", "a@b"); hgit("config", "user.name", "n"); hgit("add", ".gitignore", "src"); hgit("commit", "-qm", "init"); hgit("remote", "add", "origin", `${gl.url}/g/p.git`);
writeFileSync(join(home, "src", "popup.ts"), lines("// changed"));
console.log(JSON.stringify({ gitlab: gl.url, home, proj }));
setInterval(() => {}, 1 << 30);
