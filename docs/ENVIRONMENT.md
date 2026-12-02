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
