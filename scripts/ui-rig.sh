#!/usr/bin/env bash
# Starts Xvfb + openbox + GNOME Terminal (under its own D-Bus session) running a command, for TUI screenshots.
# usage: scripts/ui-rig.sh start <display-number> <workdir> -- <command...>   |  scripts/ui-rig.sh shot <display-number> <out.png>  |  scripts/ui-rig.sh stop <display-number>
set -euo pipefail
cmd=${1:?}; D=${2:?}
export DISPLAY=:$D LANG=C.UTF-8 LC_ALL=C.UTF-8
case "$cmd" in
  start)
    wd=$3; shift 4
    Xvfb :$D -screen 0 1400x900x24 >/tmp/xvfb-$D.log 2>&1 & echo $! > /tmp/xvfb-$D.pid
    for i in $(seq 1 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done
    openbox >/tmp/openbox-$D.log 2>&1 & echo $! > /tmp/openbox-$D.pid
    ( cd "$wd" && dbus-run-session -- /usr/bin/python3.12 /usr/bin/gnome-terminal --wait --geometry=170x48 -- "$@" >/tmp/gterm-$D.log 2>&1 ) & echo $! > /tmp/gterm-$D.pid
    ;;
  shot) import -window root "$3" ;;
  type) shift 2; xdotool type --delay 40 "$*" ;;
  key) shift 2; xdotool key "$@" ;;
  stop) for f in gterm openbox xvfb; do [ -f /tmp/$f-$D.pid ] && kill "$(cat /tmp/$f-$D.pid)" 2>/dev/null || true; done; pkill -f "Xvfb :$D" || true ;;
esac
