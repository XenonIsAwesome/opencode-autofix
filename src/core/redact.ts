// Redact secrets from anything logged or shown to the model (spec section 6).
const PATTERNS: RegExp[] = [
  /glpat-[A-Za-z0-9_\-]{10,}/g,
  /gloas-[A-Za-z0-9_\-]{10,}/g,
  /(Bearer\s+)[A-Za-z0-9._\-]{8,}/gi,
  /((?:PRIVATE-TOKEN|Authorization)["']?\s*[:=]\s*["']?)[^\s"',]+/gi,
  /((?:access_token|refresh_token|client_secret|token)=)[^&\s"']+/gi,
];
export function redact(text: string, extraSecrets: string[] = []): string {
  let out = text;
  for (const s of extraSecrets) if (s.length >= 6) out = out.split(s).join("[REDACTED]");
  for (const p of PATTERNS) out = out.replace(p, (_m, pre) => (typeof pre === "string" ? pre : "") + "[REDACTED]");
  return out;
}
