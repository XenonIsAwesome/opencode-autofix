#!/usr/bin/env bash
# Prints a JSON array for a workflow matrix, read from test/versions.json (the single list of versions).
# usage: scripts/matrix.sh opencode full|ends   |   scripts/matrix.sh gitlab | gitlab-e2e   (gitlab-e2e = the oldest and the newest GitLab, for end-to-end runs)
#   opencode full = every tested opencode version; ends = the oldest and the newest only (pull requests, release verify)
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:?}" in
  opencode) node -e 'const v=require("./test/versions.json").opencode.versions;console.log(JSON.stringify(process.argv[1]==="ends"?[v[0],v[v.length-1]]:v))' "${2:-full}" ;;
  gitlab-e2e) node -e 'console.log(JSON.stringify(require("./test/versions.json").gitlabE2E.map(s=>s.replace(/-ce\.0$/,""))))' ;;
  gitlab) node -e 'console.log(JSON.stringify(require("./test/versions.json").gitlab.map(s=>s.replace(/-ce\.0$/,""))))' ;;
  *) echo "usage: $0 opencode full|ends | gitlab | gitlab-e2e" >&2; exit 2 ;;
esac
