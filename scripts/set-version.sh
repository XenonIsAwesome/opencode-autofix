#!/usr/bin/env bash
# Stamps a version into the build inputs (package.json and src/version.ts). Used by build scripts only; the stamped files are not committed.
# usage: scripts/set-version.sh [version]   (default: scripts/version.sh)
set -euo pipefail
cd "$(dirname "$0")/.."
V=${1:-$(scripts/version.sh)}
node -e '
const fs=require("fs");const v=process.argv[1];
const p=JSON.parse(fs.readFileSync("package.json","utf8"));p.version=v;fs.writeFileSync("package.json",JSON.stringify(p,null,2)+"\n");
fs.writeFileSync("src/version.ts",`export const VERSION = ${JSON.stringify(v)};\n`);' "$V"
echo "$V"
