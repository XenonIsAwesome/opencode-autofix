// Fails when a numbered spec section has no entry in docs/TRACEABILITY.md, or an entry names a test file that does not exist (spec section 13).
import { existsSync, readFileSync } from "node:fs";

const spec = readFileSync("docs/SPEC.md", "utf8");
const trace = readFileSync("docs/TRACEABILITY.md", "utf8");
const sections = [...spec.matchAll(/^## (\d+)\. (.+)$/gm)].map((m) => ({ n: m[1], title: m[2] }));
const rows = new Map<string, string>();
for (const line of trace.split("\n")) { const m = /^\|\s*(\d+)\s*\|[^|]*\|([^|]*)\|/.exec(line); if (m) rows.set(m[1], m[2]); }
let bad = 0;
for (const s of sections) {
  const tests = rows.get(s.n);
  if (!tests || !tests.trim() || /^\s*(none|-|)\s*$/i.test(tests)) { console.error(`section ${s.n} (${s.title}) has no test entry`); bad++; continue; }
  for (const f of tests.match(/[\w./-]+\.(?:test\.tsx?|sh|tsx?)(?![\w])/g) ?? []) if (!existsSync(f)) { console.error(`section ${s.n}: ${f} does not exist`); bad++; }
}
console.log(`${sections.length} sections checked, ${bad} problem(s)`);
process.exit(bad ? 1 : 0);
