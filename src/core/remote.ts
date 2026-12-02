// Parse git remote URLs (spec section 5): https, ssh://, scp-style, nested groups, sub-path instances.
export interface ParsedRemote { scheme: "https" | "http" | "ssh"; host: string; port?: number; path: string }

export function parseRemote(url: string): ParsedRemote | undefined {
  const u = url.trim();
  let m = /^(https?):\/\/(?:[^@/]+@)?([^/:]+)(?::(\d+))?\/(.+?)(?:\.git)?\/?$/.exec(u);
  if (m) return { scheme: m[1] as "https" | "http", host: m[2].toLowerCase(), port: m[3] ? +m[3] : undefined, path: m[4] };
  m = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::(\d+))?\/(.+?)(?:\.git)?\/?$/.exec(u);
  if (m) return { scheme: "ssh", host: m[1].toLowerCase(), port: m[2] ? +m[2] : undefined, path: m[3] };
  m = /^(?:[^@/]+@)?([^/:]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(u); // scp-style
  if (m) return { scheme: "ssh", host: m[1].toLowerCase(), path: m[2] };
  return undefined;
}

export interface HostConfig { baseUrl?: string; sshAliases?: string[] }
export type HostMap = Record<string, HostConfig>;

/** Map a remote to a web base URL and project path. Never guesses for ssh hosts that differ from the web host. */
export function mapRemote(r: ParsedRemote, hosts: HostMap): { baseUrl: string; projectPath: string } | { unmapped: string } {
  const hostPort = r.port ? `${r.host}:${r.port}` : r.host;
  for (const [, cfg] of Object.entries(hosts)) {
    if (cfg.sshAliases?.some((a) => a.toLowerCase() === hostPort || a.toLowerCase() === r.host) && cfg.baseUrl) {
      return split(cfg.baseUrl, r.path);
    }
  }
  const direct = hosts[hostPort] ?? hosts[r.host];
  if (direct?.baseUrl) return split(direct.baseUrl, r.path);
  if (r.scheme === "https" || r.scheme === "http") {
    const base = `${r.scheme}://${hostPort}`;
    return split(base, r.path);
  }
  // gitlab.com is the one SSH host whose web address is known for certain (its ssh endpoints are ssh./altssh.gitlab.com).
  if (r.scheme === "ssh" && /^(?:(?:alt)?ssh\.)?gitlab\.com$/.test(r.host)) return split("https://gitlab.com", r.path);
  return { unmapped: `No base URL known for ssh host ${hostPort}. Add it to "hosts" with sshAliases in the config.` };
}

function split(baseUrl: string, path: string) {
  const base = baseUrl.replace(/\/+$/, "");
  const sub = new URL(base).pathname.replace(/^\/|\/$/g, "");
  // Sub-path instances: https://host/gitlab/group/proj -> strip the "gitlab/" prefix from the project path.
  const projectPath = sub && path.startsWith(sub + "/") ? path.slice(sub.length + 1) : path;
  return { baseUrl: base, projectPath };
}
