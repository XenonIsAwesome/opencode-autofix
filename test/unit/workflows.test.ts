import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

const dir = ".github/workflows";
const files = readdirSync(dir).filter((f) => f.endsWith(".yml"));
const load = (f: string): any => (Bun as any).YAML.parse(readFileSync(`${dir}/${f}`, "utf8"));

describe("workflows", () => {
  test("every third-party action is pinned to a full commit SHA", () => {
    for (const f of files) for (const m of readFileSync(`${dir}/${f}`, "utf8").matchAll(/uses:\s*(\S+)/g)) expect(m[1]).toMatch(/@[0-9a-f]{40}$/);
  });
  test("the expected workflows exist", () => {
    expect(files.sort()).toEqual(["canary.yml", "ci.yml", "e2e.yml", "gitlab-matrix.yml", "release.yml"]);
  });
  test("release: read-only by default, write only on publish, semver-shaped tag trigger, manual run is a dry run", () => {
    const r = load("release.yml");
    expect(r.permissions).toEqual({ contents: "read" });
    expect(r.jobs.publish.permissions).toEqual({ contents: "write" });
    expect(r.jobs.build.permissions).toBeUndefined();
    expect(r.jobs.verify.permissions).toBeUndefined();
    expect(r.on.push.tags).toEqual(["v[0-9]*.[0-9]*.[0-9]*"]);
    expect("workflow_dispatch" in r.on).toBe(true);
    // the publish job only runs for tag pushes, so a manual (dry run) never creates a release
    expect(r.jobs.publish.if).toBe("github.event_name == 'push'");
    expect(r.jobs.publish.needs).toEqual(["build", "verify"]);
    // the dry run still builds, verifies and uploads the assets as workflow artifacts
    const steps = JSON.stringify(r.jobs.build.steps);
    expect(steps).toContain("scripts/release-build.sh");
    expect(steps).toContain("release-assets");
    expect(JSON.stringify(r.jobs.verify.steps)).toContain("scripts/netns.sh");
    expect(JSON.stringify(r.jobs.publish.steps)).not.toContain("secrets.");
  });
  test("release: the git tag is the source of truth for the version; hyphen suffix is a pre-release", () => {
    const text = readFileSync(`${dir}/release.yml`, "utf8");
    expect(text).toContain('RELEASE_VERSION="${REF_NAME#v}"');
    expect(text).toContain("scripts/version.sh");
    expect(text).not.toContain("require('./package.json').version");
    expect(text).toContain("*-*) echo \"prerelease=true\"");
  });
  test("matrices list the same GitLab and opencode versions as test/versions.json", () => {
    const v = JSON.parse(readFileSync("test/versions.json", "utf8"));
    expect(load("gitlab-matrix.yml").jobs.gitlab.strategy.matrix.gitlab).toEqual(v.gitlab.map((s: string) => s.replace(/-ce\.0$/, "")));
    expect(load("e2e.yml").jobs.e2e.strategy.matrix.opencode).toEqual(v.opencode.versions);
  });
  test("installs are reproducible: frozen lockfile alone, opencode pinned by committed lockfiles", () => {
    for (const f of files) {
      const t = readFileSync(`${dir}/${f}`, "utf8");
      expect(t).not.toContain("|| bun install");
      expect(t).not.toMatch(/npm install "@opencode\/cli/);
    }
    expect(readFileSync("scripts/ci.sh", "utf8")).not.toContain("|| bun install");
    for (const v of ["2.0.0", "2.4.3"]) {
      const lock = JSON.parse(readFileSync(`ci/opencode/${v}/package-lock.json`, "utf8"));
      expect(lock.packages["node_modules/@opencode/cli"].version).toBe(v);
      expect(lock.packages["node_modules/@opencode/cli"].integrity).toMatch(/^sha512-/);
    }
  });
  test("ci and gitlab-matrix do not run twice per PR push or on every WIP branch push", () => {
    expect(load("ci.yml").on.push.branches).toEqual(["main"]);
    const g = load("gitlab-matrix.yml");
    expect(g.on.push.branches).toEqual(["main"]);
    expect(g.on.pull_request.paths).toEqual(g.on.push.paths);
  });
  test("release notes heading is matched as a plain string", () => {
    const t = readFileSync(`${dir}/release.yml`, "utf8");
    expect(t).toContain('$0 == "## " v');
    expect(t).not.toContain('$0 ~ "^## "v');
  });
  test("release: verified and re-runnable publish (main-only guard is disabled)", () => {
    const t = readFileSync(`${dir}/release.yml`, "utf8");
    // The "tag must be on main" step is disabled on purpose (owner request) and kept as a comment, to be restored on request.
    expect(t).toMatch(/# DISABLED for now[^\n]*\n\s*# - name: Require the tagged commit to be on main/);
    expect(t).not.toMatch(/^\s*- name: Require the tagged commit to be on main/m);
    expect(t).toContain("sha256sum -c SHA256SUMS");
    expect(t).toContain('"opencode-autofix-$VERSION.tgz"');
    expect(t).toContain("gh release upload");
    expect(t).toContain("--clobber");
    expect(t).toContain('gh release edit "$TAG" --prerelease="$PRERELEASE"');
  });
  test("gitlab-matrix cancels superseded PR runs only; canary keeps pipefail explicit", () => {
    const g = load("gitlab-matrix.yml");
    expect(g.concurrency["cancel-in-progress"]).toContain("pull_request");
    expect(readFileSync(`${dir}/canary.yml`, "utf8")).toMatch(/shell: bash\n\s+run: scripts\/canary\.sh/);
  });
  test("every job has a timeout; dependencies are not floating", () => {
    for (const f of files) for (const [name, j] of Object.entries<any>(load(f).jobs)) if (j["runs-on"]) expect([f, name, typeof j["timeout-minutes"]]).toEqual([f, name, "number"]);
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    for (const [k, v] of Object.entries<string>({ ...pkg.dependencies, ...pkg.devDependencies })) expect([k, v]).not.toEqual([k, "latest"]);
  });
  test("canary only skips optional tags and never passes having tested nothing", () => {
    const t = readFileSync("scripts/canary.sh", "utf8");
    expect(t).toContain('[ "$tag" = latest ]');
    expect(t).toContain('[ "$tested" -gt 0 ]');
  });
  test("netns sudo fallback runs the command as the calling user", () => {
    const t = readFileSync("scripts/netns.sh", "utf8");
    expect(t).toContain('setpriv "--reuid=$(id -u)"');
  });
});
