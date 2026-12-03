#!/usr/bin/env bash
# What ci.yml and the release build job run: install, lint, type check, unit tests, build, bundle smoke test, traceability check, actionlint (spec section 13).
set -euo pipefail
cd "$(dirname "$0")/.."
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun test test/unit
bun run build
bun run smoke
bun run traceability
scripts/actionlint.sh
