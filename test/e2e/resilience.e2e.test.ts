// Outage and rate-limit behavior with a real opencode: GitLab down -> "offline" then recovery; 429 -> Retry-After honored.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startMock } from "../harness/mock-llm";
import { newWorld, startFakeGitLab, type FakeWorld } from "../harness/fake-gitlab";
import { startRig, waitFor, type Rig } from "../harness/opencode";

const BIN = process.env.OPENCODE_BIN;
const PORT = Number(process.env.RIG_PORT ?? 4680);

(BIN ? describe : describe.skip)(`resilience on ${BIN}`, () => {
  let w: FakeWorld; let gl: ReturnType<typeof startFakeGitLab>; let llm: ReturnType<typeof startMock>; let rig: Rig; let sid: string;
  const cmd = async (text: string) => {
    const r = await rig.api("POST", `/api/session/${sid}/command`, { name: "autofix", text });
    if (r?._tag === "InvalidRequestError") return rig.api("POST", `/api/session/${sid}/command`, { command: "autofix", text });
    return r;
  };
  const inboxText = async () => JSON.stringify(await rig.api("GET", `/api/session/${sid}/inbox`));
  beforeAll(async () => {
    w = newWorld(); gl = startFakeGitLab(w); llm = startMock([{ when: () => true, reply: { text: "ok" } }]);
    rig = await startRig({ bin: BIN!, bundle: "dist/opencode-autofix.js", gitlabUrl: gl.url, mockUrl: llm.url, port: PORT });
    sid = (await rig.api("POST", "/api/session", {})).data.id;
    await waitFor("command", async () => ((await rig.api("GET", "/api/command")).data ?? []).some((c: any) => c.name === "autofix"));
  }, 60_000);
  afterAll(async () => { await rig?.stop(); gl?.stop(); llm?.stop(); });

  test("GitLab answering 429 with Retry-After: requests back off for at least that long, then recover", async () => {
    w.fault = { status: 429, retryAfter: 12 }; w.faultHits = [];
    await cmd("on");
    await waitFor("first hit", () => (w.faultHits?.length ?? 0) >= 1);
    const t0 = w.faultHits![0];
    await new Promise((r) => setTimeout(r, 9000));
    // within the Retry-After window no further request burst may arrive (a burst = one poll cycle; allow the in-flight cycle)
    const early = w.faultHits!.filter((t) => t - t0 > 2000 && t - t0 < 11_000).length;
    expect(early).toBe(0);
    await waitFor("retry after the window", () => w.faultHits!.some((t) => t - t0 >= 11_500), 40_000).catch((e) => { throw new Error(`${e.message}; hits at +ms: ${w.faultHits!.map((t) => t - t0).join(",")}; log: ${rig.stateLog().slice(-1500)}`); });
    await cmd("status"); await waitFor("offline status", async () => /offline|rate/i.test(await inboxText()), 20_000);
  }, 120_000);

  test("GitLab recovers: status leaves offline and the failed pipeline is delivered", async () => {
    w.pipelines = [{ id: 5, sha: "sha1", status: "failed", web_url: "http://p/5" }]; w.jobs[5] = [{ id: 50, name: "unit", stage: "test", web_url: "http://j/50", allow_failure: false, status: "failed" }]; w.traces[50] = "FAIL x";
    w.fault = undefined;
    await cmd("poll");
    await waitFor("delivery after recovery", () => llm.seen.some((s) => s.lastUser.includes("Pipeline #5 failed")), 60_000);
  }, 120_000);
});
