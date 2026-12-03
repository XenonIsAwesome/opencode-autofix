// Helpers for tests against a real GitLab CE container (admin via rails runner, then REST).
import { execFileSync } from "node:child_process";

export interface Real { url: string; container: string; admin: string; as: (token: string) => Api; root: Api }
export type Api = (method: string, path: string, body?: unknown) => Promise<any>;

export const rb = (container: string, code: string) => execFileSync("docker", ["exec", container, "gitlab-rails", "runner", code], { encoding: "utf8", timeout: 300_000 });

export function makeApi(url: string, token: string): Api {
  return async (method, path, body) => {
    const r = await fetch(`${url}/api/v4${path}`, { method, headers: { "private-token": token, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); let j: any; try { j = JSON.parse(t); } catch { j = t; }
    if (!r.ok) throw Object.assign(new Error(`${method} ${path} -> ${r.status} ${t.slice(0, 300)}`), { status: r.status, body: j });
    return j;
  };
}

export async function connect(url: string, container: string): Promise<Real> {
  await waitUntil("GitLab web", async () => (await fetch(`${url}/users/sign_in`).then((r) => r.status).catch(() => 0)) === 200, 600_000, 5000);
  const admin = "glpat-autofixadmin000000001";
  rb(container, `u=User.find_by_username('root'); existing = PersonalAccessToken.find_by_token('${admin}'); if existing.nil?; t=u.personal_access_tokens.create!(scopes: [:api, :sudo], name: 'autofix-admin', expires_at: 30.days.from_now); t.set_token('${admin}'); t.save!; end; puts 'ok'`);
  return { url, container, admin, as: (t) => makeApi(url, t), root: makeApi(url, admin) };
}

export async function createUser(r: Real, username: string) {
  const u = await r.root("POST", "/users", { email: `${username}@example.com`, username, name: username, password: "Autofix-Test-pw-123", skip_confirmation: true });
  const t = await r.root("POST", `/users/${u.id}/personal_access_tokens`, { name: "t", scopes: ["api"], expires_at: new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10) });
  return { id: u.id as number, username, token: t.token as string, api: r.as(t.token) };
}

export async function createProject(r: Real, name: string, ci?: string) {
  const p = await r.root("POST", "/projects", { name, initialize_with_readme: true, visibility: "private" });
  if (ci) await r.root("POST", `/projects/${p.id}/repository/commits`, { branch: p.default_branch, commit_message: "ci", actions: [{ action: "create", file_path: ".gitlab-ci.yml", content: ci }, { action: "create", file_path: "result.txt", content: "fail\n" }] });
  return p as { id: number; path_with_namespace: string; default_branch: string; http_url_to_repo: string };
}

export const commit = (api: Api, pid: number, branch: string, message: string, actions: { action: string; file_path: string; content?: string }[], startBranch?: string) =>
  api("POST", `/projects/${pid}/repository/commits`, { branch, commit_message: message, actions, ...(startBranch ? { start_branch: startBranch } : {}) });

export async function waitUntil<T>(what: string, f: () => Promise<T | undefined | false>, ms = 120_000, every = 2000): Promise<T> {
  const t0 = Date.now(); let last: unknown;
  while (Date.now() - t0 < ms) { try { const v = await f(); if (v) return v as T; } catch (e) { last = e; } await new Promise((r) => setTimeout(r, every)); }
  throw new Error(`timeout waiting for ${what}${last ? `: ${last}` : ""}`);
}

/**
 * Create a merge request right after its branch was pushed. GitLab checks the source branch against a cached branch list that is refreshed
 * shortly after the push, even when the branches API already serves it ("source_branch does not exist"): retry on exactly that answer.
 */
export async function createMr(api: (method: string, path: string, body?: unknown) => Promise<any>, projectId: number, body: Record<string, unknown>) {
  return waitUntil("merge request created", async () => {
    try { return await api("POST", `/projects/${projectId}/merge_requests`, body); }
    catch (e: any) { if (e?.status === 400 && /does not exist/.test(String(e.message))) return undefined; throw e; }
  }, 60_000, 1500);
}

/** Starts a shell-executor runner (host network) registered as an instance runner. Needs an admin token. */
export async function startRunner(r: Real, name: string) {
  const res = await r.root("POST", "/user/runners", { runner_type: "instance_type", description: name, run_untagged: true, tag_list: [] });
  const cfg = `concurrent = 2\ncheck_interval = 1\n[[runners]]\n  name = "${name}"\n  url = "${r.url}"\n  token = "${res.token}"\n  executor = "shell"\n`;
  execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  execFileSync("docker", ["run", "-d", "--name", name, "--network", "host", "--entrypoint", "sh", "gitlab/gitlab-runner:latest", "-c", `mkdir -p /etc/gitlab-runner && printf '%s' '${cfg.replace(/'/g, "")}' > /etc/gitlab-runner/config.toml && exec gitlab-runner run --user=root --working-directory=/home/gitlab-runner`], { stdio: "ignore" });
  return { id: res.id as number, token: res.token as string, stop: () => { try { execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" }); } catch {} } };
}
