# opencode-autofix

An [opencode](https://opencode.ai) plugin that watches the GitLab merge request of the branch you are on and hands the agent what needs fixing: failed CI jobs (with log tails), unresolved review threads, merge conflicts and MR state changes. The agent fixes, pushes, and replies through plugin-only tools. After three rounds on the same problem it stops and says it needs you.

- GitLab first (self-hosted 16.0+ included). Polling only: no webhooks, no inbound ports.
- Works in the opencode terminal UI and the desktop app, on opencode v2.0.0 and newer.
- Nothing is downloaded at run time. The offline bundle is one file with no dependencies.

## Quick start

1. **Install** (pick one):
   - Online: `opencode plugin add opencode-autofix` (not verified against public npm until the package is published there; see docs/DECISIONS.md D3; desktop 2.6.7 also needs `opencode-autofix-desktop`, [below](#desktop-267)), or download `opencode-autofix-<version>.bundle.js` from the releases page and copy it to `.opencode/plugins/opencode-autofix.js` in your project (or `~/.config/opencode/plugins/` for all projects).
   - Offline: see `INSTALL-OFFLINE.md` inside `opencode-autofix-<version>-offline.zip`.
2. **Log in** (once per GitLab host): `opencode-autofix login gitlab.example.com` and paste a personal access token with scope `api`, or use `glab auth login`, or OAuth. Details: [docs/AUTH.md](docs/AUTH.md).
3. **Toggle**: in an opencode session on a branch that has an open merge request, run `/autofix on`. `/autofix status` shows what it sees, `/autofix off` stops it.

Optional terminal-UI companion (shows notices as toasts): add the `tui` folder from the offline zip to `cli.json` `plugins`. See INSTALL-OFFLINE.md.

## Sidebar section
A "Merge request" section shows the MR of the current branch: state icon (open green, merged purple, closed red), title, `+additions -deletions`, `#iid`, a CI circle (gray hollow = unknown, blue breathing = running, yellow = stuck, red breathing = running with a failed required job, red = failed, green = passed) and a `...` menu with **Open on GitLab**, **Copy Link** and an **Auto-Fix** checkbox.
- Terminal UI: automatic in the session sidebar (`docs/img/sidebar-tui.png`).
- Desktop app (opencode 2.6.7+): see [Desktop 2.6.7](#desktop-267) below.
- Desktop app (opencode 2.4): a pinned side-panel tab. List the package in the **global** `opencode.json` `plugins`; see docs/DECISIONS.md D6.
  - Where it is: open a session, then the side panel (the panel icon at the top right of the session header, next to the task counter). The "Merge request" tab is pinned there. It only shows inside a session, and only when the project's branch has an open merge request.
  - **The single-file install has no desktop panel.** Copying `opencode-autofix-<version>.bundle.js` into `plugins/` loads only the server half (commands, notices, the agent loop), which is why `autofix:` messages appear but there is no "Merge request" tab. For the panel, load the whole package from a folder: `npm run build` in a checkout (or unpack the `package/` folder from the offline zip, or the release `.tgz`), then add that folder's absolute path to the global `plugins` list, and **remove** the single-file copy (loading both makes the second one fail as a duplicate):
    ```json
    { "plugins": ["/absolute/path/to/opencode-autofix"] }
    ```
  - If you see no tab: the package must be in the **global** `~/.config/opencode/opencode.json` `plugins` (the desktop ignores project-only plugins for GUI panels), desktop must be 2.4 or newer, and the app must be restarted after editing the config.

### Desktop 2.6.7

This app is native and has its own plugin format, so its UI is a second package, `opencode-autofix-desktop`. List both in the **global** `~/.config/opencode/opencode.json`, at the same version:

```json
{ "plugins": ["opencode-autofix", "opencode-autofix-desktop"] }
```

(Both names work once the two packages are published to npm; see docs/DECISIONS.md D16.) Without npm, list the package folder and the desktop folder inside it by absolute path:

```json
{ "plugins": ["/absolute/path/to/opencode-autofix", "/absolute/path/to/opencode-autofix/dist/opencode-autofix-desktop"] }
```

Then quit and reopen the app, and click **Enable** when it asks about "Auto-Fix" (it asks for one thing: calling this plugin on the server; the question can take half a minute). In a session, open the side panel and choose **Merge request**; settings are under **Settings → Auto-Fix**. The log still calls the main package's `.cjs` bundle legacy: older desktops use it.

Desktop 2.4.x needs only `opencode-autofix`. If the second name is listed there too (a config shared between machines), 2.4.4 logs "Plugin entrypoint not found" for it and the panel still works.

## Commands

`/autofix [on [iid]|off [iid]|status|default on|off|poll|resume|mr <iid>|add <iid|group/project!iid|address>|remove <iid|group/project!iid>|filter|mute user|event|bots|text …|unmute <id>|resend reopen|edit on|off|login|logout|auth status]`

- **Autofix on by default**: `/autofix default on` (or **Turn on for new branches** in the Auto-Fix settings of the terminal or desktop UI; `autofix.defaultEnabled` in the config) makes every branch you have not chosen for start with autofix on. A branch you turned off stays off.
- **Merge requests of other projects**: `/autofix add group/project!12` (or paste the web address, or use "+ add merge request" in the TUI sidebar / "Add merge request" in the desktop panel) adds a merge request of any project on the same GitLab host to the view; "Stop watching" in the dots menu or `/autofix remove group/project!12` drops it. The agent itself can only add its own project's merge requests unless you list more under `watch.allowedProjects` ([Configuration](docs/CONFIG.md)).

## Muting notifications

Mute what you do not want the agent to be woken for: an event type, all bots, one user, or a text or `/pattern/`. The sidebar, CI indicator and comments still show everything.

- Terminal UI: **Auto-Fix settings**, from the command palette, `/autofix-settings`, or **Settings...** in the sidebar's `···` menu. The **Notifications** tab chooses what wakes the agent; the **Muted** tab lists muted people and phrases with what each last caught (`a` adds a person, `t` a text, `ctrl+d` unmutes the selected one).
- Desktop: **Settings → Auto-Fix** (the gear button in the merge request panel opens it), with the same two tabs and an **Undo** after unmuting.
- Anywhere: `/autofix mute user renovate-bot`, `/autofix mute event ci-passed`, `/autofix mute bots`, `/autofix mute text coverage report`, `/autofix filter`, `/autofix unmute <id>`.

A comment thread is sent to the agent once, and again only for a new reply. `/autofix resend reopen|edit on` sends it again when it is reopened or edited. Config keys are in [Configuration](docs/CONFIG.md).

## What the agent can do

Only through the plugin's own tools: `autofix_mr_status`, `autofix_job_log`, `autofix_reply`, `autofix_resolve_thread`, `autofix_comment` (each takes an optional `mr` for a merge request added to the session: its number, or `group/project!number` when it is in another project), `autofix_enable` / `autofix_disable` (turn autofix on or off when the user asks, for all merge requests of the conversation or one), `autofix_list_filters` / `autofix_add_filter` / `autofix_remove_filter` (it can remove only rules it added, and you are told of every change), and `autofix_add_mr` / `autofix_remove_mr` to watch other merge requests in the same conversation. Every comment it writes carries a hidden marker so the plugin never reacts to its own words.

## More

[Configuration](docs/CONFIG.md) · [Authentication](docs/AUTH.md) · [Compatibility](docs/COMPATIBILITY.md) · [Decisions](docs/DECISIONS.md) · [Research notes](docs/RESEARCH.md) · [Spec](docs/SPEC.md)

MIT licensed.
