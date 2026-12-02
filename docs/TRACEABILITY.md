# Traceability: spec section to tests

`scripts/check-traceability.ts` fails CI when a numbered section of `docs/SPEC.md` has no entry here or names a file that does not exist.
Sections that are process or documentation requirements are covered by a script or a manual check, named in the entry.

| Section | Title | Tests |
| --- | --- | --- |
| 1 | Read this first | scripts/check-traceability.ts (SPEC.md is in the repo); docs/DECISIONS.md |
| 2 | Scope | test/e2e/autofix.e2e.test.ts (v1 behaviors), test/unit/controller.test.ts |
| 3 | Autofix behavior | test/unit/detect.test.ts, test/unit/controller.test.ts, test/unit/core.test.ts, test/e2e/autofix.e2e.test.ts |
| 4 | Architecture | test/unit/controller.test.ts (core runs with a fake host and a fake provider) |
| 5 | MR detection | test/unit/core.test.ts, test/unit/infra.test.ts, test/gitlab/provider.int.test.ts |
| 6 | Authentication | test/unit/infra.test.ts, test/unit/auth.test.ts, test/unit/gitlab.test.ts |
| 7 | Polling | test/unit/core.test.ts, test/unit/infra.test.ts, test/unit/controller.test.ts |
| 8 | Delivering events to the agent | test/unit/detect.test.ts, test/e2e/autofix.e2e.test.ts |
| 9 | User experience | test/e2e/autofix.e2e.test.ts (commands), PARTIAL: no TUI/desktop UI yet |
| 10 | Config, state and robustness | test/unit/infra.test.ts |
| 11 | Compatibility and future-proofing | test/e2e/autofix.e2e.test.ts (2.0.0 and 2.4.3) |
| 12 | Packaging and distribution | scripts/ci.sh (PARTIAL: bundle builds; release workflow not written) |
| 13 | Test plan | scripts/check-traceability.ts, test/versions.json |
| 14 | Build process | docs/DECISIONS.md, git history |
| 15 | Spec verification | NOT DONE |
| 16 | Research list and definition of done | docs/RESEARCH.md (PARTIAL) |
