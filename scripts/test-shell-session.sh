#!/bin/sh

set -eu

uuid=$1
shift

gnome-shell "$@" &
shell_pid=$!
monitor_pid=
scene_pid=

cleanup() {
    if [ -n "$scene_pid" ]; then
        kill "$scene_pid" 2>/dev/null || true
        wait "$scene_pid" 2>/dev/null || true
    fi
    if [ -n "$monitor_pid" ]; then
        kill "$monitor_pid" 2>/dev/null || true
        wait "$monitor_pid" 2>/dev/null || true
    fi
    kill "$shell_pid" 2>/dev/null || true
    wait "$shell_pid" 2>/dev/null || true
}

trap cleanup EXIT HUP INT TERM

gdbus wait --session --timeout 30 org.gnome.Shell

attempt=0
while ! gnome-extensions info "$uuid" >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 300 ]; then
        exit 1
    fi
    sleep 0.1
done

gnome-extensions enable "$uuid"
if [ "${BMS_BENCHMARK:-0}" = 1 ]; then
    python3 -u scripts/monitor-shell.py "$shell_pid" &
    monitor_pid=$!
    WAYLAND_DISPLAY="$BMS_DISPLAY" GDK_BACKEND=wayland python3 scripts/kawase-scene.py &
    scene_pid=$!
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.freedesktop.DBus.Properties.Set org.gnome.Shell OverviewActive '<false>'
fi
wait "$shell_pid"
