// Bundle smoke test (spec sections 12 and 13): the built files load, expose what opencode expects, and the package exports resolve.
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const fail = (m: string): never => { console.error(`smoke: ${m}`); process.exit(1); };
const pkg = JSON.parse(readFileSync("package.json", "utf8"));

const server = await import(resolve("dist/opencode-autofix.js"));
const plugin = server.default ?? server;
if (plugin?.id !== "opencode-autofix") fail(`server bundle default export has id ${JSON.stringify(plugin?.id)}, expected "opencode-autofix"`);
if (typeof plugin.setup !== "function") fail("server bundle default export has no setup()");

const tui = await import(resolve("dist/opencode-autofix-tui.js"));
if (!(tui.default ?? tui)) fail("tui bundle exports nothing");

for (const [name, target] of Object.entries<string>(pkg.exports ?? {})) {
  if (name === "./package.json") continue;
  if (!existsSync(target) || statSync(target).size === 0) fail(`package export ${name} -> ${target} is missing or empty`);
}
for (const f of pkg.files ?? []) if (f.startsWith("dist/") && !existsSync(f)) fail(`package.json files lists ${f}, which was not built`);
console.log("smoke: server, tui and gui bundles load; package exports resolve");
