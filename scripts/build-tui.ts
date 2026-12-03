// Builds the TUI companion (JSX compiled for opentui). Solid and opentui are provided by the host, so they stay external.
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin";
const r = await Bun.build({
  entrypoints: ["src/tui.tsx"], outdir: "dist", naming: "opencode-autofix-tui.js", target: "bun",
  plugins: [createSolidTransformPlugin()], external: ["solid-js", "solid-js/*", "@opentui/solid", "@opentui/core"],
});
if (!r.success) { for (const l of r.logs) console.error(String(l)); process.exit(1); }
console.log("built dist/opencode-autofix-tui.js");
