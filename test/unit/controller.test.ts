import { describe, expect, test } from "bun:test";
import { Controller, type Deps, type Resolved } from "../../src/core/controller";
import { MARKER } from "../../src/core/detect";
import type { ForgeProvider } from "../../src/core/provider";

const repo = { host: "h", path: "g/p" };
function world() {
  const w: any = {
    cr: { repo, number: 56, title: "t", url: "http://mr/56", state: "open", sourceBranch: "fix", targetBranch: "main", headSha: "h1", updatedAt: "u1", hasConflicts: false, approved: false },
    pipes: [{ id: 1, sha: "h1", status: "failed", url: "p1" }],
    jobs: [{ id: 11, name: "test", stage: "test", url: "j", allowFailure: false, status: "failed" }],
    log: "boom", threads: [] as any[], posted: [] as string[], replies: [] as any[], resolved: [] as string[],
  };
  const provider: ForgeProvider = {
    capabilities: { detailedMergeStatus: true, headPipeline: true, etag: false, resolveThread: true },
    findRepo: async () => repo, currentUser: async () => "bot",
    findChangeRequest: async () => (w.noMr ? undefined : { ...w.cr }), getChangeRequest: async () => ({ ...w.cr }),
    listPipelines: async () => w.pipes, listJobs: async () => w.jobs, jobLog: async () => w.log, listThreads: async () => w.threads,
    postComment: async (_r, _n, b) => { w.posted.push(b); }, reply: async (_r, _n, t, b) => { w.replies.push([t, b]); }, resolveThread: async (_r, _n, t) => { w.resolved.push(t); },
  };
  w.provider = provider;
  return w;
}
function make(w: any, over: Partial<Deps> = {}) {
  const delivered: { id: string; text: string }[] = []; const notes: string[] = [];
  const store: any = { toggles: {} as any, mr: {} as any };
  const deps: Deps = {
    host: { deliver: async (id, _m, text) => { delivered.push({ id, text }); }, notify: (_i, l, m) => { notes.push(`${l}:${m}`); }, log() {} },
    resolve: async (): Promise<Resolved> => ({ ok: true, provider: w.provider, repo, branch: "fix", branchKey: "fix", mrKey: (n) => `h/g/p!${n}` }),
    persist: {
      getToggle: (s, b) => !!store.toggles[`${s}|${b}`], setToggle: (s, b, on) => { store.toggles[`${s}|${b}`] = on; },
      getMr: (k) => store.mr[k] ?? { handled: [], failures: { count: 0 }, hadFailure: false }, setMr: (k, v) => { store.mr[k] = v; },
    },
    autoStart: false, ...over,
  };
  const c = new Controller(deps);
  return { c, delivered, notes, store };
}

describe("controller end to end with a fake forge (spec 3, 7, 8)", () => {
  test("enable delivers the failed pipeline once, then holds until the fix lands", async () => {
    const w = world(); const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    expect(delivered).toHaveLength(1);
    expect(delivered[0].text).toContain("Pipeline #1 failed");
    expect(c.report("s1").status).toBe("working");
    await c.pollNow("s1"); expect(delivered).toHaveLength(1); // no replay, and still busy
    // Agent pushes a fix: new head, passing pipeline.
    w.cr.headSha = "h2"; w.cr.updatedAt = "u2"; w.pipes = [{ id: 2, sha: "h2", status: "success", url: "p2" }, ...w.pipes];
    c.setIdle("s1", true);
    await c.pollNow("s1");
    expect(delivered).toHaveLength(2);
    expect(delivered[1].text).toContain("Pipeline #2 passed");
    expect(c.report("s1").attempts).toBe(0);
  });
  test("events during a busy turn are coalesced into one message", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }];
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1"); c.setIdle("s1", false);
    w.cr.hasConflicts = true; w.cr.updatedAt = "u2";
    w.threads = [{ id: "T", resolvable: true, resolved: false, file: "a.ts", line: 1, notes: [{ id: 1, author: "bob", body: "rename", updatedAt: "t", isSelf: false }] }];
    await c.pollNow("s1"); expect(delivered).toHaveLength(0);
    c.setIdle("s1", true); await new Promise((r) => setTimeout(r, 5));
    expect(delivered).toHaveLength(1);
    expect(delivered[0].text.indexOf("Merge conflict")).toBeLessThan(delivered[0].text.indexOf("Review thread"));
  });
  test("own marked reply creates no new event; tools add the marker and resolve", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }];
    w.threads = [{ id: "T", resolvable: true, resolved: false, notes: [{ id: 1, author: "bob", body: "fix", updatedAt: "t", isSelf: false }] }];
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    expect(delivered).toHaveLength(1);
    await c.reply("s1", "T", "done"); await c.resolveThread("s1", "T"); await c.comment("s1", "summary");
    expect(w.replies[0][1]).toContain(MARKER); expect(w.posted[0]).toContain(MARKER); expect(w.resolved).toEqual(["T"]);
    w.threads[0].notes.push({ id: 2, author: "bot", body: `done\n\n${MARKER}`, updatedAt: "t2", isSelf: true });
    c.setIdle("s1", true); await c.pollNow("s1"); expect(delivered).toHaveLength(1);
  });
  test("same failure for 3 rounds ends in needs-you; resume resets", async () => {
    const w = world(); const { c, delivered, notes } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    for (let i = 1; i <= 4; i++) {
      w.cr.headSha = `h${i}`; w.cr.updatedAt = `u${i}`; w.pipes = [{ id: i, sha: `h${i}`, status: "failed", url: "p" }];
      c.setIdle("s1", true); await c.pollNow("s1");
    }
    expect(delivered).toHaveLength(3);
    expect(c.report("s1").status).toBe("needs-you");
    expect(notes.some((n) => n.includes("needs you"))).toBe(true);
    expect(w.posted.some((p: string) => p.includes("needs a human") && p.includes(MARKER))).toBe(true);
    c.resume("s1"); expect(c.report("s1").status).toBe("watching");
  });
  test("merged MR switches autofix off with a notice and nothing goes to the agent", async () => {
    const w = world(); w.pipes = []; const { c, delivered, notes } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    w.cr.state = "merged"; w.cr.updatedAt = "u9"; await c.pollNow("s1");
    expect(c.report("s1").status).toBe("off"); expect(delivered).toHaveLength(0);
    expect(notes.some((n) => n.includes("merged"))).toBe(true);
  });
  test("no MR yet, then MR appears; tools refuse while off", async () => {
    const w = world(); w.noMr = true; w.pipes = [];
    const { c } = make(w);
    c.attach("s1", "/x"); await expect(c.comment("s1", "x")).rejects.toThrow("off");
    await c.enable("s1"); expect(c.report("s1").status).toBe("no-mr");
    w.noMr = false; await c.pollNow("s1"); expect(c.report("s1").mr?.number).toBe(56);
  });
  test("a newer session takes over the same MR", async () => {
    const w = world(); const { c, notes } = make(w);
    c.attach("a", "/x"); c.attach("b", "/x"); await c.enable("a"); await c.enable("b");
    expect(c.report("a").status).toBe("off"); expect(notes.some((n) => n.includes("taken over"))).toBe(true);
  });
  test("401 means auth expired; failures give offline with backoff state", async () => {
    const { HttpError } = await import("../../src/http");
    const w = world(); const { c } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    w.provider.getChangeRequest = async () => { throw new HttpError(401, "no"); }; await c.pollNow("s1");
    expect(c.report("s1").status).toBe("auth-expired");
    w.provider.getChangeRequest = async () => { throw new HttpError(429, "slow", 30); }; await c.pollNow("s1");
    expect(c.report("s1").status).toBe("offline");
  });
  test("other process holding the lock shows other-instance and delivers nothing", async () => {
    const w = world(); const { c, delivered } = make(w, { lock: { acquire: () => false, release() {} } });
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    expect(c.report("s1").status).toBe("other-instance"); expect(delivered).toHaveLength(0);
  });
});

describe("backoff when resolution itself fails", () => {
  test("a 429 with Retry-After during resolve counts as an error and carries Retry-After", async () => {
    const { HttpError } = await import("../../src/http");
    const err = new HttpError(429, "GET /projects/x -> 429", 30);
    const { c } = make(world(), { resolve: async (): Promise<Resolved> => ({ ok: false, status: "offline", detail: "429", error: err }) });
    c.attach("s1", "/d"); await c.enable("s1");
    const r = c.report("s1");
    expect(r.status).toBe("offline");
    expect(r.errors).toBeGreaterThan(0);
    expect(r.retryAfter).toBe(30);
  });
});

describe("stale thread at flush", () => {
  test("a thread resolved by a human while the event waited is not delivered", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p1" }]; w.jobs = [];
    const th = { id: "T9", resolved: false, resolvable: true, file: "a.ts", line: 3, notes: [{ id: 1, author: "rev", body: "rename this", updatedAt: "t1", isSelf: false }] };
    w.threads = [th];
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    c.setIdle("s1", false);          // busy: the thread event is queued
    await c.pollNow("s1");
    th.resolved = true;              // a human resolves it meanwhile
    c.setIdle("s1", true); await c.pollNow("s1");
    expect(delivered.some((d) => d.text.includes("Review thread T9"))).toBe(false);
  });
});

describe("sidebar view (summary, view-only polling, change notifications)", () => {
  test("view-only poll shows MR, CI and stats with autofix off, and delivers nothing", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "running", url: "p" }]; w.jobs = [{ id: 11, name: "lint", stage: "t", url: "", allowFailure: false, status: "failed" }];
    w.provider.diffStats = async () => ({ additions: 12, deletions: 3 });
    const { c, delivered } = make(w);
    c.attach("s1", "/x");
    expect(c.view("s1").mr).toBeUndefined();
    await (c as any).tick((c as any).s.get("s1")); // what the view timer runs
    const v = c.view("s1");
    expect(v.enabled).toBe(false);
    expect(v.mr).toMatchObject({ number: 56, state: "open", additions: 12, deletions: 3 });
    expect(v.ci).toBe("running-failing");
    expect(delivered).toHaveLength(0);
  });
  test("the CI indicator follows the pipeline of the MR, not of the head commit", async () => {
    // A merge-request / merged-results pipeline runs on its own commit, so no pipeline has the branch head sha (h1).
    const w = world(); w.pipes = [{ id: 7, sha: "old", status: "failed", url: "p" }, { id: 9, sha: "merge-commit", status: "success", url: "p" }];
    const { c } = make(w);
    c.attach("s1", "/x"); c.view("s1"); await (c as any).tick((c as any).s.get("s1")); // a UI is looking: display polling runs
    expect(c.view("s1").ci).toBe("passed"); // newest MR pipeline (9), although neither matches the head sha
    w.cr.headPipelineId = 7; w.cr.updatedAt = "u2"; // the forge names pipeline 7 as the MR's current pipeline: it wins over "newest"
    await (c as any).tick((c as any).s.get("s1"));
    expect(c.view("s1").ci).toBe("failed");
  });
  test("the agent is handed the failure of the MR's pipeline even when it ran on another commit", async () => {
    const w = world(); w.pipes = [{ id: 7, sha: "merge-commit", status: "failed", url: "p7" }]; // head commit is h1: no pipeline matches it
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain("failed");
    expect(c.view("s1").ci).toBe("failed"); // the sidebar and the agent agree
  });
  test("merged state is kept after autofix switches itself off", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }];
    const { c } = make(w);
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    w.cr.state = "merged"; w.cr.updatedAt = "u9";
    await c.pollNow("s1");
    const v = c.view("s1");
    expect(v.enabled).toBe(false);
    expect(v.mr?.state).toBe("merged");
    expect(v.ci).toBe("passed");
  });
  test("onChange fires on a change and not on an identical poll", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "running", url: "p" }]; w.jobs = [];
    const seen: string[] = [];
    const { c } = make(w, { onChange: (_id, s) => seen.push(`${s.enabled}:${s.ci}`) });
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    const n = seen.length; await c.pollNow("s1"); expect(seen.length).toBe(n);
    w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }]; await c.pollNow("s1");
    expect(seen[seen.length - 1]).toBe("true:passed");
  });
});

describe("restart and branch behavior (spec sections 5 and 7)", () => {
  test("failure counter and needs-you survive a restart", async () => {
    const w = world(); const a = make(w, {});
    a.c.attach("s1", "/x"); await a.c.enable("s1");
    for (let i = 0; i < 4; i++) { await a.c.pollNow("s1"); a.c.setIdle("s1", true); w.cr.updatedAt = `u${i + 2}`; w.cr.headSha = `h${i + 2}`; w.pipes = [{ id: 10 + i, sha: `h${i + 2}`, status: "failed", url: "p" }]; }
    expect(a.c.report("s1").status).toBe("needs-you");
    // "Restart": a new controller on the same persisted store.
    const b = make(w, { persist: { getToggle: (s: string, k: string) => !!a.store.toggles[`${s}|${k}`], setToggle() {}, getMr: (k: string) => a.store.mr[k] ?? { handled: [], failures: { count: 0 }, hadFailure: false }, setMr() {} } });
    b.c.attach("s1", "/x"); await b.c.restore("s1");
    expect(b.c.report("s1").enabled).toBe(true);
    expect(b.c.report("s1").status).toBe("needs-you");
  });
  test("a branch switch re-detects the MR and applies that branch's remembered toggle", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }];
    let branch = "fix";
    const { c, store } = make(w, { resolve: async (): Promise<Resolved> => ({ ok: true, provider: w.provider, repo, branch, branchKey: branch, mrKey: (n) => `h/g/p!${n}` }) });
    c.attach("s1", "/x"); await c.enable("s1");
    for (let i = 0; i < 6; i++) await c.pollNow("s1");
    expect(c.report("s1").enabled).toBe(true);
    branch = "other"; store.toggles["s1|other"] = false; w.noMr = true;
    for (let i = 0; i < 6; i++) await c.pollNow("s1");
    expect(c.report("s1").enabled).toBe(false);
    expect(c.report("s1").mr).toBeUndefined();
  });
});
