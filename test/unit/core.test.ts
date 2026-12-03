import { describe, expect, test } from "bun:test";
import { parseRemote, mapRemote } from "../../src/core/remote";
import { redact } from "../../src/core/redact";
import { nextDelayMs } from "../../src/core/scheduler";
import { coalesce, EventQueue, type AutofixEvent } from "../../src/core/events";
import { AttemptCounter, fingerprint } from "../../src/core/attempts";

describe("remote parsing (spec 5)", () => {
  test("https nested groups", () => {
    expect(parseRemote("https://gitlab.example.com/a/b/c/proj.git")).toEqual({ scheme: "https", host: "gitlab.example.com", port: undefined, path: "a/b/c/proj" });
  });
  test("ssh with port", () => {
    expect(parseRemote("ssh://git@host.io:2222/grp/p.git")).toEqual({ scheme: "ssh", host: "host.io", port: 2222, path: "grp/p" });
  });
  test("scp style", () => {
    expect(parseRemote("git@gitlab.com:grp/sub/p.git")?.path).toBe("grp/sub/p");
  });
  test("host mapping: https default, ssh guessed, alias", () => {
    const https = parseRemote("https://gl.corp/x/y.git")!;
    expect(mapRemote(https, {})).toEqual({ baseUrl: "https://gl.corp", projectPath: "x/y" });
    const ssh = parseRemote("ssh://git@git.internal:2222/x/y.git")!;
    expect(mapRemote(ssh, {})).toEqual({ baseUrl: "https://git.internal", projectPath: "x/y" }); // guessed: web host = ssh host, port dropped
    expect(mapRemote(ssh, { "gl.corp": { baseUrl: "https://gl.corp", sshAliases: ["git.internal:2222"] } })).toEqual({ baseUrl: "https://gl.corp", projectPath: "x/y" });
  });
  test("gitlab.com ssh remotes map to the https web host", () => {
    for (const u of ["git@gitlab.com:grp/sub/p.git", "ssh://git@altssh.gitlab.com:443/grp/sub/p.git", "git@ssh.gitlab.com:grp/sub/p.git"])
      expect(mapRemote(parseRemote(u)!, {})).toEqual({ baseUrl: "https://gitlab.com", projectPath: "grp/sub/p" });
  });
  test("an ssh alias without a baseUrl maps to https://<its host key>; a configured baseUrl wins", () => {
    const ssh = parseRemote("ssh://git@git.internal:2222/x/y.git")!;
    expect(mapRemote(ssh, { "gl.corp": { sshAliases: ["git.internal:2222"] } })).toEqual({ baseUrl: "https://gl.corp", projectPath: "x/y" });
    expect(mapRemote(ssh, { "gl.corp": { baseUrl: "https://gl.corp/gitlab", sshAliases: ["git.internal:2222"] } })).toEqual({ baseUrl: "https://gl.corp/gitlab", projectPath: "x/y" });
  });
  test("sub-path instance", () => {
    const r = parseRemote("https://host/gitlab/grp/p.git")!;
    expect(mapRemote(r, { host: { baseUrl: "https://host/gitlab" } })).toEqual({ baseUrl: "https://host/gitlab", projectPath: "grp/p" });
  });
});

describe("redaction (spec 6)", () => {
  test("removes tokens", () => {
    const out = redact("PRIVATE-TOKEN: glpat-abcdefghij123456 and Bearer abcdefgh12345 url?access_token=zzzzzzzz");
    expect(out).not.toMatch(/glpat-|abcdefgh12345|zzzzzzzz/);
  });
  test("removes explicit secrets", () => expect(redact("my secretvalue here", ["secretvalue"])).toBe("my [REDACTED] here"));
});

describe("scheduler (spec 7)", () => {
  const base = { pipelineActive: false, msSinceLastEvent: 1e9, noMr: false, consecutiveErrors: 0 };
  const r0 = () => 0;
  test("cadence", () => {
    expect(nextDelayMs({ ...base, pipelineActive: true }, undefined, r0)).toBe(10_000);
    expect(nextDelayMs({ ...base, msSinceLastEvent: 60_000 }, undefined, r0)).toBe(10_000);
    expect(nextDelayMs(base, undefined, r0)).toBe(60_000);
    expect(nextDelayMs({ ...base, noMr: true }, undefined, r0)).toBe(60_000);
  });
  test("backoff grows to 5 min and honors Retry-After", () => {
    expect(nextDelayMs({ ...base, consecutiveErrors: 1 }, undefined, r0)).toBe(10_000);
    expect(nextDelayMs({ ...base, consecutiveErrors: 3 }, undefined, r0)).toBe(40_000);
    expect(nextDelayMs({ ...base, consecutiveErrors: 20 }, undefined, r0)).toBe(300_000);
    expect(nextDelayMs({ ...base, consecutiveErrors: 1, retryAfterSeconds: 120 }, undefined, r0)).toBe(120_000);
  });
  test("never faster than 5 s, jitter at most 10%", () => {
    expect(nextDelayMs(base, { fastSeconds: 1, idleSeconds: 1, maxBackoffSeconds: 300 }, r0)).toBe(5_000);
    expect(nextDelayMs(base, undefined, () => 0.999)).toBeLessThanOrEqual(66_000);
  });
});

const state = { headSha: "b", resolvedThreads: new Set<string>(), latestPipelinePassedForHead: false };
const failed = (id: number, sha: string): AutofixEvent => ({ kind: "pipeline-failed", id: `pipeline:${id}:failed`, pipelineId: id, sha, headSha: "b", jobs: [] });
const thread = (id: string): AutofixEvent => ({ kind: "thread", id: `note:${id}:t`, threadId: id, author: "bob", text: "fix" });
const conflict: AutofixEvent = { kind: "conflict", id: "conflict:b", headSha: "b", source: "f", target: "main" };

describe("events (spec 7, 8)", () => {
  test("order and stale dropping", () => {
    const out = coalesce([thread("1"), failed(1, "a"), failed(2, "b"), conflict, thread("2")], { ...state, pipelineId: 2, resolvedThreads: new Set(["2"]) }); // pipeline 2 is the MR's current one
    expect(out.map((e) => e.kind)).toEqual(["conflict", "pipeline-failed", "thread"]);
    expect((out[1] as any).pipelineId).toBe(2);
  });
  test("a failure is dropped when the MR has a newer pipeline, or the head moved on while it waited", () => {
    expect(coalesce([failed(1, "merge-commit")], { ...state, pipelineId: 2 })).toEqual([]);
    expect(coalesce([failed(2, "merge-commit")], { ...state, pipelineId: 2 }).map((e) => e.kind)).toEqual(["pipeline-failed"]);
    // the agent pushed a new commit (head b -> c) before the new pipeline exists: the old failure must not be delivered
    expect(coalesce([failed(2, "merge-commit")], { ...state, headSha: "c", pipelineId: undefined })).toEqual([]);
  });
  test("failure followed by pass is dropped", () => {
    expect(coalesce([failed(2, "b")], { ...state, latestPipelinePassedForHead: true })).toEqual([]);
  });
  test("busy session holds events, idle delivers once, never replays", () => {
    const q = new EventQueue();
    q.push(thread("1"));
    expect(q.take(false, state)).toBeUndefined();
    expect(q.take(true, state)?.length).toBe(1);
    expect(q.push(thread("1"))).toBe(false);
    expect(q.take(true, state)).toBeUndefined();
  });
  test("restored handled ids are not replayed", () => {
    const q = new EventQueue(["note:1:t"]);
    expect(q.push(thread("1"))).toBe(false);
  });
});

describe("attempt counter (spec 3)", () => {
  const jobs = [{ name: "test", logTail: "2026-01-01T10:00:00Z boom\nFAILED" }];
  test("cap after 3 rounds, resume resets, pass resets", () => {
    const c = new AttemptCounter(3);
    const fp = fingerprint(jobs);
    expect([c.recordFailure(fp), c.recordFailure(fp), c.recordFailure(fp)]).toEqual([false, false, false]);
    expect(c.recordFailure(fp)).toBe(true);
    c.resume();
    expect(c.needsYou).toBe(false);
    c.onPass();
    expect(c.rounds).toBe(0);
  });
  test("fingerprint ignores timestamps; changed failure resets", () => {
    const a = fingerprint(jobs);
    expect(fingerprint([{ name: "test", logTail: "2026-02-02T11:11:11Z boom\nFAILED" }])).toBe(a);
    const c = new AttemptCounter(1);
    c.recordFailure(a); c.recordFailure(a);
    expect(c.recordFailure(fingerprint([{ name: "lint", logTail: "x" }]))).toBe(false);
  });
});
