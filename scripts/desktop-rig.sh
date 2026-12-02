#!/usr/bin/env bash
# Runs the opencode desktop (Electron) app on a virtual display with an isolated profile, for screenshots and driving.
# usage: scripts/desktop-rig.sh start <display> <app-dir with ai.opencode*> <profile-home> [project-dir]
#        scripts/desktop-rig.sh shot <display> <out.png> | key|type <display> ... | stop <display>
set -euo pipefail
cmd=${1:?}; D=${2:?}
export DISPLAY=:$D
case "$cmd" in
  start)
    app=$3; home=$4; proj=${5:-}
    mkdir -p "$home"
    Xvfb :$D -screen 0 1400x900x24 >/tmp/dxvfb-$D.log 2>&1 & echo $! > /tmp/dxvfb-$D.pid
    for i in $(seq 1 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done
    openbox >/tmp/dopenbox-$D.log 2>&1 & echo $! > /tmp/dopenbox-$D.pid
    bin=$(find "$app" -maxdepth 1 -type f -name "ai.opencode*" -perm -u+x | head -1)
    ( cd "${proj:-$home}" && HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" XDG_STATE_HOME="$home/.local/state" XDG_CACHE_HOME="$home/.cache" LANG=C.UTF-8 \
      "$bin" --no-sandbox --disable-gpu --disable-dev-shm-usage ${proj:+"$proj"} >/tmp/desktop-$D.log 2>&1 ) & echo $! > /tmp/desktop-$D.pid
    ;;
  shot) import -window root "$3" ;;
  type) shift 2; xdotool type --delay 40 "$*" ;;
  key) shift 2; xdotool key "$@" ;;
  stop) for f in desktop dopenbox dxvfb; do [ -f /tmp/$f-$D.pid ] && kill "$(cat /tmp/$f-$D.pid)" 2>/dev/null || true; done; pkill -f "Xvfb :$D" || true; pkill -f ai.opencode || true ;;
esac
