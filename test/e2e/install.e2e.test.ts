// Installs each release artifact into a clean opencode with NO outside network (loopback only) and checks
// that the plugin loads and `/autofix status` answers. Run: scripts/netns.sh env OPENCODE_BIN=<bin> bun test test/e2e/install
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMock } from "../harness/mock-llm";
import { newWorld, startFakeGitLab } from "../harness/fake-gitlab";
import { startRig, waitFor, type Rig } from "../harness/opencode";

const BIN = process.env.OPENCODE_BIN;
const PORT = Number(process.env.RIG_PORT ?? 4660);
const REL = "release";
const find = (suffix: string) => { const f = existsSync(REL) ? readdirSync(REL).find((n) => n.endsWith(suffix) && !n.startsWith("opencode-autofix-desktop-")) : undefined; if (!f) throw new Error(`run scripts/release-build.sh first (no *${suffix} in ${REL}/)`); return join(REL, f); };

const variants: Record<string, (repo: string) => void> = {
  "single-file bundle": (repo) => { mkdirSync(join(repo, ".opencode", "plugins"), { recursive: true }); cpSync(find(".bundle.js"), join(repo, ".opencode", "plugins", "opencode-autofix.js")); },
  "offline zip": (repo) => { const d = mkdtempSync(join(tmpdir(), "zip-")); execFileSync("unzip", ["-q", find("-offline.zip"), "-d", d]); const inner = join(d, readdirSync(d)[0]); mkdirSync(join(repo, ".opencode", "plugins"), { recursive: true }); cpSync(join(inner, "opencode-autofix.js"), join(repo, ".opencode", "plugins", "opencode-autofix.js")); },
  "npm tarball (unpacked dist file)": (repo) => { const d = mkdtempSync(join(tmpdir(), "tgz-")); execFileSync("tar", ["xzf", find(".tgz"), "-C", d]); mkdirSync(join(repo, ".opencode", "plugins"), { recursive: true }); cpSync(join(d, "package", "dist", "opencode-autofix.js"), join(repo, ".opencode", "plugins", "opencode-autofix.js")); },
};

(BIN ? describe : describe.skip)(`install from release artifacts on ${BIN}`, () => {
  let n = 0; const rigs: Array<() => Promise<void>> = [];
  afterAll(async () => { for (const s of rigs) await s(); });
  for (const [name, install] of Object.entries(variants)) {
    test(`${name}: loads and /autofix status answers, with no outside network`, async () => {
      const w = newWorld(); const gl = startFakeGitLab(w); const llm = startMock([]);
      const rig: Rig = await startRig({ bin: BIN!, install, gitlabUrl: gl.url, mockUrl: llm.url, port: PORT + n++ });
      rigs.push(async () => { await rig.stop(); gl.stop(); llm.stop(); });
      await waitFor("command", async () => ((await rig.api("GET", "/api/command")).data ?? []).some((c: any) => c.name === "autofix"), 40_000);
      const sid = (await rig.api("POST", "/api/session", {})).data.id;
      let r = await rig.api("POST", `/api/session/${sid}/command`, { name: "autofix", text: "status" });
      if (r?._tag === "InvalidRequestError") r = await rig.api("POST", `/api/session/${sid}/command`, { command: "autofix", text: "status" });
      await waitFor("status notice", async () => JSON.stringify(await rig.api("GET", `/api/session/${sid}/inbox`)).includes("autofix: off"), 20_000);
      // outside network really is blocked in this namespace
      const out = await fetch("https://registry.npmjs.org/", { signal: AbortSignal.timeout(2000) }).then(() => "reachable", () => "blocked");
      expect(out).toBe("blocked");
    }, 90_000);
  }
});
