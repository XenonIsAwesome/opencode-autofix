// bun resolves `solid-js` to its server build (no reactivity) under the default conditions; the TUI needs the browser build, as the host uses.
import { plugin } from "bun";
import { createRequire } from "node:module";
const req = createRequire(import.meta.url);
plugin({
  name: "solid-browser-build",
  setup(b) {
    b.onResolve({ filter: /^solid-js$/ }, () => ({ path: req.resolve("solid-js/dist/solid.js") }));
    b.onResolve({ filter: /^solid-js\/store$/ }, () => ({ path: req.resolve("solid-js/store/dist/store.js") }));
  },
});
