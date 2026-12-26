#!/usr/bin/env bash
# Builds every release artifact into release/ from one source tree. Used locally and by release.yml.
set -euo pipefail
cd "$(dirname "$0")/.."
# The version is stamped into package.json and src/version.ts for the build. When both were clean before, put them back at the end,
# so a local build does not leave a dirty working tree (CI checkouts are throwaway either way).
if git diff --quiet -- package.json src/version.ts 2>/dev/null; then trap 'git checkout -q -- package.json src/version.ts 2>/dev/null || true' EXIT; fi
VERSION=$(scripts/set-version.sh)   # from the git tag (or RELEASE_VERSION); stamps package.json and src/version.ts
OUT=release
rm -rf "$OUT" dist && mkdir -p "$OUT/stage"
bun run build
grep -q "VERSION = \"$VERSION\"" dist/opencode-autofix.js || { echo "built bundle does not carry version $VERSION" >&2; exit 1; }
# npm package
npm pack --pack-destination "$OUT" >/dev/null
# the desktop UI of opencode 2.6.7+, published as its own package (scripts/build-native.ts)
npm pack ./dist/opencode-autofix-desktop --pack-destination "$OUT" >/dev/null
# single-file bundle (zero runtime dependencies: assert no bare imports remain)
cp dist/opencode-autofix.js "$OUT/opencode-autofix-$VERSION.bundle.js"
node -e '
const {builtinModules}=require("module");const src=require("fs").readFileSync(process.argv[1],"utf8");
const bad=[...src.matchAll(/^\s*(?:import|export)\b[^;\n]*?from\s*["\x27]([^"\x27]+)["\x27]/gm)].map(m=>m[1]).filter(m=>!(m.startsWith("node:")||builtinModules.includes(m)));
if(bad.length){console.error("bundle has non-builtin imports: "+[...new Set(bad)].join(", "));process.exit(1)}' "$OUT/opencode-autofix-$VERSION.bundle.js"
# offline zip
S="$OUT/stage/opencode-autofix-$VERSION-offline"
mkdir -p "$S/tui"
cp dist/opencode-autofix.js "$S/opencode-autofix.js"
cp dist/opencode-autofix-tui.js "$S/tui/tui.js"
mkdir -p "$S/package/dist"
cp dist/opencode-autofix.js dist/opencode-autofix-tui.js dist/gui-experimental.cjs "$S/package/dist/"
cp -r dist/opencode-autofix-desktop "$S/package/dist/"
cp package.json "$S/package/package.json"
cp LICENSE "$S/"
sed "s/@VERSION@/$VERSION/g" scripts/INSTALL-OFFLINE.md.in > "$S/INSTALL-OFFLINE.md"
( cd "$S" && find opencode-autofix.js tui/tui.js package/dist -type f | sort | xargs sha256sum > SHA256SUMS )
( cd "$OUT/stage" && zip -qr "../opencode-autofix-$VERSION-offline.zip" "opencode-autofix-$VERSION-offline" )
rm -rf "$OUT/stage"
( cd "$OUT" && sha256sum ./*.tgz ./*.bundle.js ./*.zip | sed 's# \./# #' > SHA256SUMS )
ls -la "$OUT"
