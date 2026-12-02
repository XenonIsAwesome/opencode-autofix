import { createPlugin } from "./host/opencode";
import { cli } from "./cli";

// Loaded by opencode as a plugin module: only the default export is used.
export default createPlugin();

// Run directly (`bun opencode-autofix.js login <host>`): act as the login CLI instead.
if ((import.meta as any).main) process.exit(await cli(process.argv.slice(2)));
