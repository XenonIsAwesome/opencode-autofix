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

const hostKey = (hosts: HostMap, cfg: HostConfig) => Object.keys(hosts).find((k) => hosts[k] === cfg) ?? "";
export interface HostConfig { baseUrl?: string; sshAliases?: string[] }
export type HostMap = Record<string, HostConfig>;

/** Map a remote to a web base URL and project path. Ssh hosts without a config entry are assumed to serve the web UI over https on the same host. */
export function mapRemote(r: ParsedRemote, hosts: HostMap): { baseUrl: string; projectPath: string } {
  const hostPort = r.port ? `${r.host}:${r.port}` : r.host;
  for (const [, cfg] of Object.entries(hosts)) {
    if (cfg.sshAliases?.some((a) => a.toLowerCase() === hostPort || a.toLowerCase() === r.host)) {
      // An alias without a baseUrl means "this ssh host is the web host under its config key".
      return split(cfg.baseUrl ?? `https://${hostKey(hosts, cfg)}`, r.path);
    }
  }
  const direct = hosts[hostPort] ?? hosts[r.host];
  if (direct?.baseUrl) return split(direct.baseUrl, r.path);
  if (r.scheme === "https" || r.scheme === "http") {
    const base = `${r.scheme}://${hostPort}`;
    return split(base, r.path);
  }
  // SSH remote with no configured mapping: assume the web UI lives at https://<ssh host> (true for gitlab.com and most
  // self-hosted instances). The ssh port is not the web port, so it is dropped. A wrong guess surfaces as "project not found".
  // ssh./altssh.gitlab.com are gitlab.com's ssh-only endpoints.
  const host = /^(?:alt)?ssh\.gitlab\.com$/.test(r.host) ? "gitlab.com" : r.host;
  return split(`https://${host}`, r.path);
}

function split(baseUrl: string, path: string) {
  const base = baseUrl.replace(/\/+$/, "");
  const sub = new URL(base).pathname.replace(/^\/|\/$/g, "");
  // Sub-path instances: https://host/gitlab/group/proj -> strip the "gitlab/" prefix from the project path.
  const projectPath = sub && path.startsWith(sub + "/") ? path.slice(sub.length + 1) : path;
  return { baseUrl: base, projectPath };
}
