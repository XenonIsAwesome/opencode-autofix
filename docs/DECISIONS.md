# Decisions

## D1. opencode "v2.0.0" does not exist in the npm registry (2026-12-02)
The spec's compatibility floor is opencode v2.0.0. On 2026-12-02 `opencode-ai` on npm has stable `1.19.6` (dist-tag `latest`) and
only snapshot dist-tags for a v2 line (`tui-v2` = `0.0.0-tui-v2-202606261840`, `next`, `beta`, `dev`). No `2.x` version is published.
Decision: treat the oldest tested stable as the floor and test the `tui-v2` / `dev` builds as the "newer API" canary. The peer range stays
open-ended (`>=1.0.0` until a 2.x release exists; see D2). Recorded again in COMPATIBILITY.md as "not run: version does not exist".

## D2. Peer range
Spec says `>=2.0.0`. Since 2.0.0 is not installable, a `>=2.0.0` peer range would reject every real opencode. Use no hard peer range
and detect capabilities at runtime (spec section 11 already requires this).
