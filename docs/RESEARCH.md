# Research log

Status: the items below were researched against real software (opencode 2.0.0 to 2.4.4, GitLab CE 16.0.10 to 19.6.2); the per-version GitLab data is in docs/test-data/ and summarized in docs/COMPATIBILITY.md and the generated table at the end of this file. Items still not researched are listed under "Still open".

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
- `glab` token storage by `glab` version (the credential reader works with the versions tried, but the storage format per release was not tabulated).
- Runner registration flow per GitLab version: one flow (`POST /user/runners` with an instance-type token, then a shell executor) worked on 16.0.10 to 19.6.2; older registration-token flows were not compared.
- How `ctx.worktree` and `ctx.vcs` behave in linked worktrees (git itself is used instead: `git -C <dir>`, which works per worktree).
- opencode desktop builds on Windows and macOS (only the Linux desktop build was run).
Researched since the first draft, with the results in the sections below and in docs/test-data: desktop launching and driving, the mock provider, GitLab 16.0 to latest field differences, OAuth loopback and device flow, `/personal_access_tokens/self`, event names for session idle/busy.

## Verified by running the real CLI (2026-12-02, Linux, isolated HOME/XDG dirs)
- `@opencode/cli` installs from npm (bin `opencode`); `opencode --version` prints `opencode v2.0.0` / `v2.4.3`. The binary comes via platform packages (`@opencode/cli-linux-x64`, etc.), no GitHub access needed.
- **Plugin loading:** a zero-import plain-object plugin `export default { id, setup(ctx) { ... } }` dropped into `<project>/.opencode/plugins/hello.js` is loaded on BOTH 2.0.0 and 2.4.3 (log line `loading plugin id=<path>`). `ctx.location` = `{ directory, project: { id, directory, canonical } }`. This confirms the "single-file bundle with no runtime dependencies" plan is viable for the offline install. Global plugin directory (under the config dir) not yet verified.
- `opencode plugin add|list|check|update|remove` exists (global config install of package plugins).
- **Free model:** `opencode run --standalone hi` on 2.0.0 answered using the default free model `nemotron-3.5-lightning-free` with no credentials. The spec's "big pickle" name was not seen; the model name changes, so the smoke test must read the default model rather than hard-code one.
- **Server and harness API:** `opencode serve` listens on 127.0.0.1:4096 with a generated password (HTTP basic auth, user `opencode`). OpenAPI at `/openapi.json`. Useful routes: `GET /api/plugin`, `GET /api/command`, `POST /api/session`, `POST /api/session/{id}/prompt`, `POST /api/session/{id}/command`, `POST /api/session/{id}/synthetic`, `GET /api/session/{id}/message`, `GET /api/session/{id}/inbox`, `POST /api/session/{id}/interrupt`, `GET /api/plugin/gui` (2.4.3). These let tests assert on opencode's own state (spec 13).
- `opencode run` has `--standalone` (private server) versus the default background service (`opencode service`); a shared background service is how TUI and desktop can share one server (to verify; matters for the lock design in spec 7).
- Open: `GET /api/command` returned an empty list in `serve` while the hello plugin was loaded, so how plugin commands surface and are executed still needs checking before the adapter is written.

## Findings from the first end-to-end runs (opencode 2.0.0 and 2.4.3, mock model, fake GitLab)
All items below were observed on both versions unless noted.
- **Slash command via HTTP:** `POST /api/session/{id}/command` takes `{ name, text }` on 2.4.3 but `{ command, text }` on 2.0.0 (2.0.0 answers `InvalidRequestError: Missing key ["command"]`). The command is registered by the plugin with `ctx.command.transform`, appears in `GET /api/command` only after the plugin loaded (lazy, on first use of the project), and `text` carries the arguments.
- **Delivering to the agent:** `ctx.session.synthetic({ sessionID, text, description, metadata, delivery: "queue" })` enqueues an inbox item and starts the agent. The agent then sees the text as a user message. Items sent with `resume: false` stay in the inbox (`GET /api/session/{id}/inbox`) and are only shown in the transcript after the next agent run. So notices to the user are NOT visible immediately in the TUI or desktop. A visible toast needs the TUI plugin (`ui.toast`) or the GUI plugin. Open item.
- **Busy and idle:** events `session.execution.started` (busy) and `session.execution.succeeded|failed|interrupted` (idle) exist on both versions. `session.idle` and `session.status` are also declared but were not seen in the plain flow. The adapter treats the execution events as primary.
- **Plugin tools are Code Mode tools.** The model sees only `execute` (plus edit, read, shell and so on). Plugin tools are listed in a "Code Mode tools (call only inside `execute`)" catalog and are called as `await tools.autofix_comment({ body })` from code passed to `execute({ code })`. A direct function call named `autofix_comment` fails with `Unknown tool` on 2.0.0 and is auto-repaired on 2.4.3. The templates in `src/core/templates.ts` still say "with autofix_comment", which matches the catalog names.
- **Tool registration shape:** `options: { pinned: true }` on 2.0.0; `options: { codemode: { pinned: true } }` on 2.4.3 (top-level `pinned` is deprecated there). Without pinning the tool would not be in the catalog (to confirm). The adapter probes `ctx.credential` to pick the shape.
- **Mock provider:** `providers.mock = { name, package: "@opencode/ai/providers/openai-compatible", settings: { baseURL, apiKey }, models: { "mock-1": {} } }` plus `"model": "mock/mock-1"` in the project `opencode.json` works on both versions. `@ai-sdk/openai-compatible` works on 2.4.3 but fails on 2.0.0 ("does not export model(modelID, settings)").
- **Free default model:** `opencode run` with no config used a free model on 2.0.0 (nemotron). On 2.4.3 the default resolved to `amazon-bedrock` and failed with a credentials error, so real-model smoke tests need an explicit free model.
- **Plugin location:** `<project>/.opencode/plugins/*.js` is auto-loaded on both versions. The state the plugin writes (XDG state dir) is isolated per HOME in tests.
- **Session working directory:** `GET /api/session` returns `location.directory`; `ctx.location.directory` is the project directory the plugin was instantiated for.
- **Events** reaching `ctx.event.subscribe` include `vcs.branch.updated { branch }` (usable for cheap branch-change detection), `session.inbox.enqueued|delivered`, `session.tool.*`, `session.step.*`, `plugin.updated`, `command.updated`.

## TUI observation (2.4.3, real terminal under Xvfb, screenshots in test-results/tui-2.4.3-*.png)
- The plugin loads and `/autofix status` is accepted by the TUI and shown as a command entry ("autofix status").
- The status text itself is NOT visible: it is delivered as a `resume:false` synthetic notice that stays in the session inbox until the next agent run.
- Consequence: user-facing status/toasts need a TUI plugin (`api.ui.toast`, sidebar slots). That is the next UI work item.

## Real GitLab observations (test/gitlab/provider.int.test.ts, raw data in test-results/gitlab-<ver>-observations.json)
### 19.6.2-ce.0 — 8/8 provider integration tests pass
- `GET /personal_access_tokens/self` works: returns `scopes` and `expires_at`.
- MR fields present: `has_head_pipeline`, `detailed_merge_status`, `has_conflicts`, `merge_status`.
- **MR `updated_at` does NOT change when a new note/discussion is added.** The cheap poll gate must not trust `updated_at` alone; the controller already forces a full fetch every 5th tick (kept, now justified by evidence).
- ETag is present on MR requests and conditional requests return 304.
- No `RateLimit-*` headers on this instance (default config) — rate-limit handling relies on 429 + Retry-After only.

### TUI companion plugin (verified on 2.4.3 with a real terminal)
- A plugin's features come from its package exports: `.`/`./server` = server plugin, `./tui` = TUI plugin, `./gui-experimental` = GUI. TUI plugins are NOT loaded from `.opencode/plugins/*.js`; they need a package (or directory) listed in `cli.json` `"plugins": [...]` (migrated automatically from the old `tui.json` `plugin` key). `file://` module URLs are not accepted — use the package directory path or an npm name.
- TUI plugin module shape: default export `{id, setup(ctx)}`; `ctx.data.listen(handler)` receives every host event incl. `session.inbox.enqueued`; `ctx.ui.toast.show({title,message,variant,duration})`.
- `src/tui.ts` listens for inbox items with `metadata.autofix === true` and toasts the first line. Screenshot: docs/img/tui-2.4.3-toast.png.
- Package exports added to package.json (`./tui` → dist/opencode-autofix-tui.js). Still to verify on 2.0.0 and desktop.
- **2.0.0 vs 2.4.3 (verified, screenshots test-results/tui-2.0.0-toast.png and tui-2.4.3-toast.png):** the toast works on both. On 2.4.3 a local path to a package dir (package.json with `exports["./tui"]`) loads. On 2.0.0 the same package dir is NOT discovered (`opencode plugin list` shows nothing), but a plain directory containing `tui.js` (no package.json) IS. So the release zip ships `tui/tui.js` as a plain directory (works on both), and the npm package keeps the `./tui` export (npm-installed by-name resolution on 2.0.0 is still unverified; recorded as a gap).
- Config: `cli.json` key `plugins` (global, `~/.config/opencode/cli.json`); the old `tui.json` `plugin` key is auto-migrated on both versions.

## Desktop (Electron) on a virtual display — verified
- Builds: `opencode.ai/files/bin/<ver>/opencode-desktop-linux-amd64.deb` (2.0.0: 190 MB, 2.4.3: 247 MB). `dpkg-deb -x` unpacks; run `ai.opencode --no-sandbox --disable-gpu` under Xvfb + openbox (scripts/desktop-rig.sh). The app starts its own managed `opencode serve` on a fixed port; a leftover server from an earlier run makes it fail with "Managed service port … already in use" — kill stale `opencode.exe` first.
- With the project at `<HOME>/Default Project` (git repo with `.opencode/plugins/opencode-autofix.js` and a mock provider in `opencode.json`) the app opens it; `/autofix` appears in the slash menu; `/autofix on` delivered a failed-pipeline batch and the agent's comment reached the fake GitLab with the marker. Verified on desktop 2.0.0 and 2.4.3 (screenshots test-results/desktop-*.png).
- Not done on desktop: toasts/status (a GUI plugin, `./gui-experimental`, exists only after 2.0.0); the in-chat result is the only feedback today. Opening a project via the GTK "Open project" dialog was not needed.

## GitLab MR fields per version (generated)

Observed on real GitLab CE instances (docs/test-data). Generated by scripts/gen-reports.ts.

<!-- mr-fields:start -->
| GitLab CE | head_pipeline | pipeline | detailed_merge_status | merge_status | has_conflicts | sha |
| --- | --- | --- | --- | --- | --- | --- |
| 16.0.10 | yes | yes | mergeable | can_be_merged | yes | yes |
| 16.11.10 | yes | yes | mergeable | can_be_merged | yes | yes |
| 17.0.8 | yes | yes | mergeable | can_be_merged | yes | yes |
| 17.5.5 | yes | yes | mergeable | can_be_merged | yes | yes |
| 17.11.7 | yes | yes | mergeable | can_be_merged | yes | yes |
| 18.11.15 | yes | yes | mergeable | can_be_merged | yes | yes |
| 19.6.2 | yes | yes | mergeable | can_be_merged | yes | yes |
<!-- mr-fields:end -->
