# opencode-autofix — SPEC

Dec 2, 2026 · @Xenon

## 1. Read this first

`opencode-autofix` is an opencode plugin that watches the GitLab merge request (MR) of the current branch and hands CI results and review comments to the agent, which fixes, pushes and replies on its own. It is the opencode equivalent of Claude Code's autofix-pr: there you right-click the detected PR, tick autofix, and Claude is then notified of CI events and comments on the PR.

**First action:** save this document verbatim as `docs/SPEC.md` in the repository, as Markdown, and commit it. If a decision changes during the build, update that file. The verification step in section 15 reads it.

**Working rules**

- Work fully independently in the cloud environment. Do not wait for approval between milestones.
- Ask the user only when a decision is absolutely critical and this spec does not cover it. Otherwise take your own recommendation and record it with a reason in `docs/DECISIONS.md`.
- After every change to the TUI or desktop UI, show the user a screenshot and explain what it shows.
- "Must" is binding. "Should" is the default, and you may deviate with a reason in `docs/DECISIONS.md`.
- "Verify" marks a fact you must research in the opencode and GitLab docs or source, then record in `docs/RESEARCH.md`. This spec deliberately does not state those from memory.

**Goals**

- Behave like Claude Code's autofix-pr, for opencode.
- GitLab first, including self-hosted instances. GitHub comes later, so design for it but do not build it.
- Easy setup, with three ways to authenticate: an OAuth app, `glab`, or a personal access token.
- No webhooks. The plugin polls GitLab in the background.
- Full support in the opencode TUI and in opencode desktop, for every v2.0.0+ version, with future-proofing where possible.

## 2. Scope

v1 delivers GitLab autofix in the opencode TUI and desktop, tested against real self-hosted GitLab CE instances. Everything else below is out of scope.

**In scope for v1**

- GitLab.com and self-hosted GitLab (CE and EE), from 16.0 up.
- MR events: pipeline failed or passed, new comments and discussion threads, merge conflicts, and MR merged, closed or approved.
- Three auth methods (OAuth app with PKCE, `glab`, personal access token), auto-detected, plus a login wizard.
- Background polling, adaptive and rate-limit aware, with catch-up after a restart.
- Full autofix: the agent investigates, commits, pushes and replies without asking, within the session's normal tool permissions.
- An on/off toggle with a status indicator, in the TUI and in opencode desktop.
- Packaging as an npm package and as a self-contained single-file bundle for offline machines, plus GitHub Actions workflows for tests and for tagged releases.

**Non-goals for v1**

- GitHub support. Only the provider interface (section 4) must leave room for it.
- Webhooks of any kind, and any server component.
- Creating MRs, merging MRs, or approving them on the user's behalf.
- Windows and macOS test coverage. Linux is the test platform. Code should avoid needless platform assumptions, but do not spend effort on other platforms.
- Telemetry. The plugin must make no network calls other than to the configured GitLab host.

## 3. Autofix behavior

When autofix is on for an MR, each event below is turned into a message to the agent (section 8). The agent then acts like a developer who owns the MR: it diagnoses, fixes, pushes and replies, with no approval step beyond the session's normal tool permissions.

| Event | What the agent is told | What the agent does |
| --- | --- | --- |
| Pipeline failed (the MR's current pipeline: on the head commit, or on the merge ref for a merged-results pipeline) | Failed jobs with stage, name, URL and the tail of each job log (default last 200 lines, configurable) | Diagnoses, fixes, commits, pushes, posts a short summary comment |
| Pipeline passed | One-line notice with pipeline URL | Nothing required. Continues any pending comment work |
| New comment or unresolved thread from someone else | Author, file and line for diff threads, the whole thread text, the diff hunk | Changes code if asked, replies in the thread, resolves it when fixed. Answers questions without resolving |
| Merge conflict | Source and target branches, conflicting files if the API gives them | Rebases onto the target, resolves, pushes with `--force-with-lease`, posts a summary |
| MR merged or closed | Notice | Nothing. The plugin stops watching it and tells the user: the branch's own MR is switched off (the added MRs that are still open keep going), an added MR is dropped from the list |
| MR approved or approval removed | Notice | Nothing. Informational only |

**Once each (OCAF-7).** An event reaches one session once. Each project directory has its own plugin instance in one opencode process, so only the instance of a session's own directory watches for it, and a merge request is watched by one session: the one switched on most recently (restoring after a restart never takes it over). A review thread is delivered when it is new or has a new reply; editing, resolving, reopening and pushing do not resend it unless `resend.onReopen` or `resend.onEdit` is on. Approval notices are only made from a successful read of the approvals.

**Filters (OCAF-8).** Muted events are never delivered and do not wake the agent; the sidebar, counts and comment lists are unchanged, and `autofix_mr_status` marks muted threads. Rule types: event type, all bots, user and text (both judged by who started the thread and its first comment). "Merged or closed" cannot be muted, and a muted CI failure does not count toward the attempt cap. Details and requirements: `docs/SPEC-notifications.md`.

Pipelines for older commits are stale and must be ignored. Only the MR's current pipeline counts: one that ran on the head commit, or on the MR's merge ref (merged-results pipelines run on a merge commit, not the head). The pipeline GitLab names as the MR's `head_pipeline` wins when it qualifies, else the newest qualifying one. The CI indicator in the sidebar shows the same pipeline. Jobs with `allow_failure: true` do not make a pipeline failed, so they must not trigger a fix on their own.

**Git rules**

- Make new commits and push normally. Never amend or rewrite commits that are already pushed.
- The only force-push allowed is `--force-with-lease` after a rebase that fixes a merge conflict.
- Never push to the target branch, and never push to a protected branch.
- Never skip hooks (`--no-verify`) and never change git config.

**Reply rules**

- Reply in each thread the agent handled. Resolve the thread when the change fixes it. Leave it open when the agent only answered a question.
- Post one short summary comment on the MR per fix round: what failed, what changed, the commit.
- The agent posts only through the plugin's own tools (section 8), never with a token of its own. The plugin appends a hidden marker, `<!-- opencode-autofix -->`, to every comment it posts.

**Loop safety**

- Comments with the marker are ignored as inputs. Other comments by the authenticated user are normal input and count as instructions, since the user may comment from the GitLab web UI.
- Count consecutive failed fix rounds per failure fingerprint (the sorted set of failed job names plus a hash of each job's normalized last log lines). After 3 (configurable), stop acting on that failure, set the status to "needs you", and notify the user in the TUI or desktop and with one MR comment.
- Reset the counter when a pipeline passes, when the fingerprint changes, or when the user explicitly resumes.
- At most one event batch is in flight per session. Events that arrive during a turn wait (section 8).

## 4. Architecture

The plugin is a core that holds all behavior, with a thin adapter on each side. GitHub support later then means writing one provider, and a new opencode release means touching one adapter.

&#91;embedded content: plugin architecture · adapter, core, provider\]

Opencode talks only to the host adapter, which turns whatever the host offers into the core's own small interface. The core watches MRs, polls, queues events until the session is idle, and exposes the agent tools. It reaches a forge only through the provider interface, and credentials come from the authentication module.

**Rules**

- The core must not import opencode packages or GitLab-specific types. Tests can then run the core with a fake host and a fake provider.
- The provider interface covers: find the project from a remote URL, find the MR for a branch, read MR state, list pipelines, jobs and job logs, list discussions, post a comment or reply, and resolve a thread. It also reports capability flags, so a missing feature on an old GitLab version degrades instead of failing.
- Per-version GitLab differences live inside the GitLab provider only, behind the same interface.
- A GitHub provider is not built in v1, but nothing in the core may assume GitLab terms such as MR, IID or discussion. Use neutral names (change request, number, thread) at the interface and map them in the provider.

## 5. MR detection

The plugin finds the MR for each session's current branch and keeps looking until one exists. Detection works per session directory and supports git worktrees, forks and self-hosted URLs. Verify which opencode API gives the session's working directory, and record it.

1. **Git context.** Resolve the repository root, the current branch and the remotes with `git -C <dir>`. Linked worktrees have their own HEAD, so they work without special handling. A detached HEAD means no MR.
2. **Remote.** Use the branch's configured upstream remote, else `origin`, else the only remote. Parse HTTPS, `ssh://` (with port) and scp-style URLs, nested groups, and instances served under a sub-path such as `https://host/gitlab/`.
3. **Host mapping.** Map the remote host to the GitLab base URL. When the SSH host or port differs from the web host, the user declares an alias in the config file (section 10). An SSH remote with no host entry is assumed to be served at `https://<ssh host>` (port dropped); the assumption is shown in `/autofix status` as `host:` and the login output, and when the project is then not found the message says which web address was tried and how to set `hosts.<host>.baseUrl`. A configured `baseUrl` or `sshAliases` entry always wins.
4. **Project.** Resolve the URL-encoded project path through the API and read its ID and `forked_from_project`.
5. **Find the MR.** List open MRs by `source_branch` in the project itself. If the project is a fork, also list MRs in the upstream project and keep those whose source project is the fork. This is how fork MRs are found.
6. **Several matches.** Take the most recently updated open MR and show its IID in the status. `/autofix mr <iid>` pins a different one.
7. **No match.** Show "no MR" and re-check every 60 seconds while the session is open. If the user already switched autofix on, it starts by itself the moment the MR appears.
8. **Branch changes.** Re-run detection when the branch changes. Detect it cheaply on each poll tick, or by watching `.git/HEAD` if that is robust across worktrees.

The on/off choice belongs to a session and a branch, not to an MR. A new branch starts with autofix off, and switching back restores the earlier choice.

## 6. Authentication

Setup must take one command at most. The plugin works out the GitLab host from the git remote, tries every credential source it knows, and only asks the user when none works. Credentials are kept per host.

**Auto-detect order for a host**

1. Explicit method and credential in the plugin config for that host.
2. Environment variables: `OPENCODE_AUTOFIX_GITLAB_TOKEN`, then `GITLAB_TOKEN`.
3. `glab`'s stored login for that host. Verify how to read it across glab versions, including keyring-backed storage and OAuth tokens that glab refreshes. Prefer asking the `glab` CLI over parsing its files.
4. OAuth credentials the plugin stored itself.

If none works, the status says "not authenticated" and points to the wizard.

| Method | The user does | The plugin does |
| --- | --- | --- |
| OAuth app | Registers a public (non-confidential) application on their instance with scope `api` and the plugin's redirect URI, then gives the plugin the client ID | Authorization-code flow with PKCE and a loopback redirect. Also the device flow where the instance supports it (verify from which GitLab version), for machines without a browser. Stores and refreshes tokens |
| glab | Nothing, if `glab auth login` was done | Reads the token through glab on demand and re-reads it after a 401 |
| Personal access token | Creates a token with scope `api` and pastes it. Project and group access tokens work too, and then comments show the bot user | Validates it, checks scope and expiry, stores it |

The OAuth details need research. Verify whether GitLab accepts a loopback redirect with a free port or needs a fixed one, and what the instance admin must allow. Write the answer into `docs/AUTH.md` together with a step-by-step guide for registering the app on a self-hosted instance. A built-in client ID for gitlab.com is optional: if one does not exist, leave a config constant for it and tell the user in the final report.

**Login wizard**

- `/autofix login [host]` detects the host, shows which methods already work, and offers OAuth, glab or token. It verifies the result with `GET /user` and checks the user can push and comment on the project.
- `/autofix auth status` shows host, method, user and token expiry. `/autofix logout [host]` removes stored credentials.
- The wizard must work in the TUI and in desktop (section 9). Where a desktop version cannot show an interactive dialog, it falls back to printing the steps and the URL to open.

**Security**

- Store tokens in opencode's own credential store if it has a plugin-accessible one (verify). Otherwise use a file under the XDG data directory with mode 0600 in a 0700 directory.
- Never log a token, and redact tokens in all log lines, errors and anything shown to the model. The model never receives a token: all GitLab calls go through the plugin.
- Honor `HTTPS_PROXY` and a custom CA bundle (`NODE_EXTRA_CA_CERTS` or a `caFile` setting), because self-hosted instances often use a private CA. Disabling TLS verification is allowed only as an explicit per-host setting and logs a warning every time.
- On a 401, refresh once, single-flight. If it still fails, set the status to "auth expired" and notify the user.

## 7. Polling

The plugin polls GitLab's REST API in the background. No webhook, no inbound port, no server. The poller must be gentle on a self-hosted instance and must survive restarts without missing or repeating events.

**What is polled per watched MR**

- The MR itself: state, head commit, conflict status, and the head pipeline. Verify which fields exist from 16.0 to latest (for example `detailed_merge_status` versus `merge_status`, and `head_pipeline` versus `pipeline`), and write a per-version compatibility table into `docs/RESEARCH.md`.
- The MR's pipelines and, for a failed one, its failed jobs and each job's log tail.
- The MR's discussions, paginated.
- Use the MR call as a cheap gate: skip the heavier calls when head commit, pipeline status and `updated_at` are unchanged. Verify that new comments really bump `updated_at` on every supported version. If they do not, always fetch discussions. Use conditional requests (`ETag`) if GitLab supports them on these endpoints.

**Cadence**

| State | Interval |
| --- | --- |
| A pipeline is pending or running | About 10 s |
| Two minutes after any event or push | About 10 s |
| Otherwise | About 60 s |
| No MR found yet | 60 s |
| After a 429 or 5xx, or when offline | Exponential backoff to 5 min. Honor `Retry-After` and rate-limit headers |

Add about 10% jitter. Never poll faster than every 5 s, whatever the config says. The min and max intervals are configurable.

**Sharing and locking**

- One merge request is watched by one session, in one opencode process: the one where autofix was most recently switched on for it. A claim file in the state directory names it, and a lock file with a heartbeat keeps a second process out; that one shows "watched by another opencode instance". Restoring after a restart never takes a merge request over.
- A merge request is identified by the host, the project it belongs to and its number.
- Stop polling when no session has autofix on, and when the MR is merged or closed.

**State and catch-up**

- Persist per MR: last seen head commit, handled event IDs, per thread the highest handled note ID and a hash of each handled note's text, thread resolved states, MR state, the failure counters from section 3, and the passed-pipeline and approval events that are waiting for the session.
- Each event gets a stable ID, for example `pipeline:<id>:<status>`, `conflict:<head_sha>`, `mr-state:<state>`. A thread is judged by its note IDs, not by time (`docs/SPEC-notifications.md` D4). An event is claimed before it is delivered and given back if delivery fails: it reaches the agent at most once, and a crash between the claim and the delivery loses it.
- When autofix is first switched on, treat the current state as events: a failed head pipeline, unresolved threads from others, and a conflict all count.
- After a restart or a long pause, compare current state with the stored state and deliver whatever is new and unhandled, coalesced into one message. Never replay events that were already handled.

## 8. Delivering events to the agent

Events are injected as messages into the session that enabled autofix, using opencode's plugin client or SDK. Verify the exact calls and event names on v2.0.0 and on the latest version, and record them in `docs/RESEARCH.md`.

**Queue and coalesce**

- If the session is busy, hold the events. Busy includes waiting on a permission prompt or a question. Deliver once the session is idle.
- Never touch the user's prompt box or draft text. Delivery is a separate message.
- Merge everything pending into one message, in this order: merge conflict, failed pipeline, comments and threads, notices.
- An event is claimed before it is delivered; if delivery fails it is given back and tried again.
- Drop events that went stale while waiting: a failed pipeline of an older commit, a thread a human already resolved, a failure followed by a passing pipeline.
- If the session was deleted or archived, switch autofix off for it.
- The message should be marked as automated and look distinct in the UI if opencode allows it (verify, for example a synthetic or ignored-by-default text part).

**Plugin tools**

The agent talks to GitLab only through tools the plugin registers, so no token ever reaches the model, and the marker is always added. Verify that plugins can register tools on v2.0.0. If a version cannot, fall back to a small bundled CLI that the agent runs through its shell tool and that talks to the plugin over a local socket, and document the fallback.

| Tool | Purpose |
| --- | --- |
| `autofix_mr_status` | Current MR, pipeline summary and unresolved threads |
| `autofix_job_log` | More of a job's log than the message contained |
| `autofix_reply` | Reply in a thread, with the marker |
| `autofix_resolve_thread` | Resolve a thread |
| `autofix_comment` | Post a top-level MR comment, with the marker |
| `autofix_add_mr` | Also watch another MR in this session (number, `group/project!number` or web address): by web address any project of the host; by number or `group/project!number` the same project, a fork's upstream, or a project the config allows (`watch.allowedProjects`); the user's `/autofix add` may add any project of the host. A merge request is identified by project and number; it is shown in the panel and its events reach the agent. The other tools then take an optional `mr` |
| `autofix_enable` | Turn autofix on when the user asks (the same as `/autofix on`): for all merge requests of the session, or for one with `mr`; does nothing for what is already on |
| `autofix_disable` | Turn autofix off when the user asks (the same as `/autofix off`): for all merge requests of the session, or for one with `mr` (the others keep going) |
| `autofix_remove_mr` | Stop watching an MR added with `autofix_add_mr` |
| `autofix_list_filters` | The notification filter rules |
| `autofix_add_filter` | Mute an event type, bots, a user or a text; the user is told, with the command that undoes it |
| `autofix_remove_filter` | Remove a rule the agent added; never the user's or a config file's |

**Trust model of `autofix_add_mr`.** The agent runs with the user's GitLab token, and what it reads (review comments, job logs) can be written by anyone who can comment on a merge request it watches, so an address or reference it passes is untrusted. What it may add: by `group/project!N` or a bare number, the session's own project, a fork's upstream and the projects in `watch.allowedProjects`; by web address, **any project of the forge's host** that the user's token can read (decision of the user, who wanted the agent to follow links), unless `watch.agentAddressAnyProject` is `false`, which limits addresses like references. The host and the project path are checked before the forge is asked anything about it, and a merge request on another host is always refused. The consequence of the open default is that a prompt-injected agent could start watching any readable project's merge request and would then receive its events and comments, and could reply, resolve and comment there; the opt-out switch is for setups where that is not acceptable. So that the widening is visible in the session, each time the agent adds a merge request by address from a project that is not the session's own, a fork's upstream or in `watch.allowedProjects`, the user gets a warning notice naming the project (and how to remove it or switch the behaviour off), and the same goes to the log. The user's own `/autofix add` is never limited.

If opencode can enable tools per session, expose them only while autofix is on. Otherwise they stay registered and return a clear error when autofix is off.

**Message template**

Templates live in one file, so they are easy to tune. The pipeline-failure message looks like this:

```text
[opencode-autofix] Pipeline #1234 failed on MR !56 (branch fix/login, head 1a2b3c4)
https://gitlab.example.com/group/proj/-/merge_requests/56

Failed jobs:
- test:unit (stage: test) https://gitlab.example.com/group/proj/-/jobs/789
  --- last 200 lines of the log ---
  ...

What to do:
1. Sync first: git fetch, and rebase or pull if the branch is behind its remote.
2. Find the cause, fix it, and run the relevant checks locally if practical.
3. Commit and push normally. Do not force-push.
4. Post a short summary with autofix_comment.
If the cause is unclear or the fix is outside this MR's scope, say so with autofix_comment instead of guessing.
```

Comment messages add the thread ID, file, line, diff hunk and the full thread, and tell the agent to reply with `autofix_reply` and resolve with `autofix_resolve_thread` only when the change fixes the point. A comment that is ambiguous gets a clarifying reply, not a guess.

## 9. User experience in the TUI and in desktop

Claude Code's model is: the app detects the PR, you toggle autofix on it. The plugin mirrors that. Every command and every state works in both the TUI and opencode desktop. The only allowed difference is how the toggle and the indicator are presented, and each such difference must be documented in `docs/COMPATIBILITY.md`.

**Toggle and indicator.** Verify what UI the plugin API offers on each surface and on each tested version: sidebar or header slots, status line, menus, dialogs, toasts. Then use the best available option, in this order:

1. A native UI element showing the detected MR (`!56`, title) and an autofix toggle next to it, the closest equivalent of Claude Code's right-click.
2. A status indicator in any available slot, plus a command to toggle.
3. Slash commands plus toast notifications on every state change, and `/autofix status` for the full picture.

Option 3 must always work, on every supported version, because it is the floor. If a surface supports a better option on newer versions, use it there and keep the lower option as the fallback on older ones.

**States.** The indicator and `/autofix status` use these states:

- Off, no MR, MR found (autofix off), watching, working (a batch is with the agent), needs you (attempt cap reached), not authenticated, auth expired, offline, watched by another opencode instance.
- Always show the MR IID, the pipeline status, and when polling last succeeded.

**Commands** (same names on every surface)

| Command | Does |
| --- | --- |
| `/autofix` | Toggles autofix for the current session and branch. Opens the wizard if not authenticated |
| `/autofix on`, `/autofix off` | Explicit toggle |
| `/autofix status` | Full status: MR, pipeline, state, last poll, attempts |
| `/autofix login [host]`, `/autofix logout [host]`, `/autofix auth status` | Authentication (section 6) |
| `/autofix mr <iid>` | Pin a different MR for this branch |
| `/autofix add <iid\|address>`, `/autofix remove <iid>` | Also watch another MR in this session (the same as the agent tool `autofix_add_mr`), or stop watching it |
| `/autofix resume` | Reset the attempt counter after "needs you" |
| `/autofix poll` | Poll now |
| `/autofix filter`, `/autofix mute user\|event\|bots\|text …`, `/autofix unmute <id>` | List, add and remove notification filters |
| `/autofix resend reopen\|edit on\|off` | Whether a reopened or edited thread is sent again |

**Auto-Fix settings.** The same on desktop (Settings → Auto-Fix, also the gear button in the merge request panel) and in the TUI (a dialog: command palette, `/autofix-settings`, "Settings..." in the merge request menu): **Turn on for new branches** above two tabs, **Notifications** (which events wake the agent, and when a thread is sent again) and **Muted** (all bots, and muted people and phrases with who added each and what it last caught; config-file rules are shown, locked). Changes apply at once and both read and write the same state through the server plugin.

**CI details and links.** Clicking the CI indicator shows the checks of the MR's pipeline: the failed jobs by name (each opens the job), the counts of the other jobs ("14 in progress, 3 passed, 2 skipped"; one row per non-empty bucket when nothing failed) and a button to the pipeline. Desktop shows a popover, the TUI a panel like the one the dots open. The MR title is a link to the MR, and on desktop a right click anywhere on the MR panel opens the same menu as the dots. When the agent added merge requests (`autofix_add_mr`), the sidebar shows one entry per merge request, the branch's own first.

**Notifications.** Show a toast, or the closest equivalent, when autofix is switched on or off, when it reaches "needs you", when authentication fails, when the MR is merged or closed, and when another session takes over.

**Evidence.** For every UI element, a screenshot from the real TUI and the real desktop app goes into the test evidence (section 13) and to the user (section 1).

## 10. Config, state and robustness

Zero config is the goal. Everything below is optional, except host aliases where the host cannot be inferred.

**Config.** One JSON file, read from the opencode config directory, with an optional project-level override in the repository's `.opencode/` directory. Also accept plugin options passed through opencode's own config if that is supported (verify). Validate with a schema and report errors in the status, never by crashing. Keys:

```json
{
  "hosts": {
    "gitlab.example.com": {
      "baseUrl": "https://gitlab.example.com",
      "sshAliases": ["git.example.internal:2222"],
      "auth": "oauth",
      "oauthClientId": "...",
      "caFile": "/etc/ssl/corp-ca.pem",
      "insecureSkipTlsVerify": false
    }
  },
  "polling": { "fastSeconds": 10, "idleSeconds": 60 },
  "autofix": { "maxAttempts": 3, "logTailLines": 200 },
  "filters": { "events": [], "bots": false, "users": [], "text": [] },
  "resend": { "onReopen": false, "onEdit": false }
}
```

This shows the intended shape. You may rename keys if you document them in `docs/CONFIG.md`, which must list every key, its default and its meaning.

**State.** Keep it in the XDG state directory under `opencode-autofix/`: one file per watched MR (section 7), the lock files, the per-session toggle choices, the delivery claims, the notices already shown, the filters made in the app, the last 50 muted events, recent comment authors, and a rotating log. Shared files are changed under a lock. State files never contain tokens. Credentials live where section 6 says.

**Robustness**

- The plugin must never crash or hang opencode. Catch and log every error, and surface it through the status.
- All network calls have timeouts and are cancelled when autofix is switched off or opencode exits.
- The plugin works fully offline from its own bundle: no CDN, no runtime download, no update check.
- Logging has levels. Debug logging is switched on by an environment variable and redacts secrets like every other log line.

## 11. Compatibility and future-proofing

The plugin must work on every opencode release from v2.0.0, in the TUI and in desktop, and should keep working on releases that do not exist yet. The peer range is `>=2.0.0` with no upper bound.

- **One adapter layer.** All use of opencode APIs (plugin hooks, client or SDK calls, event names, UI slots, tool registration, toasts, config access) sits behind a small host adapter. The core logic (providers, polling, state, event building) never imports opencode types directly.
- **Detect capabilities, not versions.** At startup, probe what the host offers and pick an implementation per capability, with the fallbacks from section 9. Read the version string only for diagnostics and as a last resort for a known bug, and record each such case in `docs/COMPATIBILITY.md`.
- **Documented APIs first.** Use undocumented internals only when there is no alternative. Isolate each use in the adapter, mark it, and cover it with a test, so a breaking release fails a test and not a user.
- **Visible degradation.** If a capability is missing, run in reduced mode and say so in `/autofix status`. Never fail silently.
- **Canary.** Provide `scripts/canary.sh` that runs the smoke tests against the latest stable and the newest pre-release or dev build of opencode, so breakage shows up early.
- **Compatibility matrix.** Generate `docs/COMPATIBILITY.md` from the real test runs: versions tested by surface (TUI, desktop) by feature, with pass, degraded or fail and the reason.

Verify how opencode v2 loads plugins, what the plugin API exposes on each surface, and how the desktop app relates to the TUI (for example whether both load the plugin in a shared server process). Record the answers in `docs/RESEARCH.md` before designing the adapter.

## 12. Packaging and distribution

The plugin is named `opencode-autofix` everywhere: npm package, repository, docs, config file name.

- **npm package.** Installable through opencode's normal plugin mechanism. Verify the exact install and loading path on v2.0.0 and on the latest version, and document both in the README.
- **Self-contained bundle.** One JavaScript file with zero runtime dependencies, built from the same source, for copying onto machines without internet access and dropping into opencode's plugin directory. The user's work often happens on a network without internet, so the bundle must not fetch anything, and the README explains the offline install step by step.
- **Both artifacts come from one build.** A release script produces the package and the bundle, and a test installs each into a clean opencode and checks that autofix loads. Provide a checksum file for the bundle.
- **Language and tooling.** TypeScript, unless the verified opencode plugin API requires otherwise. Choose the runtime and test tools yourself and record the choice in `docs/DECISIONS.md`.
- **Repository files.** README with quick start (install, login, toggle), `docs/SPEC.md`, `docs/AUTH.md`, `docs/CONFIG.md`, `docs/COMPATIBILITY.md`, `docs/RESEARCH.md`, `docs/DECISIONS.md`, and an `LICENSE` file (MIT unless the user says otherwise).
- **Publishing.** The release workflow below attaches both artifacts to a GitHub release. Publishing to npm is not part of it, so say in the final report how the user can add that.

**Release workflow.** `.github/workflows/release.yml` runs when a tag matching `v*` is pushed, and builds both kinds of output into one GitHub release.

| Asset | For | Contents |
| --- | --- | --- |
| `opencode-autofix-<version>.tgz` | Online installs | The npm package tarball |
| `opencode-autofix-<version>.bundle.js` | Offline installs | The single-file bundle with zero runtime dependencies |
| `opencode-autofix-<version>-offline.zip` | Offline installs | The bundle, `LICENSE`, `INSTALL-OFFLINE.md` with the step-by-step install, and the checksums |
| `SHA256SUMS` | Both | Checksums of every asset above |

- The git tag is the source of truth for the version: the workflow takes the tag minus the leading `v`, requires it to be semver, and stamps it into `package.json` and `src/version.ts` at build time (both hold the placeholder `0.0.0-dev` in git). It then checks that the built bundle carries that version. A tag with a hyphen suffix, such as `v1.2.0-rc.1`, makes a pre-release. The tag filter is the glob `v[0-9]*.[0-9]*.[0-9]*`.
- It runs the unit tests and the bundle smoke test before building anything.
- It builds with the same script you run locally, for example `scripts/release-build.sh`, so a local build and a release build are the same.
- A verification job installs each built artifact into a clean opencode with outside network access blocked, and checks that the plugin loads and that `/autofix status` answers. The release is created only if this passes.
- It creates the GitHub release for the tag with generated notes (from `CHANGELOG.md` if one exists, otherwise from commit messages) and uploads all assets.
- Permissions are `contents: write` and nothing else, and the only secret used is the built-in `GITHUB_TOKEN`. Pin third-party actions to a full commit SHA.
- A manual run with `dry_run` set builds and verifies everything and uploads the assets as workflow artifacts without creating a release, so the workflow can be tested without a tag. Add a test that exercises this path.

## 13. Test plan

Tests run for real: real self-hosted GitLab CE instances with a working runner, and the real opencode TUI and desktop app on a virtual display. A combination that cannot be run is reported as not run, with the reason. Never fake or assume a result.

**Tests are mandatory.** A feature is not done until its automated tests exist and pass.

- Every behavior in this spec has at least one automated test. Write the tests together with the code, not at the end.
- `docs/TRACEABILITY.md` maps each numbered spec section to the tests that cover it. A script checks that every section has an entry, and CI fails when one does not.
- A test may be skipped only with a documented reason. A flaky test gets fixed or quarantined with a reason in the report, never retried silently. The one exception is the real-model smoke tests described below.
- Each end-to-end scenario also has a negative check, for example the same steps with autofix switched off must not produce the agent's fix.

**Step 0: check the environment first.** The cloud environment may be empty, and it is not known whether it can run Docker. Before writing code, check: Docker (and whether privileged containers work), RAM (GitLab CE needs several GB), disk, outbound access to the registries and release downloads you need (Docker Hub, npm, opencode releases, opencode's free model service), and that you can install Xvfb, GNOME Terminal and a window manager. If something essential is missing, stop and tell the user exactly what, instead of reducing the tests silently.

**Layers**

1. Unit tests: remote URL parsing, host mapping, event ID and coalescing logic, the poll scheduler and backoff, state and catch-up, attempt counting, redaction.
2. Provider integration tests against real GitLab instances, for the whole GitLab matrix.
3. End-to-end tests with real opencode, for the opencode matrix, on both surfaces.

**Matrices**

| Axis | Coverage |
| --- | --- |
| GitLab CE (Docker, `gitlab/gitlab-ce`) | 16.0, 16.11, 17.0, 17.5, 17.11, the last minor of each later major, and the newest stable. Verify which tags exist. Run one instance at a time to save RAM and tear it down between runs |
| opencode | v2.0.0, the newest stable, and enough releases in between to cover each minor or each API change you found in research (at least 3 more). Each for the TUI and for desktop. Plus the newest pre-release or dev build as a canary |
| E2E GitLab pairing | End-to-end runs use the oldest and the newest GitLab. The full GitLab matrix runs at provider level |

Each GitLab instance gets a runner (shell or Docker executor, whatever works best; verify the runner registration flow that each GitLab version supports), a second user to write comments, a project with a `.gitlab-ci.yml` whose job result is controlled by a file in the repository, and a fork.

**Scenarios** (provider level on all GitLab versions, end-to-end on both surfaces)

- Install the npm package and, separately, the bundle. The plugin loads and the commands exist.
- Authenticate by PAT, by `glab`, and by OAuth with PKCE. The OAuth browser step is automated in the test. Cover the OAuth wizard in one TUI run and one desktop run, and the protocol on every GitLab version.
- MR detection: a plain branch, a worktree, a fork MR, nested groups, a self-hosted instance under a sub-path or non-default SSH port (host alias), no MR first and an MR created later.
- Toggle autofix on and see the indicator. Pipeline fails, the agent fixes and pushes, the pipeline passes. A failing pipeline for an older commit is ignored.
- A comment from the other user: the agent replies, and resolves when it fixed the point. A question gets a reply and no resolve. The agent's own marked comments cause no new event.
- A merge conflict is resolved by rebase and `--force-with-lease`.
- MR merged or closed: autofix switches off and a notice shows.
- A busy session queues events, then gets one coalesced message. Restarting opencode mid-way causes catch-up without replays.
- A failure that never gets fixed ends in "needs you" after 3 rounds. `/autofix resume` resets it.
- A revoked token gives "auth expired". GitLab down gives "offline" and recovers. A 429 gives a backoff that honors `Retry-After` (a stub proxy is fine for this one).
- A GitLab on HTTPS with a private CA works with `caFile`. The plugin makes no connection to any host other than GitLab (check with network capture or a deny-all egress rule).

**Models for the agent.** The full matrix uses a deterministic mock OpenAI-compatible server that follows scripts (for example: on a failed-pipeline message, edit the file, commit, push, call `autofix_comment`). A few real smoke tests use opencode's free "big pickle" model. Those assert only that the agent received the event and took a plausible action, and may be retried once, since the model is not deterministic. Verify how to point opencode at the mock provider.

**Running the TUI and desktop**

- Start a virtual display (Xvfb) with a window manager. Run the TUI inside GNOME Terminal (under its own D-Bus session) on that display. Drive it with `xdotool` or similar, and take screenshots of the display.
- Run opencode desktop on the same kind of display. Find a way to drive and inspect it (verify: remote debugging port, WebDriver, or `xdotool` plus screenshots). If a Linux desktop build is not available for some version, record that and do not fake it.
- Assertions must not rest on screenshots alone. Also check opencode's own state (session messages through its HTTP API or logs) and GitLab's state through the API.

**GitHub Actions.** All tests run in GitHub Actions on GitHub-hosted Ubuntu runners. The workflow files stay thin: each step calls a script in `scripts/` that also runs locally, so you run the same scripts in the cloud environment while building.

| Workflow | Runs when | What it does |
| --- | --- | --- |
| `ci.yml` | Pushes to `main` and every pull request | Install, lint, type check, unit tests, build, bundle smoke test, traceability check, actionlint |
| `gitlab-matrix.yml` | Pull requests touching source, nightly, manual | Provider integration tests, one job per GitLab CE version, with `fail-fast: false` |
| `e2e.yml` | Pull requests touching source, nightly, manual | End-to-end tests with real opencode. Pull requests run the oldest and newest opencode on both surfaces against the oldest and newest GitLab. Nightly and manual runs run the full matrix |
| `canary.yml` | Nightly, manual | Smoke tests against the newest stable and the newest pre-release or dev opencode. A failure opens or updates an issue |
| `release.yml` | A `v*` tag, manual dry run | Section 12 |

- Keep every version list in one file, for example `test/versions.json`. Local runs and all workflows read the same list, and the matrices are generated from it.
- Each GitLab instance runs in its own job, because it needs several GB of RAM. Verify the runner's CPU, RAM and disk. Add swap or reduce parallelism if needed, set job timeouts since GitLab takes minutes to boot, and cache images where that helps.
- End-to-end jobs start Xvfb and the window manager inside the job, and run GNOME Terminal under a D-Bus session. They upload `test-results/` on success and on failure.
- Every workflow writes a short result table to its job summary. The nightly full matrix uploads regenerated `docs/TEST-REPORT.md` and `docs/COMPATIBILITY.md` as workflow artifacts.
- No secrets are needed to run the tests. If the free model service cannot be reached from the runner, the real-model smoke tests are reported as not run, and they do not fail the build. The mock-model tests must always run.
- Lint every workflow with `actionlint`. The cloud environment may not be able to run GitHub Actions. In the final report, say which workflows ran on GitHub and which were only linted and run locally through their scripts. Never state that a workflow passed when it did not run.

**Evidence.** Save screenshots, logs and the raw results under `test-results/`, named by GitLab version, opencode version, surface and scenario. Generate `docs/TEST-REPORT.md` and `docs/COMPATIBILITY.md` from them, listing every combination as pass, degraded, fail or not run, with reasons.

## 14. Build process

Build in this order. It puts the riskiest unknowns first: what the opencode plugin API allows, and whether the test rig runs at all. Move on without waiting for approval, and commit in small steps.

1. **Setup and research.** Save this spec as `docs/SPEC.md`. Run the environment check from section 13. Research everything marked "verify" and write it to `docs/RESEARCH.md`. Exit: the questions about plugin hooks, UI slots, desktop, glab, OAuth and GitLab API differences are answered with sources.
2. **Test rig and hello plugin.** Build the Xvfb, GNOME Terminal, desktop and mock-LLM harness, and a minimal plugin that loads and adds `/autofix status` in the TUI and in desktop. Also add ci.yml with the unit tests now, so tests run from the first commit. Exit: screenshots from both surfaces, and the harness runs against v2.0.0 and the newest opencode.
3. **GitLab provider and authentication.** The provider interface, the GitLab implementation, PAT, glab, OAuth with PKCE, the wizard, token storage. Develop against the newest GitLab CE first, then widen. Exit: provider tests pass on that instance.
4. **Detection, polling and state.** Section 5 and section 7, including catch-up and locking. Exit: unit and integration tests pass, including a restart.
5. **Events, delivery and the autofix loop.** Event building, the queue, the plugin tools, the message templates, loop safety, with the mock LLM. Exit: the fail-fix-pass and comment-reply-resolve scenarios pass end to end on one opencode version.
6. **User experience.** Toggle, indicator, notifications and all commands on both surfaces, with the fallbacks. Exit: screenshots of every state on the TUI and desktop, shown to the user.
7. **Hardening and matrices.** Offline behavior, private CA, rate limits, "needs you", and then the full GitLab and opencode matrices, the canary, the packaging, all GitHub Actions workflows including the release workflow, the docs. Exit: `docs/TEST-REPORT.md` and `docs/COMPATIBILITY.md` are generated from real runs.
8. **Spec verification.** Section 15, then the final report to the user.

If a step uncovers something that contradicts this spec, prefer the intent stated in section 1, record the decision in `docs/DECISIONS.md`, and update `docs/SPEC.md` so the verifier reads the truth.

## 15. Spec verification

When the implementation and the tests are done, start a subagent with minimal context to look for gaps between `docs/SPEC.md` and what was built. Then report its findings to the user.

- Start it fresh. Give it only the repository path and the location of `docs/SPEC.md`. Do not pass your conversation, your summary, your decisions or your opinion of the result.
- It treats `docs/SPEC.md` as the only source of requirements. It reads the repository to see what exists, and it may read `docs/DECISIONS.md` to understand a deviation, but a deviation still counts as a gap unless the spec itself was updated to match.
- It must not trust `docs/TEST-REPORT.md`. It re-runs the fast tests, spot-checks claims against code and, where practical, runs commands, and it says what it could not check.
- It must not modify any file.
- Give the user the subagent's report as it came back, followed by your own short summary. Do not edit the findings or quietly fix the gaps first. Offer to fix them afterwards.

Prompt for the subagent (adapt the paths):

```text
You are verifying an implementation against its specification. Do not change any files.

1. Read docs/SPEC.md in the repository at <repo path>. Build a numbered checklist of every requirement in it: behaviors, commands, files, tests, limits, and the "must" and "should" statements.
2. Inspect the repository and, where practical, run the unit tests and commands. For each checklist item decide: Met, Partial, Missing or Deviates. Give evidence for each: file and line, or the command you ran and its output.
3. Do not rely on test reports or docs written by the implementer as proof. Use them only to find where to look.
4. List anything implemented that the spec does not mention.
5. List what you could not verify and why.

Report format: a table with columns Section, Requirement, Status, Evidence. Then the lists from steps 4 and 5. Put the Partial, Missing and Deviates items first and keep the report short enough for a person to read.
```

## 16. Research list and definition of done

**Research to record in `docs/RESEARCH.md`, with sources**

- **opencode plugins:** how v2.0.0 and the latest version load plugins and what they can do. Hooks, the client or SDK, event names for session idle and busy, registering tools and commands, UI slots, toasts, reading config, the session's working directory, and where a bundle file goes.
- **opencode desktop:** whether Linux builds exist for each tested version, how it relates to the TUI and the server, whether it loads the same plugins, and how to drive and inspect it in tests.
- **Test setup:** how to point opencode at a mock OpenAI-compatible provider, and how to use the free "big pickle" model.
- **GitLab:** the API fields and behavior from 16.0 to latest for MR state, conflicts, head pipeline, discussions, `updated_at` after new notes, ETag support, runner registration, and rate limits.
- **Authentication:** the OAuth loopback redirect rules and device-flow support by GitLab version, how `glab` stores tokens by version, and what `/personal_access_tokens/self` returns for project and group tokens.
- **Git:** reliable branch and worktree detection, and remote URL forms.

**Definition of done**

1. `docs/SPEC.md` is in the repository and matches the final implementation.
2. On a clean machine with no internet, the bundle installs by following the README. One login command and one toggle later, a failing pipeline is fixed and pushed by the agent, and a review comment gets a reply and a resolved thread. This works in the TUI and in desktop, on opencode v2.0.0 and on the newest version, against the oldest and the newest GitLab.
3. The full matrices ran, and all GitHub Actions workflows exist and pass actionlint. `docs/TEST-REPORT.md` and `docs/COMPATIBILITY.md` list every combination as pass, degraded, fail or not run, with reasons, and nothing was skipped silently.
4. No webhooks, and no network access except to the configured GitLab host, were verified.
5. The docs in section 12 exist, and the README quick start works as written.
6. The spec verification report (section 15) was delivered to the user.
7. The final message to the user states what was built, the matrix summary, known gaps and limits, and what only the user can do: publish the npm package, and register an OAuth app on gitlab.com if a built-in one is wanted.
