# Changelog

## Unreleased
- `/autofix add <iid|address>` and `/autofix remove <iid>` add or drop another merge request in the session, the same as the agent tools; `/autofix status` lists them.
- The CI indicator shows a check icon when the pipeline passed and a cross icon when it failed (a dot while running, stuck or unknown; ✓ and ✗ in the TUI). The checks panel uses the same colors: in progress is blue and breathing, passed green with the check icon, failed red with the cross icon, skipped hollow gray, allowed to fail hollow yellow.
- CI indicator details: click the CI circle (desktop: a "Checks" popover, TUI: a panel like the one the dots open) to see the failed jobs by name (click one to open it), the counts of the other jobs, and a button to the pipeline. The title of the merge request is a link to it (desktop and TUI). Desktop: right click anywhere on the merge request panel opens the context menu.
- Several merge requests per session: the agent can add merge requests to the conversation with `autofix_add_mr` (number or address) and drop them with `autofix_remove_mr`. Only merge requests of the session's own project can be added (the agent acts with the user's token, so it cannot be pointed at another project), and a number can be added once. Each is shown in the panel and watched like the branch's own (CI failures, review threads, conflicts reach the agent); the other `autofix_*` tools take an optional `mr` to act on one. They survive a restart; one that is merged or closed is dropped.
- The CI indicator shows the pipeline of the merge request (the forge head pipeline, else the newest MR pipeline), not the pipeline whose commit equals the branch head; merged-results and merge-request pipelines run on another commit and used to show as unknown. The agent follows the same pipeline: failures of the MR pipeline are delivered whichever commit it ran on, and a failure goes stale when the MR has a newer pipeline.
- CI hardening: frozen lockfile only, opencode CLI pinned by committed lockfiles, least-privilege release permissions, a coarser tag pre-filter (`v[0-9]*.[0-9]*.[0-9]*`; `scripts/version.sh` is the real semver check), exact CHANGELOG heading match (`## 1.2.3`), fewer duplicate runs; the canary fails when `latest` cannot be installed or nothing was tested; the sudo network-namespace fallback runs the command as the calling user.
- TUI: the sidebar dots open the menu on a single click (it opened on press and the release closed it again, so you had to hold).
- SSH remotes (scp-style and ssh://) work without configuration: the web host is assumed to be the ssh host (override with `hosts` + `sshAliases`). The sidebar shows why a project could not be found.
- The git tag is the source of truth for the version (`v1.2.3` tag builds version `1.2.3`); no version bump commit is needed.
- Sidebar MR section in the TUI and the desktop app: MR state icon, title, +adds/-dels, #iid, CI indicator (six states), context menu (Open on GitLab, Copy Link, Auto-Fix).
- Desktop GUI plugin (`./gui-experimental`, opencode 2.4+).
- Failure counters and the per-branch toggle survive a restart; branch switches are followed.

## 0.1.0
- First release: GitLab merge request watcher for opencode v2 (TUI and desktop), CI failure, review thread, conflict and state-change delivery, loop safety, PAT/glab/OAuth authentication, TUI toasts.
