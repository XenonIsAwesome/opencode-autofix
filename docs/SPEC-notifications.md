# opencode-autofix: notification fixes and filters (OCAF-7, OCAF-8)

2026-12-26 · @Xenon

## 1. Read this first

This spec covers two tasks in the existing `opencode-autofix` repository: **OCAF-7** (notification spam and resends) and **OCAF-8** (filtering what reaches the agent, with a settings panel). Do both on **one branch**, `ocaf-7-8-notifications`, with **one pull request**.

**First action:** save this document as `docs/SPEC-notifications.md` and commit it. It is at https://claude.ai/artifact/2mtm2ovFUz1GS3enXvqMZJ. If a decision changes during the build, update the file in the repository.

**Then read** `docs/SPEC.md`, `docs/DECISIONS.md` and `docs/CONFIG.md`. Everything there still applies unless this spec changes it. Where this spec changes behavior, also update `docs/SPEC.md` (sections 3, 8, 9 and 10 at least) so the two never contradict each other, and keep the traceability check passing.

**Working rules**

- Work independently in the cloud session. Ask only if a decision is critical and not covered here; otherwise choose, and record it in `docs/DECISIONS.md`.
- After every TUI or desktop UI change, show the user a screenshot and say what it shows.

## 2. Scope

**In scope**

- Fix the three symptoms the user saw: identical copies of an event at once, old comment threads coming back, and repeated `autofix:` messages (threads, pipeline passed, pipeline failed, notices).
- Filters by username, event type, bot accounts and comment text.
- Settings for filters and resending on both desktop and TUI, plus commands and agent tools.
- An offline test build.

**Out of scope:** GitHub support (OCAF-1), the CI trigger change (OCAF-6), allow lists, per-MR filter rules, a “muted” badge in comment lists, tagging or publishing a release, updating kaneo.

## 3. OCAF-7: stop the spam and resends

### 3.1 Likely causes

These come from reading the code and the user’s local log. **None has been reproduced.** Before fixing, write a failing test for each one you can confirm, find any others, and record the real root causes in `docs/DECISIONS.md`.

1. **Several plugin instances in one process.** The log shows many `starting` lines within milliseconds. Each `createPlugin().setup` has its own `Controller`, subscribes to events and attaches sessions. `Lock.acquire` compares only the process ID, so every instance in one process gets the lock.
2. **Lost handled IDs.** Each instance writes its own `handled` list over the shared per-MR file. Inside one instance, `tick` also reads the MR state, awaits GitLab calls, then writes that old copy back, which can undo what `flush` saved meanwhile.
3. **Unstable comment identity.** The event ID is `note:<noteId>:<updatedAt>`, so anything that changes `updated_at` (an edit, and possibly resolving or a diff position move; verify on real GitLab) sends the thread again.
4. **False approval changes.** `getChangeRequest` leaves `approved: false` when the approvals call fails (the log has 429 errors), which can produce “approval removed” and then “approved”.

### 3.2 Requirements

- **D1.** Each event reaches the agent **exactly once** per MR: across plugin instances in one process, across opencode processes, and across restarts.
- **D2.** At most one session and one instance watches a given MR at a time. The session where autofix was most recently switched on for it wins. Restoring a session or activity in another session must never take the MR over.
- **D3.** Saved handled IDs are merged, never overwritten with an older copy, under concurrent writers.
- **D4.** A thread is sent again when it gets a comment the plugin has not handled and that does not carry the plugin’s marker. Track comments by note ID. Edits, resolving, line moves after a push, and a deleted latest comment do not resend by default.
- **D5.** The resend rule is configurable with two switches, both **off** by default:
  - `resend.onReopen`: a resolved thread that is unresolved is sent again.
  - `resend.onEdit`: a thread is sent again when the text of one of its comments changes. Compare the text (a hash), never `updated_at`.
- **D6.** A comment edited while its event is still waiting is delivered once, with the newest text.
- **D7.** Pipeline passed and pipeline failed are delivered at most once per pipeline ID and result.
- **D8.** A failed approvals read means “unknown”: no approval notice, and the saved value is kept.
- **D9.** Every `[autofix]` notice and toast (login expired, needs you, delivery failed, restore failed, saved MR dropped, MR merged or closed, agent added another project’s MR) appears **once per cause**, across instances and restarts. It may appear again only after the cause cleared and came back. A command typed by the user still answers every time, exactly once.
- **D10.** Upgrading from 0.0.8-test resends nothing: old `note:<id>:<updatedAt>` entries count as handled for that note ID, and existing toggles and added MRs are kept.

## 4. OCAF-8: filters

### 4.1 What muting means

A muted event is **not delivered to the agent and does not wake it**. The sidebar, CI indicator, comment counts, comment list and review window show everything as before.

- **F1.** A muted event is marked handled. Removing a rule later does **not** replay it; only later events are delivered. A later comment in a previously muted thread is judged by the rules in force then.
- **F2.** A muted CI failure does not count toward the attempt cap.
- **F3.** `autofix_mr_status` still lists muted threads, marked `muted: true`, and its description tells the agent not to act on them unless the user asks.
- **F4.** “MR merged or closed” handling cannot be muted.

### 4.2 Rule types

Nothing is muted by default.

| Rule | Matches | Details |
| --- | --- | --- |
| User | Threads by that username | Mute list only; case-insensitive |
| Event type | `ci-failed`, `ci-passed`, `comments`, `conflicts`, `approvals` | Each can be muted separately |
| All bots | Threads by bot accounts | One switch; see 4.4 |
| Text | Threads whose first comment contains the phrase | Case-insensitive substring. `/pattern/` is a regular expression, also case-insensitive |

- **F5.** User, bot and text rules judge a thread by **who started it** (its first non-system comment) and by that comment’s text. A muted author’s whole thread stays muted, people’s replies included. A muted user replying in someone else’s thread does not mute it.
- **F6.** An invalid regular expression is reported in `/autofix status` and the panel, and ignored. Limit pattern length and matched text length so a bad pattern cannot hang opencode.

### 4.3 Where rules live

- **F7.** Three sources, combined as a union: rules made in the app (plugin state, global), the global config file, and the project’s `.opencode/opencode-autofix.json`. The current config merge replaces arrays, so filters need their own union.
- **F8.** The panel and commands edit only app rules. Config-file rules are listed read-only with their source.
- **F9.** Proposed config shape (document it in `docs/CONFIG.md`):

```json
{
  "filters": { "users": [], "events": [], "bots": false, "text": [] },
  "resend": { "onReopen": false, "onEdit": false }
}
```

- **F10.** For the resend switches, a value set in the app wins over the config files, as `defaultEnabled` does today. Changes apply without a restart, in every running instance.

### 4.4 Detecting bots

1. For each distinct comment author, call `GET /users/:id` once, cache the answer, and use its `bot` field.
2. If the call fails or has no such field, match the username against GitLab’s token bot names: `project_<id>_bot…` and `group_<id>_bot…`, including the older numbered form. Do not cache a failure permanently.

A tool that posts with a normal user’s token looks like a person; the user mutes it by username. Verify on real GitLab how project tokens, group tokens and service accounts are reported, and document it.

### 4.5 Settings panel

- **F11.** Desktop: an Auto-Fix section on the existing settings page with every rule type, both resend switches, recent comment authors (tagged bot or person, mute in one click), and a Muted view reached from that section: one list of what is muted, each entry with an unmute button and what it recently muted under it. The merge request panel has a gear button that opens the section. A desktop without `SettingsPage` keeps the commands.
- **F12.** TUI: a “Filters” entry in the sidebar dots menu that opens a dialog with the same options. Its Muted panel is the same single list; `ctrl+d` unmutes the selected line (choosing a line asks first, for an opencode without dialog key actions). *(Replaced by the “Auto-Fix settings” dialog, see docs/DECISIONS.md D17.)*
- **F13.** Commands, working without any panel: `/autofix filter` (list rules with IDs), `/autofix mute user <name>`, `/autofix mute event <type>`, `/autofix mute bots`, `/autofix mute text <phrase or /pattern/>`, `/autofix unmute <id>`, and `/autofix resend reopen|edit on|off`.
- **F14.** A newer UI with an older server plugin, or the reverse, must not break the panel; it hides what is not available.

### 4.6 Seeing what was muted

- **F15.** Keep the last 50 muted events (time, MR, event type, author, matching rule), saved across restarts. `/autofix status` shows the count and the latest 5; the Muted panel shows them under the rule that caught them (what a removed rule had caught is not listed there). No badge elsewhere.

### 4.7 Agent access

- **F16.** New tools: `autofix_list_filters`, `autofix_add_filter`, `autofix_remove_filter`.
- **F17.** The agent may add rules of any type, and may remove **only rules it added**. It can never change or remove the user’s or the config files’ rules, or the resend switches. Enforce this in code, not in the tool description.
- **F18.** Every agent change shows the user a notice with the rule and the command that undoes it, and is logged. The panel marks agent rules. The user can remove any app rule.

## 5. Constraints

- Same platforms and versions as `docs/SPEC.md`: GitLab 16.0 and newer, opencode v2.0.0 and newer, TUI and desktop.
- The user also works without internet: no new runtime downloads, no network calls except to the configured GitLab, and the offline bundle stays self-contained.
- Keep the existing layering: the core has no opencode or GitLab types; per-GitLab details stay in the provider; host API use stays in the adapter.

## 6. Testing

- **Unit tests** for every D and F requirement, including a negative case for each filter.
- **Duplicate tests:** two or more plugin instances sharing one state directory and event stream; two processes; a restart in the middle; a slow GitLab response racing a delivery.
- **Real GitLab** (oldest and newest in `test/versions.json`): what edit, resolve, unresolve and a push do to discussion notes; the bot field for each account kind.
- **End to end** with real opencode on both surfaces and the mock model, with several project directories open at once: each event arrives once; a muted bot comment does not wake the agent; a person’s comment does.
- **Upgrade test:** start from a 0.0.8-test state directory and confirm nothing is resent.
- `scripts/ci.sh` passes. Report anything you could not run as not run, with the reason.

**opencode 2.6.7 matrix job.** Add a matrix verification job against opencode `2.6.7` in GitHub Actions:

- Add `2.6.7` to `test/versions.json`, with its committed lockfile in `ci/opencode/2.6.7/`.
- The job installs the built artifacts into a clean opencode 2.6.7, checks that the plugin loads and `/autofix status` answers, and runs the end-to-end scenarios above on both surfaces.
- It must run on this pull request and pass. If 2.6.7 changed a plugin API, fix the plugin and record it in `docs/COMPATIBILITY.md`. A surface that cannot be run is reported as not run, with the reason.

## 7. Delivery

- Update `README.md`, `docs/CONFIG.md`, `docs/COMPATIBILITY.md`, `docs/TRACEABILITY.md` and `CHANGELOG.md` (under Unreleased).
- Build the **offline test bundle** as version `0.2.0-test` with the repository’s release build script, and give the user the files with their `SHA256SUMS`. The user installs both the server and GUI package and the TUI plugin from it, so both must be included.
- Do not push a tag or create a release.

## 8. Acceptance criteria

- [ ] With several projects open, one new comment or pipeline result produces one message in one session.
- [ ] Editing, resolving or pushing does not resend a thread with the default settings; a new reply does.
- [ ] Restarting opencode replays no event and repeats no notice.
- [ ] Each rule type mutes what 4.2 says, and the panel and comment counts are unchanged.
- [ ] Rules can be managed from desktop, TUI and commands.
- [ ] The agent cannot remove a user’s rule, and every agent change is announced.
- [ ] The 0.2.0-test offline bundle installs and loads.
- [ ] The opencode 2.6.7 matrix job passes on the pull request.

## 9. Assumptions

Changed by the owner while this was being built: the desktop settings are their own Settings section (not on the General page) with a gear button to it; muted things have their own panel with unmuting there, as one list (F11, F12, F15); porting the desktop UI to opencode 2.6.7’s new plugin format is a separate, backwards-compatible pull request.

### Assumptions as first written

These were not discussed with the user. Follow them, and list any you had to change.

- F3 (muted threads stay visible to the agent’s status tool) and F4 (merged or closed cannot be muted).
- D2’s rule for which session wins.
- Muting an event type applies to all watched MRs.
- Approval notices have no author, so only the event type rule applies to them; the same holds for CI and conflict events.
- The limit of 50 muted events, and the command names in F13.
- The changelog entry stays under Unreleased. v0.1.0 was never released; do not release it.

## 10. Completion and verification

When you believe you are done:

1. **Open a pull request.** Push `ocaf-7-8-notifications` and open a PR on the repository’s host. Mention OCAF-7 and OCAF-8.
2. **Turn on autofix** for that PR, so failing CI and the user’s comments reach you. If it cannot be enabled, say so in the final report.
3. **Start a verification sub-agent** and give it only this: “opencode-autofix is an opencode plugin that watches GitLab merge requests and sends CI results and review comments to the agent. Verify the implementation against the spec at `docs/SPEC-notifications.md`.” No conversation, summary, reasoning or hints.
4. **The sub-agent** reads the whole spec, checks every requirement in the code and tests, and runs what it can. It changes no files. It returns a table of only the important requirements that are **missing** or **implemented differently**, with columns: requirement (with section), status, what it found. It leaves out trivia and deviations that are justified in the documentation and acceptable. If nothing important is wrong, the table is empty.
5. **Fix** everything in the table until the spec is met 100%, and push to the same PR.
6. **Repeat** with a new sub-agent, again with minimal context, until the table is empty. If a gap cannot be closed, or a deviation is better, justify it in the documentation and list it in the final report. If the same item returns after three rounds, stop and tell the user.
7. **Final report:** the PR link, whether autofix is on, the number of verification rounds, justified deviations, the root causes found for OCAF-7, the test build files, and a reminder that the two kaneo tasks are still to be updated.
