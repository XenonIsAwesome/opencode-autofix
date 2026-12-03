#!/usr/bin/env bash
# Runs the provider integration tests against ONE real GitLab CE version, then tears the container down.
# usage: scripts/gitlab-int.sh <version e.g. 16.0.10> [port]
set -euo pipefail
V=${1:?version}; PORT=${2:-8929}; NAME=gl-${V//./}
cd "$(dirname "$0")/.."
docker rm -f "$NAME" >/dev/null 2>&1 || true
# Docker Hub rate-limits pulls (429): retry with a pause.
for i in 1 2 3 4 5 6; do docker pull -q "gitlab/gitlab-ce:${V}-ce.0" >/dev/null 2>&1 && break; echo "pull attempt $i failed, waiting"; sleep 180; done
docker run -d --name "$NAME" -p $PORT:$PORT --shm-size 256m \
  -e GITLAB_ROOT_PASSWORD='Autofix-Test-pw-123' \
  -e GITLAB_OMNIBUS_CONFIG="external_url \"http://127.0.0.1:$PORT\"; puma[\"worker_processes\"]=0; sidekiq[\"concurrency\"]=5; prometheus_monitoring[\"enable\"]=false" \
  "gitlab/gitlab-ce:${V}-ce.0" >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 120); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/users/sign_in)" = 200 ] && break; sleep 10
done
GITLAB_URL=http://127.0.0.1:$PORT GITLAB_CONTAINER=$NAME GITLAB_VERSION=$V bun test test/gitlab
