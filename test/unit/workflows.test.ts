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
  test("release: contents:write only, tag trigger, manual dry run that creates no release", () => {
    const r = load("release.yml");
    expect(r.permissions).toEqual({ contents: "write" });
    expect(r.on.push.tags).toEqual(["v*"]);
    expect(r.on.workflow_dispatch.inputs.dry_run.default).toBe(true);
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
});
