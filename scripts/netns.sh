#!/usr/bin/env bash
# Runs a command in a fresh network namespace that has only loopback: no outside network at all.
# usage: scripts/netns.sh <command...>
set -euo pipefail
exec unshare -rn python3 -c '
import fcntl, socket, struct, os, sys
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
ifr = struct.pack("16sH14s", b"lo", 0, b"")
flags = struct.unpack("16sH14s", fcntl.ioctl(s, 0x8913, ifr))[1]          # SIOCGIFFLAGS
fcntl.ioctl(s, 0x8914, struct.pack("16sH14s", b"lo", flags | 1, b""))      # SIOCSIFFLAGS: IFF_UP
os.execvp(sys.argv[1], sys.argv[1:])' "$@"
