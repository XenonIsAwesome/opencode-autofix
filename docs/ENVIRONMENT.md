# Environment check (spec section 13, step 0)

Checked 2026-12-02 in the cloud build container.

| Item | Result |
| --- | --- |
| Docker | Client present; daemon not running at start. `dockerd` starts as root and `docker pull hello-world` works. GitLab CE tag listing on Docker Hub reachable. Privileged containers not yet tested. |
| RAM / CPU / disk | 15 GB RAM, 4 CPUs, ~61 GB free disk |
| Node / bun | node 22.23.5, bun present |
| Xvfb | installed |
| xdotool, gnome-terminal, a window manager, dbus-launch, glab, actionlint | not installed (apt-get update works; installability not yet verified) |
| npm registry | reachable |
| opencode.ai (incl. /zen models endpoint) | reachable (HTTP 200) |
| github.com releases | HTTP 403 from the proxy. Not needed: desktop builds are served from opencode.ai (next row). |
| opencode desktop builds | Reachable. `https://opencode.ai/files/bin/<version>/opencode-desktop-linux-amd64.deb` returns 200 for 2.0.0, 2.1.0, 2.2.0, 2.3.0, 2.4.0, 2.4.3 (about 258 MB). AppImage and rpm variants are linked from https://opencode.ai/desktop. 1.19.6 has no desktop build (404). Not yet downloaded or launched. |
| opencode v2.0.0 | exists as `@opencode/cli@2.0.0` (53 stable versions up to 2.4.3), see DECISIONS.md D1 |

## Updates during the build
- Docker: `dockerd` works when started manually in the container; GitLab CE images run (about 5.5 GB each; Docker Hub answers 429 on bursts of pulls, so `scripts/gitlab-int.sh` retries). RAM 15 GB is enough for two GitLab instances at once (puma single-process config).
- UI tools installed with apt: xvfb, xdotool, openbox, dbus-x11, gnome-terminal, imagemagick, xterm. GNOME Terminal needs `/usr/bin/python3.12` (the default python3 is 3.13 and the `gi` binding is for 3.12) and `LANG=C.UTF-8`; `scripts/ui-rig.sh` does both.
- Desktop (Electron) builds run under Xvfb with `--no-sandbox --disable-gpu` (`scripts/desktop-rig.sh`).
- `glab` 1.36.0 from apt, `actionlint` 1.7.7 from its GitHub release (downloadable through the proxy), `unshare -rn` works (used for the no-outside-network install test; `ip` is missing so loopback is raised with a small Python ioctl).
