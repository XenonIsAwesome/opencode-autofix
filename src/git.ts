// Git context via `git -C <dir>` (spec section 5). Linked worktrees work because each has its own HEAD.
import { execFile } from "node:child_process";

export type Exec = (cmd: string, args: string[], cwd?: string) => Promise<{ code: number; stdout: string }>;

export const defaultExec: Exec = (cmd, args, cwd) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 15_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout) =>
      resolve({ code: err ? ((err as any).code && typeof (err as any).code === "number" ? (err as any).code : 1) : 0, stdout: String(stdout ?? "") }));
  });

export interface GitContext { root: string; branch?: string; remoteUrl?: string; remoteName?: string }

export async function gitContext(dir: string, exec: Exec = defaultExec): Promise<GitContext | undefined> {
  const git = async (...a: string[]) => exec("git", ["-C", dir, ...a]);
  const top = await git("rev-parse", "--show-toplevel");
  if (top.code !== 0) return undefined;
  const root = top.stdout.trim();
  const br = await git("symbolic-ref", "--quiet", "--short", "HEAD");
  const branch = br.code === 0 ? br.stdout.trim() : undefined; // detached HEAD: no branch, so no MR
  if (!branch) return { root };
  // Upstream remote of the branch, else origin, else the only remote.
  let remoteName: string | undefined;
  const up = await git("config", "--get", `branch.${branch}.remote`);
  if (up.code === 0 && up.stdout.trim() && up.stdout.trim() !== ".") remoteName = up.stdout.trim();
  const remotes = (await git("remote")).stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  if (!remoteName) remoteName = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : undefined;
  if (!remoteName) return { root, branch };
  const url = await git("remote", "get-url", remoteName);
  return { root, branch, remoteName, remoteUrl: url.code === 0 ? url.stdout.trim() : undefined };
}
