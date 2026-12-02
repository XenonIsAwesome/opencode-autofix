import { describe, expect, test } from "bun:test";
import { deriveCi } from "../../src/core/view";
import type { Job, Pipeline } from "../../src/core/provider";

const P = (status: Pipeline["status"]): Pipeline => ({ id: 1, sha: "a", status, url: "" });
const J = (o: Partial<Job>): Job => ({ id: 1, name: "t", stage: "test", url: "", allowFailure: false, status: "running", ...o });
const NOW = Date.parse("2026-01-01T01:00:00Z");

describe("deriveCi", () => {
  test("no pipeline is unknown", () => expect(deriveCi(undefined, undefined, NOW).state).toBe("unknown"));
  test("canceled is unknown", () => expect(deriveCi(P("canceled"), [], NOW).state).toBe("unknown"));
  test("success is passed, failed is failed", () => { expect(deriveCi(P("success"), [], NOW).state).toBe("passed"); expect(deriveCi(P("failed"), [], NOW).state).toBe("failed"); });
  test("running is running", () => expect(deriveCi(P("running"), [J({})], NOW).state).toBe("running"));
  test("pending is running while young", () => expect(deriveCi(P("pending"), [J({ status: "pending", createdAt: "2026-01-01T00:55:00Z" })], NOW).state).toBe("running"));
  test("pending job older than 10 min is stuck", () => expect(deriveCi(P("pending"), [J({ status: "pending", createdAt: "2026-01-01T00:40:00Z" })], NOW).state).toBe("stuck"));
  test("job flagged stuck is stuck", () => expect(deriveCi(P("running"), [J({ status: "pending", stuck: true })], NOW).state).toBe("stuck"));
  test("running with a failed required job is running-failing", () => expect(deriveCi(P("running"), [J({ status: "failed" }), J({ status: "running" })], NOW).state).toBe("running-failing"));
  test("a failed allow_failure job does not turn it red", () => expect(deriveCi(P("running"), [J({ status: "failed", allowFailure: true })], NOW).state).toBe("running"));
  test("failure outranks stuck", () => expect(deriveCi(P("running"), [J({ status: "failed" }), J({ status: "pending", stuck: true })], NOW).state).toBe("running-failing"));
});
