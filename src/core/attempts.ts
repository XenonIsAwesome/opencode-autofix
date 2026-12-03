// Loop safety (spec section 3): count failed fix rounds per failure fingerprint.
import { createHash } from "node:crypto";

export function normalizeLog(line: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI colour escapes is the point
  return line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?Z?/g, "").replace(/\b\d+(\.\d+)?s\b/g, "").replace(/\b[0-9a-f]{7,40}\b/g, "").trim();
}
export function fingerprint(jobs: { name: string; logTail: string }[]): string {
  const parts = jobs.map((j) => {
    const tail = j.logTail.split("\n").map(normalizeLog).filter(Boolean).slice(-20).join("\n");
    return `${j.name}:${createHash("sha256").update(tail).digest("hex").slice(0, 12)}`;
  }).sort();
  return parts.join("|");
}

export class AttemptCounter {
  private fp?: string;
  private count = 0;
  constructor(private max = 3) {}
  /** Record a delivered failure. Returns true when the cap is reached ("needs you"). */
  recordFailure(fp: string): boolean {
    if (fp !== this.fp) { this.fp = fp; this.count = 0; }
    this.count++;
    return this.count > this.max;
  }
  get needsYou() { return this.count > this.max; }
  onPass() { this.fp = undefined; this.count = 0; }
  resume() { this.count = 0; }
  get rounds() { return this.count; }
  get fingerprint() { return this.fp; }
  /** Rebuild from persisted state so "needs you" and the round count survive a restart. */
  restore(fp: string | undefined, count: number) { this.fp = fp; this.count = count; }
}
