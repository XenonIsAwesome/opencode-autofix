#!/usr/bin/env bash
# Smoke tests against the newest stable and the newest pre-release/dev opencode (spec section 8).
# Reads dist-tags from npm: "latest" = newest stable; canary tags come from test/versions.json (e.g. dev, beta).
set -uo pipefail
cd "$(dirname "$0")/.."
bun run build
TAGS=$(node -p "['latest',...require('./test/versions.json').opencode.canary].join(' ')")
PKG=$(node -p "require('./test/versions.json').opencode.package")
WORK=$(mktemp -d); fail=0; tested=0
for tag in $TAGS; do
  echo "=== $PKG@$tag"
  d="$WORK/$tag"; mkdir -p "$d"
  ( cd "$d" && npm init -y >/dev/null && npm install "$PKG@$tag" >/dev/null 2>"$d/npm.err" ) || {
    # Only the optional canary tags (dev, beta, ...) may be missing. "latest" must install: a registry outage or a broken
    # package is a failure the nightly run has to show, not a silent skip.
    if [ "$tag" = latest ]; then echo "FAIL: $PKG@latest is not installable: $(tail -1 "$d/npm.err")"; fail=1; else echo "not installable: $(tail -1 "$d/npm.err") (optional tag, skipped)"; fi
    continue
  }
  tested=$((tested + 1))
  echo "resolved $(node -p "require('$d/node_modules/$PKG/package.json').version")"
  OPENCODE_BIN="$d/node_modules/.bin/opencode" bun test test/e2e/autofix || fail=1
done
# A run that tested nothing is not a pass.
[ "$tested" -gt 0 ] || { echo "FAIL: no opencode tag was tested"; fail=1; }
exit $fail
