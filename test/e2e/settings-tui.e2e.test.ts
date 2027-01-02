// "Auto-Fix settings" in the REAL terminal UI, driven in tmux: opened by slash command, command palette and merge request menu;
// what is changed in the dialog is checked through the server. Run: scripts/release-build.sh && OPENCODE_BIN=<path> bun test test/e2e/settings-tui
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scenarioWorld, unpackRelease, type ScenarioWorld } from "../harness/e2e-notifications";
import { waitFor } from "../harness/opencode";

const BIN = process.env.OPENCODE_BIN;
const tmux = !!BIN && spawnSync("tmux", ["-V"]).status === 0;
if (BIN && !tmux) console.warn("NOT RUN: the terminal-UI settings scenarios need tmux");

(tmux ? describe : describe.skip)(`Auto-Fix settings in the terminal UI, on ${BIN}`, () => {
  const T = `af-set-${process.pid}`;
  const port = Number(process.env.RIG_PORT ?? 4690) + 7;
  let s: ScenarioWorld; let env: Record<string, string>; let home: string; let dir: string;

  const screen = () => execFileSync("tmux", ["capture-pane", "-t", T, "-p"], { encoding: "utf8" });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const key = async (...keys: string[]) => { for (const k of keys) { execFileSync("tmux", ["send-keys", "-t", T, k]); await pause(500); } };
  const write = async (text: string) => { execFileSync("tmux", ["send-keys", "-t", T, "-l", text]); await pause(800); };
  const command = async (text: string) => { await write(text); await key("Enter"); };
  const see = async (what: string, f: (screen: string) => boolean = (x) => x.includes(what)) => {
    await waitFor(what, () => f(screen()), 30_000).catch((e) => { throw new Error(`${e.message}\n${screen()}`); });
  };
  /** The line of the screen with the dialog's cursor on it. */
  const cursor = () => screen().split("\n").find((l) => l.includes("▌")) ?? "";
  /** Moves the cursor down to the row that reads like this. */
  const goto = async (row: string) => {
    for (let i = 0; i < 20 && !cursor().includes(row); i++) await key("Down");
    if (!cursor().includes(row)) throw new Error(`no row "${row}"\n${screen()}`);
  };
  /** A left click where this text is on the screen. */
  const click = async (text: string) => {
    const lines = screen().split("\n");
    const y = lines.findIndex((l) => l.includes(text));
    if (y < 0) throw new Error(`nothing to click: "${text}"\n${screen()}`);
    const at = `${[...lines[y]!.slice(0, lines[y]!.indexOf(text))].length + 2};${y + 1}`;
    await write(`\x1b[<0;${at}M`); await write(`\x1b[<0;${at}m`);
  };
  /** What the server says, asked the way the UI asks it. */
  const rpc = async (method: string, input: Record<string, unknown> = {}): Promise<any> => {
    const password = JSON.parse(readFileSync(join(home, ".config", "opencode", "service.json"), "utf8")).password;
    const r = await fetch(`http://127.0.0.1:${port}/api/rpc/opencode-autofix/${method}?location%5Bdirectory%5D=${encodeURIComponent(dir)}`, {
      method: "POST", body: JSON.stringify({ input }),
      headers: { "content-type": "application/json", authorization: "Basic " + Buffer.from(`opencode:${password}`).toString("base64") },
    });
    const j = (await r.json()) as any;
    if (!j.output) throw new Error(JSON.stringify(j));
    return j.output;
  };
  const rules = async (): Promise<string[]> => (await rpc("filters")).rules.map((r: any) => `${r.type}:${r.value}:${r.by}`);
  const server = async (what: string, f: () => Promise<boolean>) => { await waitFor(what, f, 20_000); };

  beforeAll(async () => {
    s = scenarioWorld();
    const root = mkdtempSync(join(tmpdir(), "set-"));
    home = join(root, "home");
    // The offline install, which every opencode v2 version loads: the server plugin as one file, the terminal plugin as a plain folder.
    const pkg = unpackRelease();
    const config = join(home, ".config", "opencode");
    mkdirSync(join(config, "plugins"), { recursive: true });
    mkdirSync(join(root, "tui"), { recursive: true });
    cpSync(join(pkg, "dist", "opencode-autofix.js"), join(config, "plugins", "opencode-autofix.js"));
    cpSync(join(pkg, "dist", "opencode-autofix-tui.js"), join(root, "tui", "tui.js"));
    writeFileSync(join(config, "cli.json"), JSON.stringify({ plugins: [join(root, "tui")] }));
    dir = s.project(join(root, "one"));
    env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), XDG_STATE_HOME: join(home, ".local/state"), XDG_CACHE_HOME: join(home, ".cache"), OPENCODE_AUTOFIX_GITLAB_TOKEN: "glpat-testtoken123456", TERM: "xterm-256color" };
    execFileSync(BIN!, ["service", "set", "port", String(port)], { env: { ...process.env, ...env }, timeout: 30_000 });
    execFileSync("tmux", ["new-session", "-d", "-s", T, "-x", "150", "-y", "45", "-c", dir, "env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), BIN!, ";", "set-option", "-t", T, "remain-on-exit", "on"]);
    await see("Ask anything");
    await pause(3000); // plugins load after the first frame
    await command("/autofix on");
    await see("add merge request");
  }, 120_000);
  afterAll(() => {
    spawnSync("tmux", ["kill-session", "-t", T]);
    if (env) spawnSync(BIN!, ["service", "stop"], { env: { ...process.env, ...env }, timeout: 30_000 });
    s?.stop();
  });

  test("/autofix-settings opens it; a row toggles an event, and the server knows", async () => {
    await command("/autofix-settings");
    await see("5 of 5 on");
    expect(screen()).toContain("Auto-Fix settings");
    expect(screen()).toContain("[ ] Turn on for new branches");
    await goto("A pipeline fails");
    await key("Space");
    await see("4 of 5 on");
    await server("the mute rule", async () => (await rules()).join() === "event:ci-failed:user");
    await key("Enter");
    await see("5 of 5 on");
    await server("no rule left", async () => (await rules()).length === 0);
    await goto("It is reopened");
    await key("Enter");
    await server("resend on reopen", async () => (await rpc("filters")).resend.onReopen === true);
  }, 120_000);

  test("the Muted tab adds a person and a text, and removes them at once or after asking", async () => {
    await key("Tab");
    await see("Nothing is muted");
    await write("a");
    await see("Mute a user");
    await write("@renovate-bot");
    await key("Enter");
    await see("Muted 1");
    expect(await rules()).toEqual(["user:renovate-bot:user"]);
    await goto("+ Mute a text...");
    await key("Enter");
    await see("Mute a text");
    await write("coverage report");
    await key("Enter");
    await see("Muted 2");
    expect(cursor()).toContain("+ Mute a text..."); // back on the row it was opened from, not on the new rule
    // a rule removed elsewhere, above the selected one, does not move the selection
    await goto("coverage report");
    const other = (await rpc("filters")).rules.find((r: any) => r.value === "renovate-bot");
    await rpc("changeFilters", { remove: other.id });
    await see("Muted 1");
    expect(cursor()).toContain("coverage report");
    await rpc("changeFilters", { add: { type: "user", value: "renovate-bot" } });
    await see("Muted 2");
    expect(cursor()).toContain("coverage report");
    // ctrl+d removes at once; enter asks first
    await key("Up", "Up", "Up");
    await goto("@renovate-bot");
    await key("C-d");
    await see("Muted 1");
    await goto("coverage report");
    await key("Enter");
    await see("Unmute coverage report?");
    await key("Enter");
    await see("Nothing is muted");
    expect(await rules()).toEqual([]);
  }, 120_000);

  test("a refused rule shows the server's message, also the second time", async () => {
    for (const time of [1, 2]) {
      await write("t");
      await see("Mute a text");
      await write("/(/");
      await key("Enter");
      await see(`refusal ${time}`, (x) => x.includes("invalid regular expression"));
      await see("the message to go", (x) => !x.includes("invalid regular expression")); // so that the second one is a new message
    }
    expect(await rules()).toEqual([]);
  }, 120_000);

  test("the command palette opens it too; the top switch sets the default", async () => {
    await key("Escape");
    await see("the dialog to close", (x) => !x.includes("Turn on for new branches"));
    await key("C-p");
    await write("Auto-Fix settings");
    await key("Enter");
    await see("5 of 5 on");
    await goto("Turn on for new branches"); // the cursor starts here
    await key("Enter");
    await see("[x] Turn on for new branches");
    await server("the default", async () => (await rpc("settings")).defaultEnabled === true);
    await key("Enter");
    await see("[ ] Turn on for new branches");
    await key("Escape");
  }, 120_000);

  test("the merge request menu opens it with Settings..., and it fits a small terminal", async () => {
    await see("···");
    await click("···");
    await see("Settings...");
    expect(screen()).not.toContain("Filters...");
    expect(screen()).not.toContain("Auto-Fix on by default");
    await write("Settings");
    await key("Enter");
    await see("5 of 5 on");
    for (const [x, y] of [[80, 24], [70, 24]]) {
      execFileSync("tmux", ["resize-window", "-t", T, "-x", String(x), "-y", String(y)]);
      await pause(1500);
      await see("title, tabs and footer", (t) => ["Auto-Fix settings", "Notifications", "Muted", "esc close"].every((w) => t.includes(w)));
      // the list scrolls: the last row is reachable and stays visible
      await goto("A comment is edited");
      expect(screen()).toContain("esc close");
      await goto("Turn on for new branches");
    }
    // A pointer resting over the list: rows scroll under it, and the keys still go everywhere.
    for (let i = 10; i < 22; i++) await rpc("changeFilters", { add: { type: "user", value: `person${i}` } });
    await key("Tab");
    await see("12 rules");
    const y = screen().split("\n").findIndex((l) => l.includes("@person11")) + 1;
    await write(`\x1b[<35;20;${y}M`);
    await see("hover to select", () => cursor().includes("@person11"));
    await goto("+ Mute a text...");
    // a long config error is shown in full, on as many lines as it needs
    mkdirSync(join(dir, ".opencode"), { recursive: true });
    writeFileSync(join(dir, ".opencode", "opencode-autofix.json"), JSON.stringify({ filters: { events: ["no-such-event"] } }));
    await goto("Turn on for new branches"); // down from the last row wraps to the top, where the errors are
    await see("the whole error", (t) => ["unknown event type", "no-such-event", "approvals)"].every((w) => t.includes(w)));
    await key("Escape");
  }, 120_000);
});
