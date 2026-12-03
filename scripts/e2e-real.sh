#!/usr/bin/env bash
# Whole product against REAL parts: one real GitLab CE container + runner + real opencode + scripted mock model (spec section 13).
# usage: scripts/e2e-real.sh <gitlab version e.g. 16.0.10> <path to the opencode binary> [port]
set -euo pipefail
V=${1:?gitlab version}; BIN=${2:?opencode binary}; PORT=${3:-8930}; NAME=gl-e2e-${V//./}
cd "$(dirname "$0")/.."
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
# Docker Hub rate-limits pulls (429): retry with a pause.
for i in 1 2 3 4 5 6; do docker pull -q "gitlab/gitlab-ce:${V}-ce.0" >/dev/null 2>&1 && break; echo "pull attempt $i failed, waiting"; sleep 180; done
scripts/gitlab-up.sh "$V" "$PORT" "$NAME"
mkdir -p test-results
GITLAB_URL=http://127.0.0.1:$PORT GITLAB_CONTAINER=$NAME GITLAB_VERSION=$V OPENCODE_BIN=$BIN \
  bun test test/e2e-real --reporter=junit --reporter-outfile="test-results/e2e-real-gitlab-$V-$(basename "$(dirname "$(dirname "$(dirname "$BIN")")")").xml"
