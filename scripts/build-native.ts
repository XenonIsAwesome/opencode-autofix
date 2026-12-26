// Builds the desktop UI for opencode 2.6.7+ into dist/opencode-autofix-desktop/ (the folder's name is the plugin's id there).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { VERSION } from "../src/version";

const out = "dist/opencode-autofix-desktop";
mkdirSync(out, { recursive: true });
const built = await Bun.build({ entrypoints: ["src/native/init.ts"], outdir: out, format: "cjs", target: "browser", external: ["@opencode/plugin", "@opencode/ui"] });
if (!built.success) throw new AggregateError(built.logs, "native desktop build failed");
writeFileSync(`${out}/plugin.toml`, readFileSync("src/native/plugin.toml", "utf8").replace('version = "0.0.0"', `version = "${VERSION}"`));
