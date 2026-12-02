# Research log

Status: partial. Only the opencode plugin typings were researched so far (2026-12-02). Everything else marked "verify" in the spec is still open.

## opencode plugins
**Caveat:** the notes below come from `@opencode-ai/plugin@1.19.6`, the 1.x line, which is NOT the v2 line the spec targets. They must be redone against `@opencode/plugin@2.x` (`@opencode/cli` 2.0.0 and 2.4.3) before designing the adapter.
Source: `npm i @opencode-ai/plugin` and reading `dist/index.d.ts`, `dist/tool.d.ts`, `dist/tui.d.ts`.

- Server plugin: `Plugin = (input: PluginInput, options?) => Promise<Hooks>`. `PluginInput` has `client` (SDK client), `project`, `directory`, `worktree`, `serverUrl`, `$` (Bun shell).
  Session working directory: `ToolContext.directory` / `worktree` per tool call, and `PluginInput.directory` at load.
- Hooks: `event` (all bus events, incl. session idle/busy), `config` (can mutate config, e.g. register slash commands), `tool` (map of registered tools, zod args),
  `command.execute.before`, `chat.message`, `tool.execute.before/after`, `permission.ask`, `dispose`. Tool registration is supported, so the bundled-CLI fallback
  of spec section 8 is not needed on this version. Older versions: not yet checked.
- Plugin options: `config.plugin` entries may be `[name, options]`, so plugin options via opencode config are supported.
- TUI plugin (`@opencode-ai/plugin/tui`): `TuiPluginApi` with `ui.toast`, `ui.dialog`, `kv`, `slots`. Host slots: `home_logo`, `home_prompt`, `home_prompt_right`,
  `session_prompt`, `session_prompt_right`, `home_bottom`, `home_footer`, `sidebar_title`, `sidebar_content`, `sidebar_footer`. So a sidebar indicator is possible in the TUI (spec 9, option 1/2).
- A plugin module is either `server` or `tui`, not both (`tui?: never`).
- opencode v2.0.0 is `@opencode/cli@2.0.0`, see DECISIONS.md D1.

## Still open
opencode desktop (builds are downloadable from opencode.ai/files/bin/<version>/; how to launch, drive and inspect them is open), mock provider and "big pickle" setup, GitLab 16.0 to latest field
differences, OAuth loopback and device flow, `glab` token storage, `/personal_access_tokens/self`, runner registration per GitLab version, desktop plugin loading, event names for session idle/busy.
