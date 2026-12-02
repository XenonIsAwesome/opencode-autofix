import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = (env: Record<string, string>) => spawnSync("bash", ["scripts/version.sh"], { env: { ...process.env, RELEASE_VERSION: "", ...env }, encoding: "utf8" });

describe("version comes from the git tag (scripts/version.sh)", () => {
  test("RELEASE_VERSION wins and a leading v is stripped", () => {
    expect(run({ RELEASE_VERSION: "v1.2.3" }).stdout.trim()).toBe("1.2.3");
    expect(run({ RELEASE_VERSION: "2.0.0-rc.1" }).stdout.trim()).toBe("2.0.0-rc.1");
  });
  test("a non-semver tag is refused", () => {
    const r = run({ RELEASE_VERSION: "v1.2" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("not semver");
  });
  test("untagged builds are clearly marked as development builds", () => {
    const v = execFileSync("bash", ["-c", "git describe --tags --exact-match --match 'v[0-9]*' >/dev/null 2>&1 && echo tagged || bash scripts/version.sh"], { encoding: "utf8", env: { ...process.env, RELEASE_VERSION: "" } }).trim();
    if (v !== "tagged") expect(v).toMatch(/^0\.0\.0-dev\.\d+\.g[0-9a-f]+$/);
  });
  test("the committed package.json and src/version.ts hold only a placeholder", () => {
    expect(JSON.parse(readFileSync("package.json", "utf8")).version).toBe("0.0.0-dev");
    expect(readFileSync("src/version.ts", "utf8")).toContain('VERSION = "0.0.0-dev"');
  });
});
