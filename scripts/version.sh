#!/usr/bin/env bash
# Prints the version this build has. The git tag is the only source of truth:
#   RELEASE_VERSION (set by the release workflow from the tag, "v" stripped)  >  git tag on HEAD  >  "0.0.0-dev.<commits>.g<sha>" (untagged builds)
set -euo pipefail
cd "$(dirname "$0")/.."
semver='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
if [ -n "${RELEASE_VERSION:-}" ]; then v=${RELEASE_VERSION#v}
elif t=$(git describe --tags --exact-match --match 'v[0-9]*' 2>/dev/null); then v=${t#v}
else
  sha=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
  n=$(git rev-list --count HEAD 2>/dev/null || echo 0)
  v="0.0.0-dev.$n.g$sha"
fi
[[ $v =~ $semver ]] || { echo "version '$v' is not semver (expected X.Y.Z or X.Y.Z-suffix; tags look like v1.2.3)" >&2; exit 1; }
echo "$v"
