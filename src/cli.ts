// Terminal CLI: `opencode-autofix login|logout|auth-status [host]`. Tokens are typed here, never in the chat.
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config";
import { defaultExec } from "./git";
import { TokenStore } from "./auth/credentials";
import { authStatus, loginOAuth, loginToken, logout, workingMethods, type AuthDeps } from "./auth/service";
import { projectPathFor } from "./wiring";
import { VERSION } from "./version";

export const dataDir = () => join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode-autofix");
export const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode");

function askHidden(q: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const w = (rl as any)._writeToOutput; (rl as any)._writeToOutput = (s: string) => { if (s.includes(q)) w.call(rl, s); }; // do not echo the token
    rl.question(q, (a) => { rl.close(); process.stdout.write("\n"); resolve(a.trim()); });
  });
}

export async function cli(argv: string[]): Promise<number> {
  const [cmd = "help", ...rest] = argv; const host = rest.find((a, i) => !a.startsWith("--") && rest[i - 1] !== "--project");
  const deps: AuthDeps = { env: process.env, exec: defaultExec, store: new TokenStore(dataDir()), getConfig: () => loadConfig(configDir(), process.cwd()).config };
  if (cmd === "help" || cmd === "--help" || (!["login", "logout", "auth-status", "version"].includes(cmd))) {
    console.log(`opencode-autofix ${VERSION}\nusage: opencode-autofix login <host> [--oauth|--device|--token] [--project <group/project>]\n       opencode-autofix logout <host>\n       opencode-autofix auth-status <host>`);
    return cmd === "help" || cmd === "--help" ? 0 : 2;
  }
  if (cmd === "version") { console.log(VERSION); return 0; }
  if (!host) { console.error("a host is required, for example: opencode-autofix login gitlab.example.com"); return 2; }
  if (cmd === "logout") { logout(host, deps); console.log(`removed stored credentials for ${host}`); return 0; }
  // The project of the repository in the current directory (or --project <path>): the login then also checks that the user can push and comment there.
  const pi = rest.indexOf("--project");
  const projectPath = pi >= 0 ? rest[pi + 1] : await projectPathFor(process.cwd(), deps.getConfig(), defaultExec);
  if (cmd === "auth-status") { console.log(await authStatus(host, deps, projectPath)); return 0; }
  try {
    console.log(await workingMethods(host, deps));
    const mode = rest.includes("--oauth") ? "oauth" : rest.includes("--device") ? "device" : "token";
    const v = mode === "token"
      ? await loginToken(host, await askHidden(`Personal access token for ${host} (scope api; input hidden): `), deps, projectPath)
      : await loginOAuth(host, deps, (m) => console.log(m), { device: mode === "device", projectPath });
    console.log(v.user ? `logged in as ${v.user}` : "login failed"); for (const p of v.problems) console.log(`problem: ${p}`);
    return v.user ? 0 : 1;
  } catch (e: any) { console.error(`login failed: ${e.message}`); return 1; }
}
