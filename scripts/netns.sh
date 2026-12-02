#!/usr/bin/env bash
# Runs a command in a fresh network namespace that has only loopback: no outside network at all.
# usage: scripts/netns.sh <command...>
# Uses an unprivileged user namespace when the kernel allows it. GitHub's ubuntu runners forbid that
# (AppArmor), so it falls back to passwordless sudo, which they have. The sudo path only needs root to create the
# namespace: the command itself is run as the calling user again (setpriv), so files it writes (test-results/, release/,
# temp dirs) keep the caller's ownership instead of ending up root-owned in the workspace.
set -euo pipefail
PY='
import fcntl, socket, struct, os, sys
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
ifr = struct.pack("16sH14s", b"lo", 0, b"")
flags = struct.unpack("16sH14s", fcntl.ioctl(s, 0x8913, ifr))[1]          # SIOCGIFFLAGS
fcntl.ioctl(s, 0x8914, struct.pack("16sH14s", b"lo", flags | 1, b""))      # SIOCSIFFLAGS: IFF_UP
os.execvp(sys.argv[1], sys.argv[1:])'
if unshare -rn true 2>/dev/null; then
  exec unshare -rn python3 -c "$PY" "$@"
elif sudo -n true 2>/dev/null; then
  exec sudo -n env "PATH=$PATH" "HOME=$HOME" unshare -n python3 -c "$PY" \
    setpriv "--reuid=$(id -u)" "--regid=$(id -g)" --init-groups "$@"
fi
echo "netns.sh: neither unprivileged user namespaces nor passwordless sudo are available" >&2
exit 1
