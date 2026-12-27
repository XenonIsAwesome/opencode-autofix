// Builds the desktop UI for opencode 2.6.7+ into dist/opencode-autofix-desktop/ (the folder's name is the plugin's id there).
// The folder is also its own npm package: by name, that app takes a UI only from a package's `./gui-experimental` export
// pointing at a plugin.toml, and opencode 2.4.x takes only a .cjs from the same export, so one package cannot serve both.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { VERSION } from "../src/version";

const out = "dist/opencode-autofix-desktop";
mkdirSync(out, { recursive: true });
const built = await Bun.build({ entrypoints: ["src/native/init.ts"], outdir: out, format: "cjs", target: "browser", external: ["@opencode/plugin", "@opencode/ui"] });
if (!built.success) throw new AggregateError(built.logs, "native desktop build failed");
writeFileSync(`${out}/plugin.toml`, readFileSync("src/native/plugin.toml", "utf8").replace('version = "0.0.0"', `version = "${VERSION}"`));

const { license } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync(`${out}/package.json`, `${JSON.stringify({
  name: "opencode-autofix-desktop",
  version: VERSION,
  description: "Merge request panel and settings of opencode-autofix for the opencode 2.6.7+ desktop app. Install it next to opencode-autofix.",
  license,
  exports: { "./gui-experimental": "./plugin.toml", "./package.json": "./package.json" },
  files: ["init.js", "plugin.toml"],
}, null, 2)}\n`);
copyFileSync("LICENSE", `${out}/LICENSE`);
writeFileSync(`${out}/README.md`, "# opencode-autofix-desktop\n\nThe desktop UI of opencode-autofix for the opencode 2.6.7+ native app. It does nothing alone: list both names in your GLOBAL `opencode.json`, at the same version:\n\n```json\n{ \"plugins\": [\"opencode-autofix\", \"opencode-autofix-desktop\"] }\n```\n\nDo not list it on opencode desktop 2.4.x.\n");
