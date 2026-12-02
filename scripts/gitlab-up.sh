#!/usr/bin/env bash
# Starts one real GitLab CE container and waits until its web UI answers. usage: scripts/gitlab-up.sh <version> <port> <name>
set -euo pipefail
V=${1:?}; PORT=${2:?}; NAME=${3:?}
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" -p $PORT:$PORT --shm-size 256m -e GITLAB_ROOT_PASSWORD='Autofix-Test-pw-123' \
  -e GITLAB_OMNIBUS_CONFIG="external_url \"http://127.0.0.1:$PORT\"; puma[\"worker_processes\"]=0; sidekiq[\"concurrency\"]=5; prometheus_monitoring[\"enable\"]=false" "gitlab/gitlab-ce:${V}-ce.0" >/dev/null
for i in $(seq 1 120); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/users/sign_in)" = 200 ] && { echo up; exit 0; }; sleep 10; done
echo "GitLab did not come up" >&2; exit 1
