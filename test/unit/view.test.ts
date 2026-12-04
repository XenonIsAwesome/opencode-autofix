import { describe, expect, test } from "bun:test";
import { ciDetail, isCurrentPipeline, mrPipeline, deriveCi } from "../../src/core/view";
import type { Job, Pipeline } from "../../src/core/provider";

const P = (status: Pipeline["status"]): Pipeline => ({ id: 1, sha: "a", status, url: "" });
const J = (o: Partial<Job>): Job => ({ id: 1, name: "t", stage: "test", url: "", allowFailure: false, status: "running", ...o });
const NOW = Date.parse("2026-01-01T01:00:00Z");

describe("deriveCi", () => {
  test("no pipeline is unknown", () => expect(deriveCi(undefined, undefined, NOW).state).toBe("unknown"));
  test("canceled is unknown", () => expect(deriveCi(P("canceled"), [], NOW).state).toBe("unknown"));
  test("success is passed, failed is failed", () => { expect(deriveCi(P("success"), [], NOW).state).toBe("passed"); expect(deriveCi(P("failed"), [], NOW).state).toBe("failed"); });
  test("a finished pipeline's state does not depend on its jobs (the view now passes jobs for those too)", () => {
    const jobs = [J({ status: "failed" }), J({ status: "pending", stuck: true })];
    expect(deriveCi(P("success"), jobs, NOW)).toEqual(deriveCi(P("success"), [], NOW));
    expect(deriveCi(P("failed"), jobs, NOW)).toEqual(deriveCi(P("failed"), undefined, NOW));
    expect(deriveCi(P("success"), jobs, NOW).state).toBe("passed"); expect(deriveCi(P("failed"), [J({ status: "success" })], NOW).state).toBe("failed");
  });
  test("running is running", () => expect(deriveCi(P("running"), [J({})], NOW).state).toBe("running"));
  test("pending is running while young", () => expect(deriveCi(P("pending"), [J({ status: "pending", createdAt: "2026-01-01T00:55:00Z" })], NOW).state).toBe("running"));
  test("pending job older than 10 min is stuck", () => expect(deriveCi(P("pending"), [J({ status: "pending", createdAt: "2026-01-01T00:40:00Z" })], NOW).state).toBe("stuck"));
  test("job flagged stuck is stuck", () => expect(deriveCi(P("running"), [J({ status: "pending", stuck: true })], NOW).state).toBe("stuck"));
  test("running with a failed required job is running-failing", () => expect(deriveCi(P("running"), [J({ status: "failed" }), J({ status: "running" })], NOW).state).toBe("running-failing"));
  test("a failed allow_failure job does not turn it red", () => expect(deriveCi(P("running"), [J({ status: "failed", allowFailure: true })], NOW).state).toBe("running"));
  test("failure outranks stuck", () => expect(deriveCi(P("running"), [J({ status: "failed" }), J({ status: "pending", stuck: true })], NOW).state).toBe("running-failing"));
});

describe("mrPipeline / isCurrentPipeline", () => {
  const mk = (id: number, sha: string, ref?: string): Pipeline => ({ id, sha, ref, status: "success", url: "" });
  test("current = head commit or merge ref; the forge's own pick wins, else the newest current one", () => {
    const old = mk(3, "oldsha", "feat"), onHead = mk(5, "H", "feat"), merged = mk(8, "mergecommit", "refs/merge-requests/7/merge");
    expect(isCurrentPipeline(old, "H")).toBe(false);
    expect(isCurrentPipeline(onHead, "H")).toBe(true);
    expect(isCurrentPipeline(merged, "H")).toBe(true);
    expect(mrPipeline([old, onHead, merged], undefined, "H")).toBe(merged); // newest current
    expect(mrPipeline([old, onHead, merged], 5, "H")).toBe(onHead); // forge names it
    expect(mrPipeline([old, onHead, merged], 3, "H")).toBe(merged); // a named pipeline of an older commit is stale
    expect(mrPipeline([old], undefined, "H")).toBeUndefined(); // only older commits: nothing current yet
    expect(mrPipeline([], undefined, "H")).toBeUndefined();
  });
});

describe("ciDetail", () => {
  test("no pipeline: nothing to show", () => expect(ciDetail(undefined, [])).toBeUndefined());
  test("lists the failed required jobs and counts the buckets; a failed allow_failure job counts apart", () => {
    const jobs = [J({ id: 1, name: "e2e (2.0.0)", url: "u1", status: "failed" }), J({ id: 2, name: "lint", status: "failed", allowFailure: true }), J({ id: 3, status: "success" }), J({ id: 4, status: "success" }), J({ id: 5, status: "running" }), J({ id: 6, status: "created" }), J({ id: 7, status: "skipped" }), J({ id: 8, status: "manual" })];
    const d = ciDetail({ ...P("running"), url: "http://p/1" }, jobs)!;
    expect(d.pipelineUrl).toBe("http://p/1");
    expect(d.failed).toEqual([{ name: "e2e (2.0.0)", url: "u1" }]);
    expect(d.counts).toEqual({ inProgress: 2, passed: 2, skipped: 2, failed: 1, allowedToFail: 1 });
  });
});
