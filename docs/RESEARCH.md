# Research log

Status: partial. Only the opencode plugin typings were researched so far (2026-12-02). Everything else marked "verify" in the spec is still open.

## opencode plugins (v2 line, `@opencode/plugin` 2.0.0 and 2.4.3)
Source: `npm i @opencode/plugin@2.0.0` and `@2.4.3`, reading `dist/**/*.d.ts` and diffing the two. The 1.x notes (`@opencode-ai/plugin`) are obsolete and were removed.

Package entry points (2.4.3): `.` (Promise API), `./effect`, `./host`, `./runtime`, `./tui`, `./gui` (+ `./gui/main`, `./gui/file`, `./gui/review`, `./gui/browser`). 2.0.0 has `.`, `./effect`, `./host`, `./tui` and no `gui`.

**Server plugin (Promise API).** `Plugin.define({ id, setup(ctx) => Cleanup | void })`. `ctx` has: `location`, `options`, `command`, `event`, `session`, `tool`, `storage`, `vcs`, `worktree`, `shell`, `permission`, `plugin`, and more.
- Slash commands: `ctx.command.transform(editor => editor.add({ name, description, execute({sessionID, prompt, delivery}) }))`. Same in 2.0.0 and 2.4.3 (to confirm at runtime).
- Tools: `ctx.tool.transform(editor => editor.add({...}))` with schema-based input (Effect Schema). `ctx.tool.hook` for execute.before/after.
- Events: `ctx.event.subscribe({...})` returns an AsyncIterable. Event types seen in the client bundle: `session.created`, `session.deleted`, `session.archived`, `session.idle`, `session.status`.
- Delivering a message to a session: `ctx.session.prompt`, `ctx.session.synthetic` (both in 2.0.0 and 2.4.3), `ctx.session.wait`, `ctx.session.interrupt`. `SessionPrompt` carries `metadata` and `delivery`.
- Idle: `ctx.session.hook` has `"experimental.idle"` in 2.4.3 only (not in 2.0.0). On 2.0.0 use the `session.idle` / `session.status` events and `session.wait`. This is a version split the adapter must handle by capability.
- Persistence: `ctx.storage.get/set/remove/scan` (JSON values). Could hold per-session toggles. Tokens: no credential API for plugins found yet beyond `ctx.credential.activate` (2.4.3), so token storage stays a 0600 file per spec section 6.
- Working directory and git: `ctx.location`, `ctx.vcs`, `ctx.worktree` (shape not yet read).
- The CLI resolves `effect` and `@opencode/plugin` imports to the host's copies, so the bundle must keep `effect` and `@opencode/plugin` external. This conflicts with "zero runtime dependencies" for the single-file bundle unless we avoid importing them at runtime (use `Plugin.define` as a plain object, avoid effect imports). To verify.

**TUI plugin (`@opencode/plugin/tui`).** Same in 2.0.0 and 2.4.3 unless noted: `api.slot(claim)` with slots `home.footer`, `prompt.footer`, `prompt.footer.status`, `prompt.footer.file`, `sidebar.content`, `sidebar.footer` (+ `home.footer.status` in 2.4.3 only); `toast`, `dialog`; session status query `status(sessionID): "idle" | "running"`.

**Desktop (GUI) plugin.** `@opencode/plugin/gui` exists only from some version after 2.0.0. It offers a command registry (palette command with optional slash command and keybind), menus, and side-panel tabs. So on 2.0.0 the desktop floor is slash commands from the server plugin (spec 9, option 3); on newer versions a native element is possible. Exact first GUI version still to find.

**Desktop builds** are downloadable from `https://opencode.ai/files/bin/<version>/opencode-desktop-linux-{amd64.deb,x86_64.AppImage,x86_64.rpm}`.

## Still open
opencode desktop (builds are downloadable from opencode.ai/files/bin/<version>/; how to launch, drive and inspect them is open), mock provider and "big pickle" setup, GitLab 16.0 to latest field
differences, OAuth loopback and device flow, `glab` token storage, `/personal_access_tokens/self`, runner registration per GitLab version, desktop plugin loading, event names for session idle/busy.

## Verified by running the real CLI (2026-12-02, Linux, isolated HOME/XDG dirs)
- `@opencode/cli` installs from npm (bin `opencode`); `opencode --version` prints `opencode v2.0.0` / `v2.4.3`. The binary comes via platform packages (`@opencode/cli-linux-x64`, etc.), no GitHub access needed.
- **Plugin loading:** a zero-import plain-object plugin `export default { id, setup(ctx) { ... } }` dropped into `<project>/.opencode/plugins/hello.js` is loaded on BOTH 2.0.0 and 2.4.3 (log line `loading plugin id=<path>`). `ctx.location` = `{ directory, project: { id, directory, canonical } }`. This confirms the "single-file bundle with no runtime dependencies" plan is viable for the offline install. Global plugin directory (under the config dir) not yet verified.
- `opencode plugin add|list|check|update|remove` exists (global config install of package plugins).
- **Free model:** `opencode run --standalone hi` on 2.0.0 answered using the default free model `nemotron-3.5-lightning-free` with no credentials. The spec's "big pickle" name was not seen; the model name changes, so the smoke test must read the default model rather than hard-code one.
- **Server and harness API:** `opencode serve` listens on 127.0.0.1:4096 with a generated password (HTTP basic auth, user `opencode`). OpenAPI at `/openapi.json`. Useful routes: `GET /api/plugin`, `GET /api/command`, `POST /api/session`, `POST /api/session/{id}/prompt`, `POST /api/session/{id}/command`, `POST /api/session/{id}/synthetic`, `GET /api/session/{id}/message`, `GET /api/session/{id}/inbox`, `POST /api/session/{id}/interrupt`, `GET /api/plugin/gui` (2.4.3). These let tests assert on opencode's own state (spec 13).
- `opencode run` has `--standalone` (private server) versus the default background service (`opencode service`); a shared background service is how TUI and desktop can share one server (to verify; matters for the lock design in spec 7).
- Open: `GET /api/command` returned an empty list in `serve` while the hello plugin was loaded, so how plugin commands surface and are executed still needs checking before the adapter is written.
