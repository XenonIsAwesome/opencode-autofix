#!/usr/bin/env bash
# Smoke tests against the newest stable and the newest pre-release/dev opencode (spec section 8).
# Reads dist-tags from npm: "latest" = newest stable; canary tags come from test/versions.json (e.g. dev, beta).
set -uo pipefail
cd "$(dirname "$0")/.."
bun run build
TAGS=$(node -p "['latest',...require('./test/versions.json').opencode.canary].join(' ')")
PKG=$(node -p "require('./test/versions.json').opencode.package")
WORK=$(mktemp -d); fail=0
for tag in $TAGS; do
  echo "=== $PKG@$tag"
  d="$WORK/$tag"; mkdir -p "$d"
  ( cd "$d" && npm init -y >/dev/null && npm install "$PKG@$tag" >/dev/null 2>"$d/npm.err" ) || { echo "not installable: $(tail -1 "$d/npm.err") (skipped, not a failure of the plugin)"; continue; }
  echo "resolved $(node -p "require('$d/node_modules/$PKG/package.json').version")"
  OPENCODE_BIN="$d/node_modules/.bin/opencode" bun test test/e2e/autofix || fail=1
done
exit $fail
