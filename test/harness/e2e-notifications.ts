// The world of the notification end-to-end scenarios (SPEC-notifications 6): the built package (release tarball) installed in the global
// config of a clean profile, several project directories on the same merge request, a fake GitLab and a mock model.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeGitLab, newWorld } from "./fake-gitlab";
import { startMock } from "./mock-llm";

/** The package as a user gets it: the release tarball unpacked. */
export function unpackRelease(): string {
  const tgz = existsSync("release") ? readdirSync("release").find((n) => n.endsWith(".tgz") && !n.startsWith("opencode-autofix-desktop-")) : undefined;
  if (!tgz) throw new Error("run scripts/release-build.sh first (no *.tgz in release/)");
  const d = mkdtempSync(join(tmpdir(), "pkg-"));
  execFileSync("tar", ["xzf", join("release", tgz), "-C", d]);
  return join(d, "package");
}

export function scenarioWorld() {
  const w = newWorld();
  w.users = { 10: { username: "person", bot: false }, 11: { username: "ci-helper", bot: true } };
  const gl = startFakeGitLab(w);
  const llm = startMock([{ when: () => true, reply: { text: "ok" } }]);
  const provider = { mock: { name: "Mock", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: llm.url, apiKey: "x" }, models: { "mock-1": { name: "mock-1" } } } };
  const projectConfig = JSON.stringify({ model: "mock/mock-1", providers: provider });
  /** A git project on the merge request's branch, with the mock provider. */
  const project = (dir: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "opencode.json"), projectConfig);
    const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
    git("init", "-q", "-b", "feat"); git("config", "user.email", "a@b"); git("config", "user.name", "n");
    git("add", "."); git("commit", "-qm", "init"); git("remote", "add", "origin", `${gl.url}/g/p.git`);
    return dir;
  };
  const install = (home: string, pkg: string) => {
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: [pkg], model: "mock/mock-1", providers: provider }));
    writeFileSync(join(home, ".config", "opencode", "cli.json"), JSON.stringify({ plugins: [pkg] }));
  };

  let notes = 0; let version = 0;
  const bump = () => { w.mr.updated_at = new Date(Date.parse("2026-01-02T00:00:00Z") + ++version * 1000).toISOString(); };
  const comment = (thread: string, body: string, author: "person" | "ci-helper") => {
    w.discussions.push({ id: thread, notes: [{ id: ++notes, body, author: { username: author, id: author === "person" ? 10 : 11 }, updated_at: "2026-01-02T00:00:00Z", resolvable: true, resolved: false, system: false }] });
    bump();
  };
  const failPipeline = () => {
    w.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://p/5" }];
    w.jobs[5] = [{ id: 50, name: "unit", stage: "test", web_url: "http://j/50", allow_failure: false, status: "failed" }];
    w.traces[50] = "FAIL expected 1 got 2";
    bump();
  };
  /** How many times the model was given a new message containing this text. */
  const delivered = (text: string) => llm.seen.filter((s) => s.lastUser.includes(text)).length;
  /** Waits until the model has had no new request for 4 s. */
  const settle = async () => { let n = -1; while (n !== llm.seen.length) { n = llm.seen.length; await new Promise((r) => setTimeout(r, 4000)); } };
  return { w, gl, llm, project, install, comment, failPipeline, delivered, settle, stop: () => { gl.stop(); llm.stop(); } };
}
export type ScenarioWorld = ReturnType<typeof scenarioWorld>;
export const copyProject = (from: string, to: string) => { cpSync(from, to, { recursive: true }); return to; };
