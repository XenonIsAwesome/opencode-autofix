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
| github.com releases | HTTP 403 from the proxy; release asset host returns 404. opencode desktop Linux builds are most likely unobtainable here. |
| opencode v2.0.0 | does not exist on npm, see DECISIONS.md D1 |
