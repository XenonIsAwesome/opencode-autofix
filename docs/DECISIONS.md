# Decisions

## D1. opencode v2 lives under a different npm name (2026-12-02)
The spec's floor, opencode v2.0.0, exists as `@opencode/cli` (bin `opencode`, plus `opencode2`). Versions 2.0.0 to 2.4.3 are published (53 stable
versions); latest is 2.4.3. The old `opencode-ai` package is the 1.x line (latest 1.19.6) and the v2 snapshots there are not the release line.
Correction: an earlier draft of this file said v2.0.0 did not exist. That was wrong, caused by looking only at `opencode-ai`.
Decision: the matrix uses `@opencode/cli` 2.0.0, the newest 2.x, and enough 2.x versions between for API changes; plus `dev`/`beta` dist-tags as canaries.
`opencode-ai` 1.x is out of scope, as the spec says (v2.0.0+).

## D2. Peer range
Spec says `>=2.0.0` with no upper bound. Keep it. Plugin API types come from `@opencode/plugin` (latest 2.4.3), not `@opencode-ai/plugin`.

## D3 — npm install path is verified only up to the tarball
`opencode plugin add` accepts only registry/Git specifiers (a local `.tgz` path is rejected), so installing the package by name cannot be tested offline. The install test unpacks the tarball and loads its `dist/opencode-autofix.js`, and the bundle and offline zip are tested as shipped. A by-name install of the published package is **not run**; it needs the package to be published first.

## D4 — No desktop GUI plugin (SUPERSEDED by D6)
The desktop app shows slash-command results and agent messages, so the product works there. A GUI plugin (`@opencode/plugin/gui`) exists only after 2.0.0, its API is marked experimental, and a version-split UI would double the compatibility surface. Notices addressed only to the user are therefore visible as toasts in the TUI but not in desktop. Revisit when the GUI API is stable on the oldest supported version.

## D5 — Real-LLM behavior is not tested
All end-to-end runs use a scripted mock model (deterministic, free, offline). They prove delivery, tool use, comments, loop safety and state handling, not the quality of a real agent's fixes.

## D6 — Sidebar MR section; desktop GUI plugin added (supersedes D4)
Requested by the user: a sidebar section with MR state icon, title, `+adds -dels`, `#iid`, a three-dot menu (Open on GitLab, Copy Link, Auto-Fix checkbox) and a CI indicator. Layout, as finally requested: branch icon on the left, title with `+adds -dels #iid` below it, horizontal dots on the right of the title with the CI circle below them.
- **Transport:** a plain-JSON-schema RPC (`src/rpc.ts`) registered by the server plugin (`ctx.rpc.register`) and called by the TUI and GUI halves (`ctx.client.rpc`), plus a pushed `changed` event. No runtime import of the opencode plugin package is needed, so the server bundle stays dependency-free.
- **Desktop:** `./gui-experimental` (CommonJS, built with Vite and the Solid compiler) registers a pinned side `Panel` named "Merge request". Desktop loads GUI bundles from its own server with the GLOBAL config, so the plugin must be listed in the global `opencode.json` `plugins`, not only a project config (verified by experiment). Requires opencode 2.4+; on 2.0.0 the server and TUI halves work and the desktop shows no panel.
- **TUI:** a `sidebar.content` slot (`ctx.ui.slot`). The menu is a dialog select (`[x] Auto-Fix`); Open uses xdg-open/open/start; Copy uses OSC 52, which some terminals ignore (a toast says so).
- **CI states:** unknown (hollow gray: no pipeline, canceled, skipped), running (blue, breathing), stuck (yellow: a job flagged stuck, or pending for more than 10 minutes), running with a failed non-`allow_failure` job (red, breathing), failed (red), passed (green). "Stuck" has no GitLab API flag on every version, so the 10-minute rule is a decision, not a spec fact.
- **Display-only polling:** with Autofix off the section still needs data, so a session whose UI called `summary` in the last 2 minutes is polled for display (no events queued, nothing persisted). Extra API calls: job list only while a pipeline is active, diff stats only when the head commit changes (counted from `+`/`-` diff lines, so it can differ slightly from GitLab's own numbers on huge or collapsed diffs).
- **Limits:** a merged/closed MR is shown only while the session keeps its MR; a fresh session on an already merged branch shows "No open merge request". Breathing is a 0.7 s color toggle in the TUI and a CSS animation on desktop.

## D7 — Spec gaps closed in this round
Failure counters and "needs you" persist across restarts; the per-branch toggle is restored on attach; a branch switch is followed (re-detect, that branch's toggle); `/autofix on` and `/autofix` start the login flow when unauthenticated. Still open: shared poller per MR, ETag and `RateLimit-*` use, in-flight HTTP abort on `off`, multi-MR match listing, native toggle UI.

## D8 — The git tag is the source of truth for the version
`package.json` and `src/version.ts` hold the placeholder `0.0.0-dev`; nothing is edited to release. `scripts/version.sh` resolves the version (`RELEASE_VERSION` from the release workflow, else the tag on HEAD, else `0.0.0-dev.<commits>.g<sha>` for untagged builds) and refuses anything that is not semver. `scripts/set-version.sh` stamps it into `package.json` and `src/version.ts` at build time (not committed), so the npm tarball, the bundle name, the offline zip, the INSTALL file and `opencode-autofix version` all carry the tag's version. To release: `git tag v1.2.3 && git push origin v1.2.3` (a hyphen suffix such as `v1.2.3-rc.1` makes a pre-release).

## D9 — SSH remotes are mapped by default
Supersedes the "never guess for ssh" rule. An ssh/scp remote with no `hosts` entry is assumed to serve the web UI at `https://<ssh host>` (port dropped; `ssh.`/`altssh.gitlab.com` become `gitlab.com`). A wrong guess ends as "project not found" with a hint to add `hosts` + `sshAliases`, never as a silent failure. A configured `baseUrl`/`sshAliases` entry always wins.

## D10 — Workflow hardening from the PR review
Installs fail on lockfile drift (`--frozen-lockfile` alone). The opencode CLI used by e2e and release `verify` is installed with `npm ci` from committed per-version lockfiles in `ci/opencode/<version>/` (integrity hashes pinned; the package `@opencode/cli` is published from the opencode repository, maintainer thdxr). To test another version, add a folder with `npm install --package-lock-only` and a matrix entry. Release: top-level `contents: read`, `contents: write` only on `publish`; the tag filter is the shell glob `v[0-9]*.[0-9]*.[0-9]*` (a cheap pre-filter, it also matches `v1.2.3x`; `scripts/version.sh` is the real semver validator and fails the build early); a manual run is always a dry run (the unused `dry_run` input was removed). Release notes come from the CHANGELOG heading `## <version>` (exact string, e.g. `## 1.2.3`), otherwise generated notes. `ci` runs on pushes to `main` and on pull requests only; `gitlab-matrix` runs on pull requests and `main` pushes that touch provider code, weekly, and on demand.

## D11 — Release guards (second review round)
**Currently disabled at the owner request:** the `build` step that required the tagged commit to be an ancestor of `origin/main` is commented out in `release.yml` (the full-history checkout stays). Restore it when the owner asks; until then a tag on any commit can publish a release. `publish` verifies `SHA256SUMS`, requires exactly one tgz/bundle/zip carrying the tag's version, and is re-runnable: an existing release gets its assets uploaded with `--clobber` instead of failing. `gitlab-matrix` cancels superseded runs of the same PR only. The `paths` list stays duplicated between its `push` and `pull_request` triggers (a unit test keeps them equal) rather than using YAML anchors, which could not be verified here. The canary step sets `shell: bash` explicitly so `pipefail` cannot be lost.

## D12 — The CI indicator follows the MR's pipeline
The indicator used the pipeline whose `sha` equals the MR head commit. Merge-request and merged-results pipelines run on another commit, so they were never matched and the indicator showed unknown. It now uses `mrPipeline()`: the pipeline GitLab names as the MR's current one (`head_pipeline.id`, else `pipeline.id`), else the newest pipeline listed for the MR. The agent follows the same pipeline (owner decision): `buildEvents` no longer requires `pipeline.sha === head sha`, and a queued `pipeline-failed` event is stale once the MR has a newer pipeline (different id) or its current pipeline passed, instead of when its sha differs from the head. A new commit starts a new MR pipeline, so an old failure still goes stale. Edge: between a push and the creation of its pipeline the old failed pipeline is still the MR's current one; its event is already handled, so nothing is re-sent.
