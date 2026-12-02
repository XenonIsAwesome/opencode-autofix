# Decisions

## D1. opencode v2 lives under a different npm name (2026-12-02)
The spec's floor, opencode v2.0.0, exists as `@opencode/cli` (bin `opencode`, plus `opencode2`). Versions 2.0.0 to 2.4.3 are published (53 stable
versions); latest is 2.4.3. The old `opencode-ai` package is the 1.x line (latest 1.19.6) and the v2 snapshots there are not the release line.
Correction: an earlier draft of this file said v2.0.0 did not exist. That was wrong, caused by looking only at `opencode-ai`.
Decision: the matrix uses `@opencode/cli` 2.0.0, the newest 2.x, and enough 2.x versions between for API changes; plus `dev`/`beta` dist-tags as canaries.
`opencode-ai` 1.x is out of scope, as the spec says (v2.0.0+).

## D2. Peer range
Spec says `>=2.0.0` with no upper bound. Keep it. Plugin API types come from `@opencode/plugin` (latest 2.4.3), not `@opencode-ai/plugin`.

## D3 — npm install path is verified only up to the tarball
`opencode plugin add` accepts only registry/Git specifiers (a local `.tgz` path is rejected), so installing the package by name cannot be tested offline. The install test unpacks the tarball and loads its `dist/opencode-autofix.js`, and the bundle and offline zip are tested as shipped. A by-name install of the published package is **not run**; it needs the package to be published first.
