// Verify a credential (spec section 6): who it is, its scopes and expiry, and whether it can push and comment on the project.
import { Http } from "../http";

export interface Verification {
  ok: boolean; user?: string; scopes?: string[]; expiresAt?: string; canWrite?: boolean; problems: string[];
}
const DEVELOPER = 30;

export async function verifyCredential(http: Http, projectPath?: string): Promise<Verification> {
  const v: Verification = { ok: false, problems: [] };
  try { v.user = (await http.request("GET", "/user")).data.username; }
  catch (e: any) { v.problems.push(e.status === 401 ? "the token was rejected (401)" : `cannot reach GitLab: ${e.message}`); return v; }
  // Personal, project and group access tokens answer here. OAuth tokens and old versions answer 404/401: scopes are then unknown, not wrong.
  try {
    const t = (await http.request("GET", "/personal_access_tokens/self")).data;
    v.scopes = t.scopes; v.expiresAt = t.expires_at ?? undefined;
    if (t.revoked) v.problems.push("the token is revoked");
    if (v.scopes && !v.scopes.includes("api")) v.problems.push(`the token needs scope "api" (has: ${v.scopes.join(", ")})`);
  } catch { /* scopes unknown */ }
  if (projectPath) {
    try {
      const p = (await http.request("GET", `/projects/${encodeURIComponent(projectPath)}`)).data;
      const level = Math.max(p.permissions?.project_access?.access_level ?? 0, p.permissions?.group_access?.access_level ?? 0);
      v.canWrite = level >= DEVELOPER;
      if (!v.canWrite) v.problems.push(`the user has access level ${level} on ${projectPath}; Developer (30) or higher is needed to push and comment`);
    } catch (e: any) { v.problems.push(e.status === 404 ? `project ${projectPath} not found or not visible` : `project check failed: ${e.message}`); }
  }
  v.ok = v.problems.length === 0;
  return v;
}
