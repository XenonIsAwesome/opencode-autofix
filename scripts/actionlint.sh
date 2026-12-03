#!/usr/bin/env bash
# Lints every workflow with actionlint (spec section 13). The binary is downloaded at a pinned version and verified against a pinned checksum.
set -euo pipefail
cd "$(dirname "$0")/.."
V=1.7.7
SHA=023070a287cd8cccd71515fedc843f1985bf96c436b7effaecce67290e7e0757  # actionlint_${V}_linux_amd64.tar.gz
DIR="${ACTIONLINT_CACHE:-$HOME/.cache/opencode-autofix}/actionlint-$V"
if [ ! -x "$DIR/actionlint" ]; then
  [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || { echo "actionlint.sh: only linux x86_64 is supported here; skipped" >&2; exit 0; }
  mkdir -p "$DIR"
  curl -fsSL -o "$DIR/al.tgz" "https://github.com/rhysd/actionlint/releases/download/v$V/actionlint_${V}_linux_amd64.tar.gz"
  echo "$SHA  $DIR/al.tgz" | sha256sum -c - >/dev/null || { echo "actionlint.sh: checksum mismatch" >&2; rm -f "$DIR/al.tgz"; exit 1; }
  tar -xzf "$DIR/al.tgz" -C "$DIR" actionlint && rm -f "$DIR/al.tgz"
fi
exec "$DIR/actionlint" .github/workflows/*.yml
