// The notification scenarios through the REAL terminal UI: two TUIs in two project directories, driven in tmux (SPEC-notifications 6).
// Run: scripts/release-build.sh && OPENCODE_BIN=<path> bun test test/e2e/notifications-tui
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scenarioWorld, unpackRelease, type ScenarioWorld } from "../harness/e2e-notifications";
import { waitFor } from "../harness/opencode";

const BIN = process.env.OPENCODE_BIN;
const tmux = !!BIN && spawnSync("tmux", ["-V"]).status === 0;
if (BIN && !tmux) console.warn("NOT RUN: the terminal-UI scenarios need tmux");

(tmux ? describe : describe.skip)(`notifications with two projects open, terminal UI, on ${BIN}`, () => {
  let s: ScenarioWorld; let env: Record<string, string>;
  const tuis = [`af-a-${process.pid}`, `af-b-${process.pid}`];
  const screen = (t: string) => execFileSync("tmux", ["capture-pane", "-t", t, "-p"], { encoding: "utf8" });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const type = async (t: string, text: string) => {
    execFileSync("tmux", ["send-keys", "-t", t, "-l", text]); await pause(800);
    execFileSync("tmux", ["send-keys", "-t", t, "Enter"]); await pause(2500);
  };
  const poll = async () => { for (const t of tuis) await type(t, "/autofix poll"); await s.settle(); };

  beforeAll(async () => {
    s = scenarioWorld();
    const root = mkdtempSync(join(tmpdir(), "tui-"));
    const home = join(root, "home");
    s.install(home, unpackRelease());
    env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), XDG_STATE_HOME: join(home, ".local/state"), XDG_CACHE_HOME: join(home, ".cache"), OPENCODE_AUTOFIX_GITLAB_TOKEN: "glpat-testtoken123456", TERM: "xterm-256color" };
    // Its own port for the background server the terminal UI starts, so another opencode on this machine is never in the way.
    execFileSync(BIN!, ["service", "set", "port", String(Number(process.env.RIG_PORT ?? 4690) + 5)], { env: { ...process.env, ...env }, timeout: 30_000 });
    for (const [i, t] of tuis.entries()) {
      const dir = s.project(join(root, i ? "two" : "one"));
      execFileSync("tmux", ["new-session", "-d", "-s", t, "-x", "150", "-y", "45", "-c", dir, "env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), BIN!, ";", "set-option", "-t", t, "remain-on-exit", "on"]);
      await waitFor("the prompt", () => screen(t).includes("Ask anything"), 60_000).catch((e) => { throw new Error(`${e.message}\n${screen(t)}`); });
      await pause(3000); // plugins load after the first frame
      await type(t, "/autofix on");
      await waitFor("the plugin's sidebar section", () => screen(t).includes("add merge request"), 40_000).catch((e) => { throw new Error(`${e.message}\n${screen(t)}`); });
    }
    await s.settle();
  }, 180_000);
  afterAll(() => {
    for (const t of tuis) spawnSync("tmux", ["kill-session", "-t", t]);
    if (env) spawnSync(BIN!, ["service", "stop"], { env: { ...process.env, ...env }, timeout: 30_000 });
    s?.stop();
  });

  test("a failed pipeline and a person's comment arrive once each", async () => {
    s.failPipeline();
    await poll();
    s.comment("T1", "please rename the helper", "person");
    await poll();
    await waitFor("delivery", () => s.delivered("please rename the helper") > 0, 40_000);
    await s.settle();
    expect(s.delivered("Pipeline #5 failed")).toBe(1);
    expect(s.delivered("please rename the helper")).toBe(1);
  }, 180_000);

  test("negative: with bots muted, a bot comment does not wake the agent; a person's still does, once", async () => {
    await type(tuis[0]!, "/autofix mute bots");
    await s.settle();
    const before = s.llm.seen.length;
    s.comment("T2", "coverage report from the bot", "ci-helper");
    await poll();
    expect(s.llm.seen.length).toBe(before);
    s.comment("T3", "one more thing from me", "person");
    await poll();
    await waitFor("delivery", () => s.delivered("one more thing from me") > 0, 40_000);
    await s.settle();
    expect(s.delivered("one more thing from me")).toBe(1);
    expect(s.delivered("coverage report from the bot")).toBe(0);
  }, 180_000);
});
