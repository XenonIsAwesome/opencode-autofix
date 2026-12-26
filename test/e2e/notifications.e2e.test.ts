// Several project directories open at once on a REAL opencode server: each event arrives once, a muted bot comment does not wake the agent,
// a person's comment does (SPEC-notifications 6). Run: scripts/release-build.sh && OPENCODE_BIN=<path> bun test test/e2e/notifications
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { scenarioWorld, unpackRelease, type ScenarioWorld } from "../harness/e2e-notifications";
import { startRig, waitFor, type Rig } from "../harness/opencode";

const BIN = process.env.OPENCODE_BIN;
const PORT = Number(process.env.RIG_PORT ?? 4690);

(BIN ? describe : describe.skip)(`notifications with three projects open, server, on ${BIN}`, () => {
  let s: ScenarioWorld; let rig: Rig; const sessions: string[] = [];
  const cmd = async (sid: string, text: string) => {
    const r = await rig.api("POST", `/api/session/${sid}/command`, { name: "autofix", text });
    if (r?._tag === "InvalidRequestError") return rig.api("POST", `/api/session/${sid}/command`, { command: "autofix", text });
    return r;
  };
  const inbox = async (sid: string) => JSON.stringify(await rig.api("GET", `/api/session/${sid}/inbox`));
  const poll = async () => { for (const sid of sessions) await cmd(sid, "poll"); await s.settle(); };

  beforeAll(async () => {
    s = scenarioWorld();
    const pkg = unpackRelease();
    rig = await startRig({ bin: BIN!, install: (repo) => s.install(join(repo, "..", "home"), pkg), gitlabUrl: s.gl.url, mockUrl: s.llm.url, port: PORT });
    for (const dir of [rig.repo, s.project(join(rig.dir, "two")), s.project(join(rig.dir, "three"))]) {
      const sid = (await rig.api("POST", "/api/session", { location: { directory: dir } })).data.id;
      sessions.push(sid);
    }
    await waitFor("command", async () => ((await rig.api("GET", "/api/command")).data ?? []).some((c: any) => c.name === "autofix"), 40_000);
    for (const sid of sessions) { await cmd(sid, "status"); await waitFor("status answers", async () => (await inbox(sid)).includes("autofix: o"), 20_000); }
    for (const sid of sessions) await cmd(sid, "on");
    await s.settle();
  }, 120_000);
  afterAll(async () => { await rig?.stop(); s?.stop(); });

  test("a failed pipeline arrives once", async () => {
    s.failPipeline();
    await poll();
    await waitFor("delivery", () => s.delivered("Pipeline #5 failed") > 0, 40_000);
    await s.settle();
    expect(s.delivered("Pipeline #5 failed")).toBe(1);
  }, 120_000);

  test("a person's comment arrives once", async () => {
    s.comment("T1", "please rename the helper", "person");
    await poll();
    await waitFor("delivery", () => s.delivered("please rename the helper") > 0, 40_000);
    await s.settle();
    expect(s.delivered("please rename the helper")).toBe(1);
  }, 120_000);

  test("negative: with bots muted, a bot comment does not wake the agent", async () => {
    await cmd(sessions[2]!, "mute bots");
    await s.settle();
    const before = s.llm.seen.length;
    s.comment("T2", "coverage report from the bot", "ci-helper");
    await poll();
    expect(s.llm.seen.length).toBe(before);
  }, 120_000);

  test("a person's comment still does, once, and nothing earlier is sent again", async () => {
    s.comment("T3", "one more thing from me", "person");
    await poll();
    await waitFor("delivery", () => s.delivered("one more thing from me") > 0, 40_000);
    await s.settle();
    expect(s.delivered("one more thing from me")).toBe(1);
    expect(s.delivered("please rename the helper")).toBe(1);
    expect(s.delivered("Pipeline #5 failed")).toBe(1);
    expect(s.delivered("coverage report from the bot")).toBe(0);
  }, 120_000);
});
