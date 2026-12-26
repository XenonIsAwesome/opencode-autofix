import { describe, expect, test } from "bun:test";
import { HttpError } from "../../src/http";
import { Controller, type Deps, type Resolved } from "../../src/core/controller";
import { MARKER } from "../../src/core/detect";
import { projectAllowed } from "../../src/config";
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
      getToggle: (s, b) => !!store.toggles[`${s}|${b}`], hasToggle: (s, b) => `${s}|${b}` in store.toggles, setToggle: (s, b, on) => { store.toggles[`${s}|${b}`] = on; },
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
  test("autofix cannot be switched on for a merged or closed merge request", async () => {
    const w = world(); (w.cr as any).state = "merged";
    const { c, notes, delivered } = make(w);
    c.attach("s1", "/x"); const st = await c.enable("s1");
    expect(st).toBe("off"); expect(c.report("s1").enabled).toBe(false);
    expect(c.report("s1").detail).toContain("merged");
    await c.pollNow("s1"); expect(delivered).toHaveLength(0); expect(notes).toHaveLength(0);
    expect((await c.enable("s1"))).toBe("off");
  });
  test("a conflict that clears and comes back on the same head reaches the agent again", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }];
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    w.cr.hasConflicts = true; w.cr.updatedAt = "u2"; await c.pollNow("s1");
    expect(delivered.filter((d) => d.text.includes("Merge conflict"))).toHaveLength(1);
    c.setIdle("s1", true);
    await c.pollNow("s1"); expect(delivered.filter((d) => d.text.includes("Merge conflict"))).toHaveLength(1); // still there: not again
    w.cr.hasConflicts = false; w.cr.updatedAt = "u3"; await c.pollNow("s1"); // resolved
    w.cr.hasConflicts = true; w.cr.updatedAt = "u4"; c.setIdle("s1", true); await c.pollNow("s1"); // target moved: same head, conflict again
    expect(delivered.filter((d) => d.text.includes("Merge conflict"))).toHaveLength(2);
  });
  test("a forge still computing mergeability does not count as the conflict clearing", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }];
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    w.cr.hasConflicts = true; w.cr.updatedAt = "u2"; await c.pollNow("s1");
    w.cr.hasConflicts = false; (w.cr as any).mergeCheckPending = true; w.cr.updatedAt = "u3"; await c.pollNow("s1");
    w.cr.hasConflicts = true; (w.cr as any).mergeCheckPending = false; w.cr.updatedAt = "u4"; c.setIdle("s1", true); await c.pollNow("s1");
    expect(delivered.filter((d) => d.text.includes("Merge conflict"))).toHaveLength(1);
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
  test("needs-you holds only the failure that hit the cap: a different failure, a pass and threads still flow (spec section 3)", async () => {
    const w = world(); const { c, delivered, notes } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    for (let i = 1; i <= 4; i++) { w.cr.headSha = `h${i}`; w.cr.updatedAt = `u${i}`; w.pipes = [{ id: i, sha: `h${i}`, status: "failed", url: "p" }]; c.setIdle("s1", true); await c.pollNow("s1"); }
    expect(c.report("s1").status).toBe("needs-you"); const n = delivered.length; const notified = notes.length;
    // the same failure again: still held, and no new notification
    w.cr.headSha = "h5"; w.cr.updatedAt = "u5"; w.pipes = [{ id: 5, sha: "h5", status: "failed", url: "p" }]; c.setIdle("s1", true); await c.pollNow("s1");
    expect(delivered).toHaveLength(n); expect(notes).toHaveLength(notified); expect(c.report("s1").status).toBe("needs-you");
    // a review thread still gets through while needs-you
    w.threads = [{ id: "T", resolvable: true, resolved: false, file: "a.ts", line: 1, notes: [{ id: 1, author: "bob", body: "rename", updatedAt: "t", isSelf: false }] }];
    w.cr.updatedAt = "u6"; c.setIdle("s1", true); await c.pollNow("s1");
    expect(delivered.length).toBe(n + 1); expect(delivered.at(-1)!.text).toContain("Review thread T"); expect(c.report("s1").status).toBe("needs-you");
    // a different failure resets the counter and delivers
    w.log = "completely different error: segfault in module X"; w.cr.headSha = "h7"; w.cr.updatedAt = "u7"; w.pipes = [{ id: 7, sha: "h7", status: "failed", url: "p" }];
    c.setIdle("s1", true); await c.pollNow("s1");
    expect(delivered.at(-1)!.text).toContain("segfault"); expect(c.report("s1").status).not.toBe("needs-you");
  });
  test("a pass takes the session out of needs-you", async () => {
    const w = world(); const { c } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    for (let i = 1; i <= 4; i++) { w.cr.headSha = `h${i}`; w.cr.updatedAt = `u${i}`; w.pipes = [{ id: i, sha: `h${i}`, status: "failed", url: "p" }]; c.setIdle("s1", true); await c.pollNow("s1"); }
    expect(c.report("s1").status).toBe("needs-you");
    w.cr.headSha = "h9"; w.cr.updatedAt = "u9"; w.pipes = [{ id: 9, sha: "h9", status: "success", url: "p" }]; c.setIdle("s1", true); await c.pollNow("s1");
    expect(c.report("s1").status).not.toBe("needs-you"); expect(c.report("s1").attempts).toBe(0);
  });
  test("auth: only a 401 is expiry, the user is told once, and polling backs off; a 403 is a refusal", async () => {
    const { HttpError } = await import("../../src/http");
    const w = world(); const { c, notes } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    w.provider.getChangeRequest = async () => { throw new HttpError(401, "no"); };
    await c.pollNow("s1"); await c.pollNow("s1"); await c.pollNow("s1");
    expect(notes.filter((n) => n.includes("authentication expired"))).toHaveLength(1);
    expect(c.report("s1").errors).toBeGreaterThanOrEqual(3);
    w.provider.getChangeRequest = async () => { throw new HttpError(403, "forbidden"); }; await c.pollNow("s1");
    expect(c.report("s1").status).toBe("offline"); expect(c.report("s1").detail).toContain("403");
  });
  test("nothing credential-shaped is delivered to the agent (logs, thread text)", async () => {
    const w = world(); w.log = "curl https://gitlab/x?private_token=abc123def456\nAuthorization: Bearer glpat-SECRET0123456789abcdef\nreal failure line";
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain("real failure line");
    expect(delivered[0]!.text).not.toContain("glpat-SECRET0123456789abcdef");
    expect(delivered[0]!.text).not.toContain("Bearer glpat");
  });
  test("per-MR state keeps the last seen head commit, the MR state and the threads seen resolved (spec section 7)", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p" }];
    w.threads = [{ id: "R", resolvable: true, resolved: true, notes: [{ id: 1, author: "bob", body: "ok", updatedAt: "t", isSelf: false }] }];
    const { c, store } = make(w) as any;
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    const st: any = Object.values(store.mr)[0];
    expect(st.headSha).toBe("h1"); expect(st.mrState).toBe("open"); expect(st.resolvedThreads).toEqual(["R"]);
  });
  test("a failing delivery is not silent: the user is told once and status keeps the reason", async () => {
    const w = world(); const { c, notes } = make(w, { host: { deliver: async () => { throw new Error("session.synthetic is not available"); }, notify: (_i: any, l: any, m: any) => { notes.push(`${l}:${m}`); }, log() {} } as any });
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    w.cr.updatedAt = "u2"; w.pipes = [{ id: 2, sha: "h1", status: "failed", url: "p" }]; c.setIdle("s1", true); await c.pollNow("s1");
    expect(notes.filter((n) => n.includes("could not deliver"))).toHaveLength(1);
    expect(c.report("s1").detail).toContain("session.synthetic");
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
    expect(c.report("a").status).toBe("off"); expect(notes.some((n) => n.includes("taken over"))).toBe(false); // the user is not told: the panel shows it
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
  test("threads for the UI come without the plugin's hidden marker", async () => {
    const w = world(); const note = (n: number, body: string) => ({ id: n, author: "bot", body, updatedAt: "", isSelf: true });
    w.threads = [{ id: "T1", resolvable: true, resolved: false, notes: [note(1, `Fixed it.\n\n${MARKER}`), note(2, `${MARKER}\nsecond`)] }];
    const { c } = make(w);
    c.attach("s1", "/x"); c.view("s1"); await (c as any).tick((c as any).s.get("s1"));
    const t = await c.threads("s1");
    expect(t[0]!.notes.map((n) => n.body)).toEqual(["Fixed it.", "second"]);
  });
  test("a failing thread list is not asked for again on every poll, but once a minute", async () => {
    const w = world(); let asked = 0; let t = 1_000_000;
    (w.provider as any).listThreads = async () => { asked++; throw new Error("429"); };
    const { c } = make(w, { now: () => t });
    c.attach("s1", "/x"); c.view("s1");
    const u = () => (c as any).s.get("s1");
    for (let i = 0; i < 4; i++) { await (c as any).tick(u()); t += 10_000; } // four polls within 40 s
    expect(asked).toBe(1);
    t += 30_000; await (c as any).tick(u()); // a minute after the failure
    expect(asked).toBe(2);
  });
  test("the comment count is the number of unresolved threads", async () => {
    const w = world(); w.cr.commentCount = 5;
    const note = (n: number) => ({ id: n, author: "a", body: "x", updatedAt: "", isSelf: false });
    w.threads = [
      { id: "T1", resolvable: true, resolved: false, notes: [note(1)] }, // counts
      { id: "T2", resolvable: true, resolved: true, notes: [note(2)] }, // resolved
      { id: "T3", resolvable: false, resolved: false, notes: [note(3)] }, // a plain comment, nothing to resolve
      { id: "T4", resolvable: true, resolved: false, notes: [note(4), note(5)] }, // counts once, however many notes
    ];
    const { c } = make(w);
    c.attach("s1", "/x"); c.view("s1"); // a UI looking keeps the display-only poll going
    await (c as any).tick((c as any).s.get("s1"));
    expect(c.view("s1").mr?.comments).toBe(2);
    w.threads[0].resolved = true; w.cr.updatedAt = "u2"; // resolving one changes the MR: counted again
    await (c as any).tick((c as any).s.get("s1"));
    expect(c.view("s1").mr?.comments).toBe(1);
  });
  test("the CI indicator follows the pipeline of the MR, not only of the head commit", async () => {
    // Merged-results pipelines run on the merge ref, so no pipeline has the branch head sha (h1); an older commit's pipeline is stale.
    const MR = "refs/merge-requests/56/merge";
    const w = world(); w.pipes = [{ id: 7, sha: "old", ref: "fix", status: "failed", url: "p" }, { id: 9, sha: "merge-commit", ref: MR, status: "success", url: "p" }];
    const { c } = make(w);
    c.attach("s1", "/x"); c.view("s1"); await (c as any).tick((c as any).s.get("s1")); // a UI is looking: display polling runs
    expect(c.view("s1").ci).toBe("passed"); // pipeline 9; the failed one belongs to an older commit
    w.pipes = [{ id: 7, sha: "old", ref: "fix", status: "failed", url: "p" }]; w.cr.updatedAt = "u2"; // only a stale pipeline remains
    await (c as any).tick((c as any).s.get("s1"));
    expect(c.view("s1").ci).toBe("unknown");
  });
  test("the agent is handed the failure of the MR's merged-results pipeline, and not a failure of an older commit", async () => {
    const w = world(); w.pipes = [{ id: 7, sha: "merge-commit", ref: "refs/merge-requests/56/merge", status: "failed", url: "p7" }];
    const { c, delivered } = make(w);
    c.attach("s1", "/x"); await c.enable("s1"); await c.pollNow("s1");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain("failed");
    expect(c.view("s1").ci).toBe("failed"); // the sidebar and the agent agree
    const w2 = world(); w2.pipes = [{ id: 3, sha: "older-commit", ref: "fix", status: "failed", url: "p3" }]; // right after a push, before the new pipeline
    const x = make(w2); x.c.attach("s1", "/x"); await x.c.enable("s1"); await x.c.pollNow("s1");
    expect(x.delivered).toHaveLength(0);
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

  describe("several merge requests in one session", () => {
    /** The branch's MR is 56; the agent adds 99. Pipelines and MRs are per number. */
    function two(over: Partial<Deps> = {}) {
      const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p1" }];
      w.other = { number: 99, title: "other", url: "http://mr/99", sourceBranch: "other", headSha: "o1", updatedAt: "ou1" };
      w.otherPipes = [{ id: 5, sha: "o1", status: "failed", url: "http://p/5" }];
      w.otherJobs = [{ id: 51, name: "build", stage: "build", url: "http://j/51", allowFailure: false, status: "failed" }, { id: 52, name: "lint", stage: "test", url: "j52", allowFailure: false, status: "success" }];
      w.calls = [] as string[];
      const p = w.provider as any;
      p.getChangeRequest = async (_r: any, n: number) => (n === 99 ? { ...w.cr, ...w.other } : { ...w.cr });
      p.listPipelines = async (_r: any, n: number) => (n === 99 ? w.otherPipes : w.pipes);
      p.listJobs = async (_r: any, id: number) => (id === 5 ? w.otherJobs : w.jobs);
      p.postComment = async (_r: any, n: number, b: string) => { w.calls.push(`comment:${n}:${b}`); };
      return { w, ...make(w, over) };
    }
    test("a session that takes over the branch's MR leaves the other session's added one polling", async () => {
      const { c } = two({ autoStart: true });
      c.attach("s1", "/x"); c.attach("s2", "/x"); await c.enable("s1"); await c.track("s1", "99");
      const added = (c as any).s.get("s1").extras[0];
      await new Promise((r) => setTimeout(r, 20));
      await c.enable("s2"); await new Promise((r) => setTimeout(r, 20));
      expect(added.enabled).toBe(true);
      expect(added.timer !== undefined || added.polling).toBe(true);
      expect(added.abort.signal.aborted).toBe(false);
      c.detach("s1"); c.detach("s2");
    });
    test("an added MR is shown next to the branch's, and its failure reaches the agent with the tool hint", async () => {
      const { w, c, delivered } = two();
      c.attach("s1", "/x"); await c.enable("s1");
      const r = await c.track("s1", "99");
      expect(r.number).toBe(99);
      await (c as any).tick((c as any).s.get("s1").extras[0]);
      const v = c.view("s1");
      expect(v.mr?.number).toBe(56); expect(v.mrs?.map((e) => e.mr.number)).toEqual([56, 99]);
      expect(v.mrs![1]!.ci).toBe("failed");
      expect(v.mrs![1]!.ciDetail?.failed).toEqual([{ name: "build", url: "http://j/51" }]); expect(v.mrs![1]!.ciDetail?.pipelineUrl).toBe("http://p/5");
      expect(delivered).toHaveLength(1);
      expect(delivered[0]!.text).toContain("MR !99"); expect(delivered[0]!.text).toContain("mr: 99");
      await c.comment("s1", "done", 99); await c.comment("s1", "mine");
      expect(w.calls.map((x: string) => x.split(":").slice(0, 2).join(":"))).toEqual(["comment:99", "comment:56"]);
    });
    test("the agent is told what it did wrong: unknown MR, duplicates and addresses it cannot resolve", async () => {
      const { c } = two();
      c.attach("s1", "/x"); await c.enable("s1");
      await expect(c.comment("s1", "x", 77)).rejects.toThrow("autofix_add_mr");
      await expect(c.track("s1", "56")).rejects.toThrow("already watched");
      await expect(c.track("s1", "https://example.test/g/p/-/merge_requests/3")).rejects.toThrow("not a merge request number");
      await c.track("s1", "!99"); await expect(c.track("s1", "99")).rejects.toThrow("already watched");
    });
    test("report lists the added MRs (shown by /autofix status)", async () => {
      const { c } = two();
      c.attach("s1", "/x"); await c.track("s1", 99);
      expect(c.report("s1").added).toEqual([{ number: 99, ref: "99", title: "other", url: "http://mr/99", enabled: false }]);
    });
    test("only the session's own project can be added, and a number only once", async () => {
      const { w, c } = two();
      (w.provider as any).resolveChangeRequestUrl = async (u: string) => ({ repo: { host: "h", path: "other/private" }, number: Number(u.split("/").pop()) });
      c.attach("s1", "/x"); await c.enable("s1");
      await expect(c.track("s1", "other/private!3")).rejects.toThrow("only merge requests of this project"); // by reference; the web address of a merge request is not limited
      expect(c.view("s1").mrs).toBeUndefined();
      (w.provider as any).resolveChangeRequestUrl = async () => ({ repo, number: 56 });
      await expect(c.track("s1", "http://x/g/p/-/merge_requests/56")).rejects.toThrow("already watched"); // the branch's own number
    });
    test("restore is once per session, and a saved MR that ended is not brought back", async () => {
      const saved: any = { s1: [{ path: "g/p", number: 99 }] };
      const { w, c } = two({ persist: { getToggle: () => false, setToggle() {}, getMr: () => ({ handled: [], failures: { count: 0 }, hadFailure: false }), setMr() {}, getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; } } });
      let warned = 0; ((c as any).d.host).log = (l: string) => { if (l === "warn") warned++; };
      c.attach("s1", "/x"); await c.restore("s1"); await c.restore("s1");
      expect((c as any).s.get("s1").extras).toHaveLength(1); expect(warned).toBe(0); // the second call did not try to add it again
      const again = two({ persist: (c as any).d.persist });
      again.c.attach("s2", "/x"); saved.s2 = [{ path: "g/p", number: 99 }]; again.w.other.state = "merged"; await again.c.restore("s2");
      expect((again.c as any).s.get("s2").extras).toHaveLength(0); expect(saved.s2).toEqual([]);
    });
    test("two simultaneous adds of the same MR make one unit", async () => {
      const { c } = two();
      c.attach("s1", "/x"); await c.enable("s1");
      const r = await Promise.allSettled([c.track("s1", 99), c.track("s1", "!99"), c.track("s1", 99)]);
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect((c as any).s.get("s1").extras).toHaveLength(1);
      expect((await c.track("s1", 99).catch((e) => e.message))).toContain("already watched");
    });
    test("two units of a session never deliver at the same time, even while one awaits its needs-you comment", async () => {
      const { w, c, delivered } = two({ maxAttempts: 0 });
      // The branch's MR: a failed pipeline (hits the cap at once: a slow comment is posted) plus a review thread. The added MR: a conflict.
      w.pipes = [{ id: 1, sha: "h1", status: "failed", url: "p1" }];
      w.threads = [{ id: "T", resolvable: true, resolved: false, file: "a.ts", line: 1, notes: [{ id: 1, author: "bob", body: "rename", updatedAt: "t", isSelf: false }] }];
      w.other.hasConflicts = true; w.otherPipes = [];
      const post = (w.provider as any).postComment; let busyWhilePosting: boolean | undefined;
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      const root = (c as any).s.get("s1");
      (w.provider as any).postComment = async (...a: any[]) => { busyWhilePosting = !(c as any).free(root); await new Promise((r) => setTimeout(r, 30)); return post(...a); };
      c.setIdle("s1", false); // the agent is busy: both units queue their events
      await (c as any).tick(root); await (c as any).tick(root.extras[0]);
      expect(delivered).toHaveLength(0);
      root.idle = true; // idle now, and both units flush at the same moment (as on enable or setIdle)
      await Promise.all([(c as any).flush(root), (c as any).flush(root.extras[0])]);
      expect(busyWhilePosting).toBe(true); // while the first unit awaits (its batch is taken, not yet delivered) the session already counts as busy
      expect(delivered).toHaveLength(1); // the second unit waits: the first one is mid-hand-over
      c.setIdle("s1", false); c.setIdle("s1", true);
      await new Promise((r) => setTimeout(r, 60));
      expect(delivered).toHaveLength(2); // and goes out when the agent is idle again
    });
    test("a fork's saved upstream MR is restored (the branch's MR is detected first), and a saved MR that fails to restore for now is kept", async () => {
      const saved: any = { s1: [{ path: "up/p", number: 99 }, { path: "gone/proj", number: 7 }] };
      const { w, c } = two({ persist: { getToggle: () => false, setToggle() {}, getMr: () => ({ handled: [], failures: { count: 0 }, hadFailure: false }), setMr() {}, getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; } } });
      w.cr.repo = { host: "h", path: "up/p" }; // the branch's MR is in the upstream project of a fork
      (w.provider as any).findRepo = async (p: string) => { if (p === "gone/proj") throw new Error("503 service unavailable"); return { host: "h", path: p }; }; // a transient failure
      c.attach("s1", "/x"); await c.restore("s1");
      expect((c as any).s.get("s1").extras.map((e: any) => e.pinned)).toEqual([99]); // restored although the root MR was not detected before
      await c.track("s1", 56).catch(() => {}); await c.untrack("s1", "up/p!99"); // an upstream MR is another project, so it is named with it; any later save rewrites the list ...
      expect(saved.s1).toEqual([{ path: "gone/proj", number: 7 }]); // ... and keeps the one that could not be restored
    });
    test("a saved MR that fails to restore for a transient reason is retried, and the user is told once", async () => {
      const saved: any = { s1: [{ path: "g/p", number: 99 }] };
      const { w, c, notes } = two({ persist: { getToggle: () => false, setToggle() {}, getMr: () => ({ handled: [], failures: { count: 0 }, hadFailure: false }), setMr() {}, getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; } } });
      const get = (w.provider as any).getChangeRequest; w.down = true;
      (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99 && w.down) throw new Error("502 bad gateway"); return get(r, n); };
      c.attach("s1", "/x"); await c.restore("s1");
      expect((c as any).s.get("s1").extras).toHaveLength(0);
      expect(notes.filter((n) => n.includes("Could not restore"))).toHaveLength(1); // not silently absent
      await c.restore("s1"); expect(notes.filter((n) => n.includes("Could not restore"))).toHaveLength(1); // still down: tried again, not announced again
      expect(saved.s1).toEqual([{ path: "g/p", number: 99 }]); // and still saved
      w.down = false; await c.restore("s1"); // the forge is back
      expect((c as any).s.get("s1").extras.map((e: any) => e.pinned)).toEqual([99]);
      await c.restore("s1"); expect((c as any).s.get("s1").extras).toHaveLength(1); // no duplicate
    });
    describe("saved MRs that cannot be restored", () => {
      const withSaved = (list: any[]) => {
        const saved: any = { s1: list };
        const m = two({ persist: { getToggle: () => false, setToggle() {}, getMr: () => ({ handled: [], failures: { count: 0 }, hadFailure: false }), setMr() {}, getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; } } });
        return { ...m, saved };
      };
      test("a deleted MR (404) is dropped from the saved list, with a notice, and not retried", async () => {
        const { w, c, notes, saved } = withSaved([{ path: "g/p", number: 99 }]);
        const get = (w.provider as any).getChangeRequest; let calls = 0;
        (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99) { calls++; throw new HttpError(404, "not found"); } return get(r, n); };
        c.attach("s1", "/x"); await c.restore("s1");
        expect(saved.s1).toEqual([]); expect(notes.filter((n) => n.includes("Dropped the saved merge request !99"))).toHaveLength(1);
        await c.restore("s1"); await c.restore("s1"); expect(calls).toBe(1); // not tried again
      });
      test("a number the user added by hand while the entry was pending is not retried and not listed twice", async () => {
        const { w, c, saved } = withSaved([{ path: "g/p", number: 99 }]);
        const get = (w.provider as any).getChangeRequest; w.down = true;
        (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99 && w.down) throw new Error("502"); return get(r, n); };
        c.attach("s1", "/x"); await c.restore("s1"); expect((c as any).s.get("s1").unrestored).toHaveLength(1);
        w.down = false; await c.track("s1", 99); // added by hand
        await c.restore("s1");
        expect((c as any).s.get("s1").unrestored).toEqual([]); expect(saved.s1).toEqual([{ path: "g/p", number: 99, by: "agent", on: false }]);
      });
      test("a saved MR that is not restored yet can be removed", async () => {
        const { w, c, saved } = withSaved([{ path: "g/p", number: 99 }, { path: "g/p", number: 98 }]);
        const get = (w.provider as any).getChangeRequest;
        (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99) throw new Error("502"); return get(r, n); };
        c.attach("s1", "/x"); await c.restore("s1");
        expect((c as any).s.get("s1").unrestored.map((x: any) => x.number)).toContain(99);
        c.untrack("s1", 99);
        expect((c as any).s.get("s1").unrestored.some((x: any) => x.number === 99)).toBe(false);
        expect(saved.s1.some((x: any) => x.number === 99)).toBe(false);
        expect(() => c.untrack("s1", 99)).toThrow("not one of");
      });
      test("an outage (network error, 5xx) never uses up the tries: the saved MR stays", async () => {
        const { w, c, saved } = withSaved([{ path: "g/p", number: 99 }]);
        const get = (w.provider as any).getChangeRequest;
        (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99) throw (n % 2 ? new HttpError(503, "down") : new Error("ECONNRESET")); return get(r, n); };
        c.attach("s1", "/x");
        for (let i = 0; i < 25; i++) await c.restore("s1");
        expect(saved.s1).toEqual([{ path: "g/p", number: 99 }]);
      });
      test("rate limiting (429) and timeouts (408) are transient: they never use up the tries", async () => {
        const { w, c, saved } = withSaved([{ path: "g/p", number: 99 }]);
        const get = (w.provider as any).getChangeRequest;
        (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99) throw new HttpError(n % 2 ? 429 : 408, "slow down"); return get(r, n); };
        c.attach("s1", "/x");
        for (let i = 0; i < 25; i++) await c.restore("s1");
        expect(saved.s1).toEqual([{ path: "g/p", number: 99 }]);
      });
      test("enable does not wait for the saved MRs that are being restored", async () => {
        const { w, c } = withSaved([{ path: "g/p", number: 99 }]);
        const get = (w.provider as any).getChangeRequest;
        let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
        c.attach("s1", "/x"); await c.restore("s1");
        (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99) await gate; return get(r, n); };
        const st = await Promise.race([c.enable("s1"), new Promise((r) => setTimeout(() => r("slow"), 200))]);
        expect(st).not.toBe("slow"); release();
      });
      test("an entry the forge keeps refusing (4xx) is given up after a number of tries", async () => {
        const { w, c, notes, saved } = withSaved([{ path: "g/p", number: 99 }]);
        const get = (w.provider as any).getChangeRequest;
        (w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99) throw new HttpError(403, "forbidden"); return get(r, n); };
        c.attach("s1", "/x");
        for (let i = 0; i < 12; i++) await c.restore("s1");
        expect(saved.s1).toEqual([]); expect(notes.some((n) => n.includes("Dropped the saved merge request !99"))).toBe(true);
      });
    });
    test("the session is released on every way out of a flush: the needs-you cap, and a throw", async () => {
      const a = two({ maxAttempts: 0 }); a.w.pipes = [{ id: 1, sha: "h1", status: "failed", url: "p1" }];
      a.c.attach("s1", "/x"); await a.c.enable("s1"); await a.c.track("s1", 99);
      const root = (a.c as any).s.get("s1");
      await (a.c as any).tick(root); await (a.c as any).flush(root);
      expect(a.c.report("s1").status).toBe("needs-you");
      expect(root.working).toBe(false); expect((a.c as any).free(root)).toBe(true);
      await (a.c as any).tick(root.extras[0]); // the added MR hits the cap too, and releases the session as well
      expect(root.extras[0].working).toBe(false); expect((a.c as any).free(root)).toBe(true);
      // a throw after the reservation (here: saving the handled ids) must not leave the session blocked either
      const persist = { getToggle: () => false, setToggle() {}, getMr: () => ({ handled: [], failures: { count: 0 }, hadFailure: false }), setMr() { throw new Error("disk full"); } };
      const b = two({ persist: persist as any });
      b.c.attach("s1", "/x"); await b.c.enable("s1");
      const r2 = (b.c as any).s.get("s1");
      await (b.c as any).tick(r2).catch(() => {}); await (b.c as any).flush(r2).catch(() => {});
      expect(r2.working).toBe(false); expect((b.c as any).free(r2)).toBe(true);
    });
    test("an own-branch MR that was not detected yet cannot be added a second time", async () => {
      const { w, c } = two(); w.noMr = true;
      c.attach("s1", "/x"); await c.enable("s1"); expect((c as any).s.get("s1").cr).toBeUndefined();
      w.noMr = false;
      await expect(c.track("s1", 56)).rejects.toThrow("already watched");
      expect((c as any).s.get("s1").extras).toHaveLength(0);
    });
    test("an added MR whose lock another instance holds shows up as other-instance when the session is enabled, and the root is not held back", async () => {
      const { c, notes } = two({ lock: { acquire: (k: string) => !k.endsWith("!99"), release() {} } });
      c.attach("s1", "/x"); await c.track("s1", 99);
      await c.enable("s1"); await new Promise((r) => setTimeout(r, 10));
      expect((c as any).s.get("s1").extras[0].status).toBe("other-instance");
      expect(notes.some((n) => n.includes("MR !99 is watched by another instance"))).toBe(false);
    });
    test("the same number added at once is added once", async () => {
      const { c } = two(); c.attach("s1", "/x"); await c.enable("s1");
      const r = await Promise.allSettled([c.track("s1", 99), c.track("s1", "!99"), c.track("s1", 99)]);
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(r.filter((x) => x.status === "rejected").every((x: any) => /already/.test(String(x.reason)))).toBe(true);
      expect((c as any).s.get("s1").extras).toHaveLength(1);
    });
    test("a start that throws on enable is logged and does not leave the added MR unscheduled", async () => {
      const logs: string[] = [];
      const m = two({ autoStart: true, host: { deliver: async () => {}, notify() {}, log: (_l: string, msg: string) => { logs.push(msg); } } as any });
      m.c.attach("s1", "/x"); await m.c.track("s1", 99);
      const orig = (m.c as any).detect.bind(m.c);
      (m.c as any).detect = async (s: any) => { if (s.owner) throw new Error("boom"); return orig(s); };
      await m.c.enable("s1"); await new Promise((r) => setTimeout(r, 20));
      expect(logs.some((l) => l.includes("starting MR !99 failed: Error: boom"))).toBe(true);
      expect((m.c as any).s.get("s1").extras[0].timer).toBeDefined(); // the poll takes it from here
      m.c.dispose();
    });
    test("switching to a branch whose own MR is an added one drops the added entry", async () => {
      let branch = "fix";
      const { w, c, notes } = two({ resolve: async () => ({ ok: true, provider: w0().provider, repo, branch, branchKey: branch, mrKey: (n: number) => `h/g/p!${n}` }) as any });
      function w0() { return w; }
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      branch = "other"; (w.provider as any).findChangeRequest = async () => ({ ...w.cr, ...w.other });
      await (c as any).followBranch((c as any).s.get("s1"));
      const root = (c as any).s.get("s1");
      expect(root.cr.number).toBe(99); expect(root.extras).toHaveLength(0);
      expect(c.view("s1").mrs).toBeUndefined();
      expect(notes.some((n) => n.includes("is this branch's own merge request now"))).toBe(false);
    });
    test("an MR removed while its flush is in flight delivers nothing", async () => {
      const { w, c, delivered } = two();
      w.threads = [{ id: "T", resolvable: true, resolved: false, file: "a.ts", line: 1, notes: [{ id: 1, author: "bob", body: "rename", updatedAt: "t", isSelf: false }] }];
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      const root = (c as any).s.get("s1"); const extra = root.extras[0];
      c.setIdle("s1", false); await (c as any).tick(extra); // the added MR has events queued (a failed pipeline and a thread)
      expect(extra.queue.hasThreadEvents()).toBe(true);
      const list = (w.provider as any).listThreads; (w.provider as any).listThreads = async () => { await new Promise((r) => setTimeout(r, 20)); return list(); };
      root.idle = true;
      const flushing = (c as any).flush(extra); // waits in the thread re-check ...
      c.untrack("s1", 99); // ... and the user removes the MR meanwhile
      await flushing;
      expect(delivered).toHaveLength(0); expect(extra.working).toBe(false);
    });
    test("an address is resolved by the forge", async () => {
      const { w, c } = two();
      (w.provider as any).resolveChangeRequestUrl = async (u: string) => (u === "http://mr/99" ? { repo, number: 99 } : undefined);
      c.attach("s1", "/x"); await c.enable("s1");
      expect((await c.track("s1", "http://mr/99")).number).toBe(99);
    });
    test("an MR that ended is dropped, saved or not; the session keeps going", async () => {
      const saved: any = {};
      const { w, c, notes } = two({ persist: { getToggle: () => false, setToggle() {}, getMr: () => ({ handled: [], failures: { count: 0 }, hadFailure: false }), setMr() {}, getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; } } });
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      w.other.state = "merged"; w.other.updatedAt = "ou2";
      await (c as any).tick((c as any).s.get("s1").extras[0]);
      expect(c.report("s1").enabled).toBe(true);
      expect(notes.some((n) => n.includes("merged"))).toBe(true);
      expect(c.view("s1").mrs).toBeUndefined(); // dropped from the list ...
      expect(saved.s1 ?? []).toEqual([]); // ... and from what is saved
      expect(() => c.untrack("s1", 99)).toThrow("not one of");
    });
    test("an added MR that is off is dropped once it is merged", async () => {
      const { w, c, notes } = two();
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      c.disable("s1", undefined, { ref: 99 });
      c.view("s1"); // someone is looking: display polling runs for the off MR
      w.other.state = "merged"; w.other.updatedAt = "ou2";
      await (c as any).tick((c as any).s.get("s1").extras[0]);
      expect(c.view("s1").mrs).toBeUndefined();
      expect(notes.some((n) => n.includes("merged"))).toBe(true);
    });
    test("the branch's own MR merging leaves the added open MRs watched", async () => {
      const { w, c } = two();
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      w.cr.state = "merged"; w.cr.updatedAt = "u9"; await c.pollNow("s1");
      const on = Object.fromEntries(c.view("s1").mrs!.map((e) => [e.mr.ref, e.mr.enabled]));
      expect(on["99"]).toBe(true); expect(on["56"]).toBe(false);
    });
    test("autofix is switched on and off for each merge request by itself", async () => {
      const { w, c, notes } = two();
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      const on = () => Object.fromEntries(c.view("s1").mrs!.map((e) => [e.mr.ref, e.mr.enabled]));
      expect(on()).toEqual({ "56": true, "99": true });
      c.disable("s1", undefined, { ref: 99 }); // turning off the added one: the branch's own merge request keeps going
      expect(on()).toEqual({ "56": true, "99": false });
      expect(c.view("s1").enabled).toBe(true);
      expect(notes.some((n) => n.includes("Autofix off for MR 99"))).toBe(false);
      await expect(c.mrStatus("s1", 99)).rejects.toThrow("autofix is off for MR 99"); // its tools are off, the other's are not
      expect((await c.mrStatus("s1")).mr.number).toBe(56);
      await c.enable("s1", { ref: 99 }); expect(on()).toEqual({ "56": true, "99": true });
      c.disable("s1", undefined, { ref: 56 }); // and the other way round: the branch's own off, the added one on
      expect(on()).toEqual({ "56": false, "99": true });
      expect((await c.mrStatus("s1", 99)).mr.number).toBe(99);
      await expect(c.mrStatus("s1")).rejects.toThrow("autofix is off for this branch's merge request");
      c.disable("s1"); expect(on()).toEqual({ "56": false, "99": false }); // the whole session
      await c.enable("s1", { ref: 99 }); expect(on()).toEqual({ "56": false, "99": true }); // one back on
      await c.enable("s1"); expect(on()).toEqual({ "56": true, "99": true }); // all back on
      void w;
    });
    test("an old save without a state follows the session, whenever the session is switched on", async () => {
      const toggles: any = { "s1|fix": true }; const saved: any = { s1: [{ path: "g/p", number: 99, by: "agent" }] };
      const persist = { getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; }, getToggle: (s: string, b: string) => !!toggles[`${s}|${b}`], hasToggle: (s: string, b: string) => `${s}|${b}` in toggles, setToggle: (s: string, b: string, on: boolean) => { toggles[`${s}|${b}`] = on; } };
      const state = (c: any) => Object.fromEntries(c.view("s1").mrs!.map((e: any) => [e.mr.ref, e.mr.enabled]));
      // the session is switched on first, the saved merge request comes back afterwards
      const a = two(); (a.c as any).d.persist = { ...(a.c as any).d.persist, ...persist };
      a.c.attach("s1", "/x"); await a.c.enable("s1"); await a.c.restore("s1");
      expect(state(a.c)).toEqual({ "56": true, "99": true });
      // the normal order: restored while the session is still off, switched on by restore()
      const b = two(); (b.c as any).d.persist = { ...(b.c as any).d.persist, ...persist };
      b.c.attach("s1", "/x"); await b.c.restore("s1");
      expect(state(b.c)).toEqual({ "56": true, "99": true });
      // it comes back late (the forge failed at first): the session is on by then
      const c2 = two(); (c2.c as any).d.persist = { ...(c2.c as any).d.persist, ...persist };
      const get = (c2.w.provider as any).getChangeRequest; let down = true;
      (c2.w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99 && down) throw new Error("502"); return get(r, n); };
      c2.c.attach("s1", "/x"); await c2.c.restore("s1"); expect((c2.c as any).s.get("s1").unrestored).toHaveLength(1);
      down = false; await c2.c.enable("s1"); await new Promise((r) => setTimeout(r, 30)); // enable() retries the saved ones in the background
      expect(state(c2.c)).toEqual({ "56": true, "99": true });
    });
    test("a session-wide switch also applies to saved merge requests that have not been read back", async () => {
      const toggles: any = { "s1|fix": true }; let saved: any = { s1: [{ path: "g/p", number: 99, by: "agent", on: true }] };
      const mkc = () => { const x = two(); (x.c as any).d.persist = { ...(x.c as any).d.persist, getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, e: any) => { saved[s] = e; }, getToggle: (s: string, b: string) => !!toggles[`${s}|${b}`], hasToggle: (s: string, b: string) => `${s}|${b}` in toggles, setToggle: (s: string, b: string, on: boolean) => { toggles[`${s}|${b}`] = on; } }; return x; };
      const state = (c: any) => Object.fromEntries(c.view("s1").mrs!.map((e: any) => [e.mr.ref, e.mr.enabled]));
      // off, before anything was read back: the saved entry comes back off, whatever it was saved as
      const a = mkc(); a.c.attach("s1", "/x"); a.c.disable("s1");
      expect(saved.s1).toEqual([{ path: "g/p", number: 99, by: "agent", on: false }]);
      toggles["s1|fix"] = true; await a.c.restore("s1");
      expect(state(a.c)).toEqual({ "56": true, "99": false });
      // on, before anything was read back
      saved = { s1: [{ path: "g/p", number: 99, by: "agent", on: false }] };
      const b = mkc(); b.c.attach("s1", "/x"); await b.c.enable("s1"); await b.c.restore("s1");
      expect(state(b.c)).toEqual({ "56": true, "99": true });
      // off while a saved entry is still waiting for a retry (the forge failed for it at first)
      saved = { s1: [{ path: "g/p", number: 99, by: "agent", on: true }] };
      const d = mkc(); const get = (d.w.provider as any).getChangeRequest; let down = true;
      (d.w.provider as any).getChangeRequest = async (r: any, n: number) => { if (n === 99 && down) throw new Error("502"); return get(r, n); };
      d.c.attach("s1", "/x"); await d.c.restore("s1"); expect((d.c as any).s.get("s1").unrestored).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 30)); // the retry that restore() started in the background has failed and finished
      d.c.disable("s1"); expect(saved.s1[0].on).toBe(false);
      down = false; await (d.c as any).retryUnrestored((d.c as any).s.get("s1"));
      expect(state(d.c)).toEqual({ "56": false, "99": false });
    });
    test("switching a merge request to the state it is already in does nothing", async () => {
      const { c, notes } = two();
      c.attach("s1", "/x"); await c.enable("s1"); await c.track("s1", 99);
      const quiet = () => { const n = notes.length; return () => notes.length === n; };
      let same = quiet(); c.disable("s1", undefined, { ref: 99 }); expect(same()).toBe(true); // switching is silent: the panel shows it
      same = quiet(); c.disable("s1", undefined, { ref: 99 }); expect(same()).toBe(true); // off already
      await c.enable("s1", { ref: 99 }); same = quiet(); await c.enable("s1", { ref: 99 }); expect(same()).toBe(true); // on already
      same = quiet(); await c.enable("s1", { ref: 56 }); expect(same()).toBe(true); // the branch's own, on already
    });
    test("each merge request comes back after a restart in the state it was left in", async () => {
      const saved: any = {}; const toggles: any = {};
      const persist = { getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; }, getToggle: (s: string, b: string) => !!toggles[`${s}|${b}`], hasToggle: (s: string, b: string) => `${s}|${b}` in toggles, setToggle: (s: string, b: string, on: boolean) => { toggles[`${s}|${b}`] = on; } };
      const first = two(); (first.c as any).d.persist = { ...(first.c as any).d.persist, ...persist };
      first.c.attach("s1", "/x"); await first.c.enable("s1"); await first.c.track("s1", 99);
      first.c.disable("s1", undefined, { ref: 56 }); // the added one stays on
      expect(saved.s1).toEqual([{ path: "g/p", number: 99, by: "agent", on: true }]);
      const second = two(); (second.c as any).d.persist = { ...(second.c as any).d.persist, ...persist };
      second.c.attach("s1", "/x"); await second.c.restore("s1");
      expect(Object.fromEntries(second.c.view("s1").mrs!.map((e) => [e.mr.ref, e.mr.enabled]))).toEqual({ "56": false, "99": true });
      // an entry saved by an older version has no state: it follows the branch's remembered choice
      const old = two(); toggles["s2|fix"] = true; saved.s2 = [{ path: "g/p", number: 99, by: "agent" }]; (old.c as any).d.persist = { ...(old.c as any).d.persist, ...persist };
      old.c.attach("s2", "/x"); await old.c.restore("s2");
      expect(Object.fromEntries(old.c.view("s2").mrs!.map((e) => [e.mr.ref, e.mr.enabled]))).toEqual({ "56": true, "99": true });
    });
    test("added MRs survive a restart and are switched on and off with the session", async () => {
      const saved: any = {};
      const persist = { getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, x: any) => { saved[s] = x; } };
      const first = two(); (first.c as any).d.persist = { ...(first.c as any).d.persist, ...persist };
      first.c.attach("s1", "/x"); await first.c.track("s1", 99);
      expect(saved.s1).toEqual([{ path: "g/p", number: 99, by: "agent", on: false }]);
      const second = two(); (second.c as any).d.persist = { ...(second.c as any).d.persist, ...persist };
      second.c.attach("s1", "/x"); await second.c.restore("s1");
      second.c.view("s1"); await (second.c as any).tick((second.c as any).s.get("s1"));
      expect(second.c.view("s1").mrs?.map((e) => e.mr.number)).toEqual([56, 99]);
      await second.c.enable("s1"); second.c.disable("s1");
      expect(second.c.view("s1").mrs).toHaveLength(2);
    });
    test("an MR added while autofix is off is shown (view only) and delivers nothing", async () => {
      const { c, delivered } = two();
      c.attach("s1", "/x"); await c.track("s1", 99); c.view("s1");
      for (const u of [(c as any).s.get("s1"), (c as any).s.get("s1").extras[0]]) await (c as any).tick(u);
      expect(c.view("s1").mrs![1]!.ci).toBe("failed"); expect(delivered).toHaveLength(0);
    });
  });
  test("CI details of the MR's pipeline: failed jobs by name, counts, and the pipeline address", async () => {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "failed", url: "http://p/1" }];
    w.jobs = [{ id: 11, name: "e2e (2.0.0)", stage: "test", url: "http://j/11", allowFailure: false, status: "failed" }, { id: 12, name: "unit", stage: "test", url: "j", allowFailure: false, status: "success" }];
    const { c } = make(w);
    c.attach("s1", "/x"); c.view("s1"); await (c as any).tick((c as any).s.get("s1"));
    const d = c.view("s1").ciDetail!;
    expect(d.failed).toEqual([{ name: "e2e (2.0.0)", url: "http://j/11" }]); expect(d.counts.passed).toBe(1); expect(d.pipelineUrl).toBe("http://p/1");
  });
});

describe("merge requests of other projects", () => {
  const other = { host: "h", path: "x/other" };
  /** The branch's MR is g/p!56; x/other has its own !56 (iids repeat across projects) and a !7. */
  function cross(over: Partial<Deps> = {}) {
    const w = world(); w.pipes = [{ id: 1, sha: "h1", status: "success", url: "p1" }];
    const p = w.provider as any;
    const mrs: Record<string, any> = { "x/other!56": { ...w.cr, repo: other, number: 56, title: "theirs", url: "http://x/other/56", headSha: "o1", updatedAt: "ou" }, "x/other!7": { ...w.cr, repo: other, number: 7, title: "seven", url: "http://x/other/7", headSha: "o7", updatedAt: "ou" } };
    w.asked = [] as string[]; // every project the forge was asked about: a refused one must never show up here
    p.findRepo = async (path: string) => { w.asked.push(path); return path === "x/other" ? other : path === "g/p" ? repo : undefined; };
    p.getChangeRequest = async (r: any, n: number) => (r.path === "x/other" ? { ...mrs[`x/other!${n}`] } : { ...w.cr });
    p.listPipelines = async (r: any) => (r.path === "x/other" ? [{ id: 9, sha: "o1", status: "failed", url: "http://p/9" }] : w.pipes);
    p.listJobs = async (_r: any, id: number) => (id === 9 ? [{ id: 91, name: "build", stage: "build", url: "http://j/91", allowFailure: false, status: "failed" }] : w.jobs);
    p.resolveChangeRequestUrl = async (u: string, allow: any) => { const m = /\/(x\/other)\/-\/merge_requests\/(\d+)/.exec(u); return m && allow(m[1]) ? { repo: other, number: Number(m[2]) } : undefined; };
    p.postComment = async (r: any, n: number, b: string) => { w.posted.push(`${r.path}!${n}:${b}`); };
    return { w, ...make(w, over) };
  }
  test("the agent adding a project outside the session's, its upstream and the allowed ones by address is announced", async () => {
    const { c, notes } = cross();
    c.attach("s1", "/x"); await c.enable("s1");
    await c.track("s1", "http://x/x/other/-/merge_requests/7");
    const warn = notes.filter((n) => n.startsWith("warning:") && n.includes("started watching"));
    expect(warn).toHaveLength(1);
    expect(warn[0]).toContain("x/other!7"); expect(warn[0]).toContain("watch.agentAddressAnyProject"); expect(warn[0]).toContain("/autofix remove x/other!7");
  });
  test("no announcement when the user adds it, when the config allows the project, or when it is the session's own", async () => {
    const a = cross(); a.c.attach("s1", "/x"); await a.c.enable("s1");
    await a.c.track("s1", "http://x/x/other/-/merge_requests/7", "user");
    expect(a.notes.some((n) => n.includes("started watching"))).toBe(false);
    const b = cross({ allowProject: (path: string) => path === "x/other" }); b.c.attach("s1", "/x"); await b.c.enable("s1");
    await b.c.track("s1", "http://x/x/other/-/merge_requests/7");
    expect(b.notes.some((n) => n.includes("started watching"))).toBe(false);
  });
  test("watch.agentAddressAnyProject: false limits an address to the same projects as a reference; the user is never limited", async () => {
    const { w, c } = cross({ agentAddressAnyProject: () => false });
    (w.provider as any).parseChangeRequestUrl = (u: string) => { const m = /^http:\/\/x\/(.+?)\/-\/merge_requests\/(\d+)/.exec(u); return m ? { path: m[1], number: Number(m[2]) } : undefined; };
    c.attach("s1", "/x"); await c.enable("s1");
    await expect(c.track("s1", "http://x/x/other/-/merge_requests/7")).rejects.toThrow("watch.agentAddressAnyProject is off");
    expect(c.view("s1").mrs).toBeUndefined();
    const r = await c.track("s1", "http://x/x/other/-/merge_requests/7", "user");
    expect(r).toMatchObject({ number: 7, project: "x/other" });
  });
  test("an address the agent cannot add says why: another host, another project, a project that does not exist", async () => {
    const { w, c } = cross();
    const p = w.provider as any;
    p.parseChangeRequestUrl = (u: string) => { const m = /^http:\/\/(\S+?)\/(.+?)\/-\/merge_requests\/(\d+)/.exec(u); return m ? (m[1] === "x" ? { path: m[2], number: Number(m[3]) } : "other-host") : undefined; };
    c.attach("s1", "/x"); await c.enable("s1");
    await expect(c.track("s1", "x/other!7")).rejects.toThrow("only merge requests of this project (g/p)");
    await expect(c.track("s1", "http://elsewhere/g/p/-/merge_requests/7")).rejects.toThrow("another GitLab host than this session's (h)");
    await expect(c.track("s1", "http://x/g/p/-/issues/7")).rejects.toThrow("not a merge request number, group/project!number or the address of a merge request");
    p.resolveChangeRequestUrl = async () => undefined; // the project of the session itself, but the forge does not know it (no access)
    await expect(c.track("s1", "http://x/g/p/-/merge_requests/7")).rejects.toThrow("project g/p not found (or no access)");
    expect(w.asked).toEqual([]);
  });
  test("the agent cannot add another project unless the config allows it; the user can", async () => {
    const { w, c } = cross();
    c.attach("s1", "/x"); await c.enable("s1");
    await expect(c.track("s1", "x/other!7")).rejects.toThrow("only merge requests of this project");
    expect(w.asked).toEqual([]); // a refused reference caused no lookup of the project
    expect(c.view("s1").mrs).toBeUndefined();
    // The web address of a merge request is not limited to the allowed projects: any project of the host, like what the user pastes.
    const r = await c.track("s1", "http://x/x/other/-/merge_requests/7");
    expect(r).toMatchObject({ number: 7, ref: "x/other!7", project: "x/other" });
    const v = c.view("s1");
    expect(v.mrs!.map((e) => [e.mr.ref, e.mr.project, e.mr.added])).toEqual([["56", undefined, false], ["x/other!7", "x/other", true]]);
  });
  test("an allowed project can be added by the agent, by reference or by address", async () => {
    const { c } = cross({ allowProject: (p) => projectAllowed(["x/*"], p) }); // the real `group/*` matcher
    c.attach("s1", "/x"); await c.enable("s1");
    expect((await c.track("s1", "x/other!7")).ref).toBe("x/other!7");
    expect((await c.track("s1", "http://x/x/other/-/merge_requests/56")).ref).toBe("x/other!56");
    expect(c.view("s1").mrs!.map((e) => e.mr.ref)).toEqual(["56", "x/other!7", "x/other!56"]);
  });
  test("the same number in two projects is two merge requests, and a bare number means this project's", async () => {
    const { w, c, delivered } = cross();
    c.attach("s1", "/x"); await c.enable("s1");
    await c.track("s1", "x/other!56", "user");
    await expect(c.track("s1", "x/other!56", "user")).rejects.toThrow("already watched");
    await expect(c.track("s1", "56", "user")).rejects.toThrow("already watched"); // the branch's own
    const root = (c as any).s.get("s1");
    await (c as any).tick(root.extras[0]);
    expect(delivered[0]!.text).toContain("MR x/other!56"); expect(delivered[0]!.text).toContain('mr: "x/other!56"'); expect(delivered[0]!.text).toContain("project x/other");
    await c.comment("s1", "hi", "x/other!56"); await c.comment("s1", "mine", 56);
    expect(w.posted.map((x: string) => x.replace(/\n[\s\S]*/, ""))).toEqual(expect.arrayContaining([expect.stringMatching(/^x\/other!56:hi/), expect.stringMatching(/^g\/p!56:mine/)]));
    expect((await c.mrStatus("s1", "x/other!56")).mr.project).toBe("x/other");
    c.untrack("s1", "x/other!56");
    expect(c.view("s1").mrs).toBeUndefined();
    expect(() => c.untrack("s1", "56")).toThrow("not one of");
  });
  test("a fork's upstream is another project: its merge requests are named with their project, so a bare number is never ambiguous", async () => {
    const up = { host: "h", path: "up/stream" };
    const w = world(); w.cr.repo = up; w.cr.number = 5; // the branch's own MR lives upstream (fork); the fork itself is g/p
    const p = w.provider as any;
    p.findRepo = async (path: string) => (path === "up/stream" ? up : path === "g/p" ? repo : undefined);
    p.getChangeRequest = async (r: any, n: number) => ({ ...w.cr, repo: r, number: n, title: `${r.path}!${n}`, url: `http://x/${r.path}/${n}` });
    p.listPipelines = async () => w.pipes; p.listJobs = async () => w.jobs;
    const { c } = make(w);
    c.attach("s1", "/x"); await c.enable("s1");
    expect((await c.track("s1", "up/stream!7")).ref).toBe("up/stream!7"); // upstream, not the session's own project
    expect((await c.track("s1", "9")).ref).toBe("9"); // the session's own project keeps the bare number
    await expect(c.track("s1", "5")).rejects.toThrow("already watched"); // the fork's persisted key does not tell the two projects apart yet, so this one is refused rather than mixed up
    expect(c.view("s1").mrs!.map((e) => e.mr.ref)).toEqual(["5", "up/stream!7", "9"]);
    expect((await c.mrStatus("s1", "5")).mr.project).toBe("up/stream"); // bare 5 is the branch's own
    expect((await c.mrStatus("s1", "9")).mr.project).toBe("g/p");
    expect((await c.mrStatus("s1", "up/stream!7")).mr.project).toBe("up/stream");
    c.untrack("s1", "up/stream!7"); expect(c.view("s1").mrs!.map((e) => e.mr.ref)).toEqual(["5", "9"]);
  });
  test("project paths are validated before any comparison or lookup", async () => {
    const { w, c } = cross({ allowProject: (path) => projectAllowed(["x/*"], path) });
    c.attach("s1", "/x"); await c.enable("s1");
    for (const bad of ["x/../g/p!7", "x//other!7", "x/./other!7", "x/ot her!7", "x/other%2f..!7", "/x/other!7"]) await expect(c.track("s1", bad)).rejects.toThrow(/not a valid project path|not a merge request/);
    await expect(c.track("s1", "x/../g/p!7", "user")).rejects.toThrow("not a valid project path"); // not even the user's reach
    await expect(c.track("s1", "y/other!7")).rejects.toThrow("only merge requests of this project"); // outside x/*
    await expect(c.track("s1", "xx/other!7")).rejects.toThrow("only merge requests of this project"); // a prefix of the name is not a group
    expect(w.asked).toEqual([]); expect(c.view("s1").mrs).toBeUndefined(); // not one of them reached the forge
  });
  test("the agent cannot remove what the user added; each can remove its own; a saved path of other casing is found by a bare number", async () => {
    const { c } = cross({ allowProject: (p) => projectAllowed(["x/*"], p) });
    c.attach("s1", "/x"); await c.enable("s1");
    await c.track("s1", "x/other!7", "user"); await c.track("s1", "x/other!56", "agent");
    expect(() => c.untrack("s1", "x/other!7", "agent")).toThrow("added by the user");
    expect(c.view("s1").mrs!.map((e) => e.mr.ref)).toEqual(["56", "x/other!7", "x/other!56"]);
    c.untrack("s1", "x/other!56", "agent"); // its own
    c.untrack("s1", "x/other!7"); // the user's call (UI, /autofix remove) may remove anything
    expect(c.view("s1").mrs).toBeUndefined();
    // a saved entry that is not restored yet: the agent may not remove the user's, and the lookup ignores path casing
    const sess = (c as any).s.get("s1"); sess.unrestored = [{ path: "G/P", number: 12, by: "user" }, { path: "G/P", number: 13, by: "agent" }];
    expect(() => c.untrack("s1", "12", "agent")).toThrow("added by the user");
    c.untrack("s1", "13", "agent"); c.untrack("s1", "12");
    expect(sess.unrestored).toEqual([]);
  });
  test("a project path that differs from the forge's spelling only in case is still the session's own project", async () => {
    const { w, c } = cross();
    const p = w.provider as any;
    p.findRepo = async (path: string) => ({ host: "h", path }); // the forge hands the path back as typed
    p.getChangeRequest = async (r: any, n: number) => ({ ...w.cr, repo: r, number: n, title: `t${n}`, url: `http://x/${n}` });
    c.attach("s1", "/x"); await c.enable("s1");
    const r = await c.track("s1", "G/P!7", "user");
    expect(r.ref).toBe("7"); // bare: it is the session's own project
    expect((c as any).s.get("s1").extras[0].mrKey).toBe("h/g/p!7"); // the same key (lock, duplicate check) as typed in lower case
    await expect(c.track("s1", "g/p!7", "user")).rejects.toThrow("already watched");
  });
  test("the branch's own merge request is not an added one, for the agent as for the user", async () => {
    const { c } = cross();
    c.attach("s1", "/x"); await c.enable("s1");
    expect(() => c.untrack("s1", "56", "agent")).toThrow("not one of the merge requests added");
    expect(() => c.untrack("s1", "56")).toThrow("not one of the merge requests added");
  });
  test("a saved entry with a malformed project path is dropped on restore without reaching the forge", async () => {
    const saved: Record<string, any[]> = { s1: [{ path: "x/../g/p", number: 7, by: "user" }, { path: "x//other", number: 8 }, { path: "x/other", number: 7, by: "user" }] };
    const { w, c, notes } = cross();
    (c as any).d.persist = { ...(c as any).d.persist, getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, e: any[]) => { saved[s] = e; } };
    c.attach("s1", "/x"); await c.restore("s1");
    expect(w.asked).toEqual(["x/other"]); // only the well-formed entry was looked up
    expect(c.view("s1").mrs!.map((e) => e.mr.ref)).toEqual(["56", "x/other!7"]);
    expect(saved.s1).toEqual([{ path: "x/other", number: 7, by: "user", on: false }]);
    expect(notes.some((n) => n.startsWith("warning:Dropped the saved merge request"))).toBe(true);
  });
  test("messages name the project of a merge request that is being added twice", async () => {
    const { c } = cross();
    c.attach("s1", "/x"); await c.enable("s1");
    const r = await Promise.allSettled([c.track("s1", "x/other!7", "user"), c.track("s1", "x/other!7", "user")]);
    expect(r.filter((x) => x.status === "rejected").map((x: any) => x.reason.message).join()).toMatch(/MR x\/other!7 is already (being added|watched)/);
  });
  test("a cross-project MR is saved with its project and comes back after a restart without the agent's limits", async () => {
    const saved: Record<string, any[]> = {};
    const persist = (store: any) => ({ getExtras: (s: string) => saved[s] ?? [], setExtras: (s: string, e: any[]) => { saved[s] = e; } });
    const a = cross(); (a.c as any).d.persist = { ...(a.c as any).d.persist, ...persist(a.store) };
    a.c.attach("s1", "/x"); await a.c.track("s1", "x/other!7", "user");
    expect(saved.s1).toEqual([{ path: "x/other", number: 7, by: "user", on: false }]);
    const b = cross(); (b.c as any).d.persist = { ...(b.c as any).d.persist, ...persist(b.store) };
    b.c.attach("s1", "/x"); await b.c.restore("s1");
    expect(b.c.view("s1").mrs!.map((e) => e.mr.ref)).toEqual(["56", "x/other!7"]);
    b.c.untrack("s1", "x/other!7"); expect(saved.s1).toEqual([]);
  });
});

describe("autofix on by default", () => {
  test("a branch the user has not chosen for starts on; an explicit off stays off", async () => {
    const w = world(); let on = true;
    const { c, store } = make(w, { defaultEnabled: () => on });
    c.attach("s1", "/x"); await c.restore("s1");
    expect(c.report("s1").enabled).toBe(true);
    expect(store.toggles["s1|fix"]).toBe(true); // remembered like a choice
    c.disable("s1"); c.detach("s1"); c.attach("s1", "/x"); await c.restore("s1");
    expect(c.report("s1").enabled).toBe(false); // the user turned it off: the default does not override that
    c.attach("s2", "/x"); on = false; await c.restore("s2");
    expect(c.report("s2").enabled).toBe(false); // default off: nothing starts by itself
  });
  test("without a default nothing changes, and a non-git directory is not enabled", async () => {
    const w = world(); const a = make(w);
    a.c.attach("s1", "/x"); await a.c.restore("s1"); expect(a.c.report("s1").enabled).toBe(false);
    const b = make(w, { defaultEnabled: () => true, resolve: async () => ({ ok: false, status: "no-git", detail: "x" }) });
    b.c.attach("s1", "/x"); await b.c.restore("s1"); expect(b.c.report("s1").enabled).toBe(false);
  });
});
