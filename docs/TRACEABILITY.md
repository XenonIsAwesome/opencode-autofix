# Traceability: spec section to tests

`scripts/check-traceability.ts` fails CI when a numbered section of `docs/SPEC.md` has no entry here or names a file that does not exist.
Sections that are process or documentation requirements are covered by a script or a manual check, named in the entry.

| Section | Title | Tests |
| --- | --- | --- |
| 1 | Read this first | scripts/check-traceability.ts (SPEC.md is in the repo); docs/DECISIONS.md |
| 2 | Scope | test/e2e/autofix.e2e.test.ts (v1 behaviors), test/unit/controller.test.ts |
| 3 | Autofix behavior | test/unit/detect.test.ts, test/unit/controller.test.ts, test/unit/core.test.ts, test/unit/view.test.ts, test/e2e/autofix.e2e.test.ts, test/unit/duplicates.test.ts, test/unit/filters.test.ts, test/gitlab/notes.int.test.ts |
| 4 | Architecture | test/unit/controller.test.ts (core runs with a fake host and a fake provider) |
| 5 | MR detection | test/unit/core.test.ts, test/unit/infra.test.ts, test/gitlab/provider.int.test.ts, test/e2e-real/real.e2e.test.ts |
| 6 | Authentication | test/unit/infra.test.ts, test/unit/auth.test.ts, test/unit/gitlab.test.ts, test/unit/tls-restart.test.ts (private CA), test/gitlab/oauth.int.test.ts, test/gitlab/glab.int.test.ts |
| 7 | Polling | test/unit/core.test.ts, test/unit/infra.test.ts, test/unit/controller.test.ts, test/unit/tls-restart.test.ts (restart catch-up), test/e2e/resilience.e2e.test.ts (429 Retry-After, outage and recovery) |
| 8 | Delivering events to the agent | test/unit/detect.test.ts, test/e2e/autofix.e2e.test.ts, test/e2e-real/real.e2e.test.ts, test/unit/duplicates.test.ts, test/e2e/notifications.e2e.test.ts, test/e2e/notifications-tui.e2e.test.ts |
| 9 | User experience | test/e2e/autofix.e2e.test.ts (commands); test/unit/tui-section.test.tsx and test/unit/ui-model.test.ts (sidebar section); TUI (src/tui.tsx) and desktop panel (src/gui.tsx) verified by screenshots on 2.0.0 and 2.4.3 (docs/img, docs/RESEARCH.md); desktop panel needs opencode 2.4+ and the package folder install (docs/DECISIONS.md D6), test/unit/filters.test.ts (commands, tools), test/unit/native.test.ts (2.6.7 desktop panel and settings), test/e2e/notifications-tui.e2e.test.ts |
| 10 | Config, state and robustness | test/unit/infra.test.ts, test/unit/filters.test.ts, test/unit/duplicates.test.ts |
| 11 | Compatibility and future-proofing | test/e2e/autofix.e2e.test.ts (2.0.0 and 2.4.3), scripts/canary.sh, .github/workflows/canary.yml, test/e2e/notifications.e2e.test.ts (2.6.7) |
| 12 | Packaging and distribution | scripts/release-build.sh, test/e2e/install.e2e.test.ts, test/unit/workflows.test.ts, .github/workflows/release.yml (workflows not yet run on GitHub) |
| 13 | Test plan | scripts/check-traceability.ts, test/versions.json |
| 14 | Build process | docs/DECISIONS.md, git history |
| 15 | Spec verification | The audit was run twice by a subagent; its reports and the follow-up fixes are in the git history and docs/DECISIONS.md (D13). Not a test: the gaps it found are covered by the tests named in rows 3, 6, 7, 12 and 13 |
| 16 | Research list and definition of done | docs/RESEARCH.md, docs/COMPATIBILITY.md, docs/TEST-REPORT.md |
