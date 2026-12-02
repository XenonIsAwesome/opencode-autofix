// The real `glab` CLI stores a token for a real GitLab; the plugin finds and uses it. Needs `glab` installed.
import { describe, expect, test, beforeAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore, resolveCredential } from "../../src/auth/credentials";
import { verifyCredential } from "../../src/auth/verify";
import { defaultExec } from "../../src/git";
import { Http } from "../../src/http";
import { connect, createUser, createProject, waitUntil } from "../harness/gitlab-real";

const URL_ = process.env.GITLAB_URL; const CONTAINER = process.env.GITLAB_CONTAINER ?? "gl";
const have = (() => { try { execFileSync("glab", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
(URL_ && have ? describe : describe.skip)("glab credential discovery against a real GitLab", () => {
  const host = URL_ ? new URL(URL_).host : "";
  const home = mkdtempSync(join(tmpdir(), "glab-"));
  let tok = ""; let path = "";
  beforeAll(async () => {
    const r = await connect(URL_!, CONTAINER); const u = await createUser(r, "glabuser"); tok = u.token;
    const p = await createProject(r, "glabproj"); path = p.path_with_namespace; await r.root("POST", `/projects/${p.id}/members`, { user_id: u.id, access_level: 30 });
    process.env.HOME = home; process.env.XDG_CONFIG_HOME = join(home, ".config");
    execFileSync("glab", ["auth", "login", "--hostname", host, "--token", tok], { env: process.env, stdio: "pipe" }); // the real CLI writes its config
  }, 300_000);
  test("resolveCredential finds the token the real glab stored and it is accepted by GitLab", async () => {
    const cred = await resolveCredential(host, undefined, { env: {}, exec: defaultExec, store: new TokenStore(join(home, "store")) });
    expect(cred?.method).toBe("glab"); expect(cred?.token).toBe(tok);
    // Right after the membership was added GitLab can still report the old access level for a moment (seen once on 17.0.8).
    const http = new Http({ baseUrl: URL_!, getToken: async () => cred!.token });
    const v = await waitUntil("membership visible", async () => { const x = await verifyCredential(http, path); return x.problems.length === 0 ? x : undefined; }, 60_000, 2000).catch(async () => verifyCredential(http, path));
    expect(v.problems).toEqual([]); expect(v.ok).toBe(true); expect(v.user).toBe("glabuser");
  });
  test("a host glab does not know yields no credential (no crash)", async () => {
    const cred = await resolveCredential("nope.invalid", undefined, { env: {}, exec: defaultExec, store: new TokenStore(join(home, "store2")) });
    expect(cred).toBeUndefined();
  });
});
