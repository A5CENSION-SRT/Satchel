#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Run an automation script in a private headless GNOME Shell.
# usage: run.sh SCRIPT.js [BUILD_DIR | FILE.zip]
# With BUILD_DIR or the .zip file of a release, Satchel is installed from there
# into the private Shell and enabled for scripts that ask for it with a line
# "// needs: extension".
#
# The Shell gets its own D-Bus session, runtime directory, settings and data
# directories, so nothing here can reach the running desktop.
# A line "// monitors: 1280x720 1920x1080" asks for other monitors, and so does
# SATCHEL_MONITORS.
set -eu

script=$(realpath "$1")
tests=$(dirname "$(realpath "$0")")
build=${2:-}
root=$(mktemp -d "${TMPDIR:-/tmp}/satchel-shell.XXXXXX")
cleanup() {
    # Some session services outlive the session. All of them name $root.
    pkill -KILL -f "$root/" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        fusermount3 -u "$root/run/doc" 2>/dev/null || true
        rm -rf --one-file-system "$root" 2>/dev/null && return
        sleep 0.2
    done
    echo "run.sh: could not remove $root" >&2
}
trap cleanup EXIT INT TERM

sizes=$(sed -n 's|^// monitors: ||p' "$script")
monitors=
for size in ${SATCHEL_MONITORS:-${sizes:-1280x720}}; do
    monitors="$monitors --virtual-monitor $size"
done

mkdir -p "$root/config/glib-2.0/settings" "$root/data/gnome-shell/extensions" \
    "$root/cache" "$root/state" "$root/home"
mkdir -m 700 "$root/run"
# Without this file the Shell first asks extensions.gnome.org for updates, and
# loads no extension before the answer.
touch "$root/data/gnome-shell/update-check-$(gnome-shell --version | sed 's/[^0-9]*\([0-9]*\).*/\1/')"

enabled='@as []'
if [ -n "$build" ] && grep -q '^// needs: extension$' "$script"; then
    uuid=satchel@a5cension-srt.github.io
    extension=$root/data/gnome-shell/extensions/$uuid
    if [ -f "$build" ]; then
        unzip -q "$build" -d "$extension"
        # As the Shell does with a download from extensions.gnome.org.
        glib-compile-schemas "$extension/schemas"
    else
        DESTDIR="$root/install" meson install -C "$build" --no-rebuild --quiet
        mv "$(find "$root/install" -type d -name "$uuid")" "$extension"
    fi
    enabled="['$uuid']"
fi

cat > "$root/config/glib-2.0/settings/keyfile" <<EOF
[org/gnome/shell]
enabled-extensions=$enabled
welcome-dialog-last-shown-version='999'

# The pointer starts in the corner that opens the overview.
[org/gnome/desktop/interface]
enable-hot-corners=false

# Its daemon would outlive the session, and scans the local network.
[org/gnome/system/wsdd]
display-mode='disabled'
EOF

# The Shell turns animations off where it has no graphics card, as on a server.
# The log is on disk, not in a pipe that a left-over service could keep open.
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
    SATCHEL_TEST_SCRIPT="$script" \
    SHELL_BACKGROUND_IMAGE=/usr/share/gnome-shell/perf-background.xml \
    MUTTER_WM_CLASS_FILTER="${SATCHEL_WM_CLASSES:-Gnome-shell-perf-helper}" \
    timeout --kill-after=5 "${SATCHEL_TEST_TIMEOUT:-120}" \
    dbus-run-session -- sh -c 'DBUS_SYSTEM_BUS_ADDRESS=$DBUS_SESSION_BUS_ADDRESS exec "$@"' sh \
        gnome-shell --headless --force-animations $monitors \
        --wayland-display satchel-test --no-x11 --automation-script "$tests/start.js" > "$root/log" 2>&1 || true

# The Shell exits cleanly even when a test failed, so go by its output.
cat "$root/log"
grep -q '^TEST done 0$' "$root/log" || exit 1
# Errors count as well, except those of GNOME: the Shell misses the login service
# here, and uses destroyed actors of its own while it shuts down.
errors=$(sed '/Shutting down GNOME Shell/,$d' "$root/log" |
    grep -E 'JS ERROR|(Gjs|St|Clutter|Cogl|GLib-GObject|libmutter|GNOME Shell)-CRITICAL' |
    grep -vE 'gst-plugin-scanner|org\.freedesktop\.login1|org\.gnome\.Shell\.PerfHelper') || true
if [ -n "$errors" ]; then
    printf 'run.sh: errors in the log:\n%s\n' "$errors"
    exit 1
fi
