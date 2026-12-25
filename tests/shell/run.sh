#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Run an automation script in a private headless GNOME Shell.
# usage: run.sh SCRIPT.js [EXTENSION_DIR]
#
# The Shell gets its own D-Bus session, runtime directory, settings and data
# directories, so nothing here can reach the running desktop.
set -eu

script=$(realpath "$1")
extension=${2:-}
root=$(mktemp -d "${TMPDIR:-/tmp}/satchel-shell.XXXXXX")
cleanup() {
    # Session services can still be writing while they shut down.
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        fusermount3 -u "$root/run/doc" 2>/dev/null || true
        rm -rf --one-file-system "$root" 2>/dev/null && return
        sleep 0.2
    done
    echo "run.sh: could not remove $root" >&2
}
trap cleanup EXIT INT TERM

mkdir -p "$root/config/glib-2.0/settings" "$root/data/gnome-shell/extensions" \
    "$root/cache" "$root/state" "$root/home"
mkdir -m 700 "$root/run"

enabled='@as []'
if [ -n "$extension" ]; then
    uuid=$(basename "$extension")
    cp -r "$extension" "$root/data/gnome-shell/extensions/$uuid"
    enabled="['$uuid']"
fi

cat > "$root/config/glib-2.0/settings/keyfile" <<EOF
[org/gnome/shell]
enabled-extensions=$enabled
welcome-dialog-last-shown-version='999'

[org/gnome/desktop/interface]
enable-animations=false
EOF

env -u DISPLAY -u WAYLAND_DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u GNOME_SETUP_DISPLAY \
    HOME="$root/home" \
    XDG_RUNTIME_DIR="$root/run" \
    XDG_CONFIG_HOME="$root/config" \
    XDG_DATA_HOME="$root/data" \
    XDG_CACHE_HOME="$root/cache" \
    XDG_STATE_HOME="$root/state" \
    GVFS_DISABLE_FUSE=1 \
    GSETTINGS_BACKEND=keyfile \
    SATCHEL_TEST_DIR="$(dirname "$script")" \
    SHELL_BACKGROUND_IMAGE=/usr/share/gnome-shell/perf-background.xml \
    MUTTER_WM_CLASS_FILTER="${SATCHEL_WM_CLASSES:-Gnome-shell-perf-helper}" \
    timeout --kill-after=5 "${SATCHEL_TEST_TIMEOUT:-60}" \
    dbus-run-session -- sh -c 'DBUS_SYSTEM_BUS_ADDRESS=$DBUS_SESSION_BUS_ADDRESS exec "$@"' sh \
        gnome-shell --headless --virtual-monitor 1280x720 \
        --wayland-display satchel-test --no-x11 --automation-script "$script"
