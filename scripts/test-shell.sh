#!/bin/sh

set -eu

uuid=$1
archive=$2
mode=${3:-auto}

if [ "$mode" = "auto" ]; then
    if [ -z "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]; then
        mode=native
    elif gnome-shell --help 2>&1 | grep -q -- '--devkit'; then
        mode=devkit
    else
        mode=nested
    fi
fi

case "$mode" in
    native) set -- --wayland --display-server ;;
    devkit) set -- --devkit ;;
    nested) set -- --nested --wayland ;;
    *) echo "Invalid mode. Use auto, native or devkit/nested." >&2; exit 1 ;;
esac

numlock_state=$(gsettings get org.gnome.desktop.peripherals.keyboard numlock-state)
test_root=$(mktemp -d)
cleanup() {
    # GVfs may finish writing metadata just after the private bus closes.
    if ! rm -rf -- "$test_root" 2>/dev/null; then
        sleep 1
        rm -rf -- "$test_root"
    fi
}
trap cleanup EXIT

export XDG_CONFIG_HOME="$test_root/config"
export XDG_CACHE_HOME="$test_root/cache"
export XDG_DATA_HOME="$test_root/data"
export XDG_STATE_HOME="$test_root/state"
export GSETTINGS_BACKEND=keyfile

extension_dir="$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_DATA_HOME/applications" "$extension_dir"
unzip -q "$archive" -d "$extension_dir"
glib-compile-schemas "$extension_dir/schemas"

# add BMS settings to dock
cat > "$XDG_DATA_HOME/applications/blur-my-shell-settings.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Blur my Shell Settings
Icon=org.gnome.Shell.Extensions
Exec=gnome-extensions prefs $uuid
Terminal=false
EOF
gsettings set org.gnome.shell favorite-apps "$(gsettings get org.gnome.shell favorite-apps \
    | sed "s/\[/['blur-my-shell-settings.desktop', /")"
gsettings set org.gnome.shell welcome-dialog-last-shown-version 999 # hide welcome dialog
gsettings set org.gnome.desktop.peripherals.keyboard remember-numlock-state true
gsettings set org.gnome.desktop.peripherals.keyboard numlock-state "$numlock_state"
slowdown=2
if [ "${BMS_BENCHMARK:-0}" = 1 ]; then
    slowdown=1
    schema=org.gnome.shell.extensions.blur-my-shell
    gsettings --schemadir "$extension_dir/schemas" set "$schema" dynamic-kawase-stats true
    gsettings --schemadir "$extension_dir/schemas" set "$schema.panel" static-blur false
    export GSETTINGS_SCHEMA_DIR="$extension_dir/schemas"
    gsettings set "$schema.applications" blur true
    gsettings set "$schema.applications" whitelist "['title:Kawase Lab']"
    gsettings set "$schema.applications" opacity 255
    gsettings set "$schema.applications" dynamic-opacity false
    export BMS_DISPLAY="bms-devkit-$$"
    set -- "$@" --wayland-display="$BMS_DISPLAY"
    cat > "$test_root/mode" <<EOF
#!/bin/sh
export GSETTINGS_BACKEND=keyfile XDG_CONFIG_HOME="$XDG_CONFIG_HOME"
exec gsettings --schemadir "$extension_dir/schemas" set "$schema" dynamic-kawase-mode "\$1"
EOF
    chmod +x "$test_root/mode"
    echo "BMS-Kawase: $test_root/mode original|asymmetric|single-pass"
else
    gsettings --schemadir "$extension_dir/schemas" set org.gnome.shell.extensions.blur-my-shell debug true
fi
gsettings set org.gnome.shell enabled-extensions "['$uuid']"

if [ "$mode" != "native" ]; then
    export MUTTER_DEBUG_DUMMY_MODE_SPECS=1500x1000
    export MUTTER_DEBUG_DUMMY_MONITOR_SCALES=1
fi

env GNOME_SHELL_SLOWDOWN_FACTOR="$slowdown" \
    dbus-run-session -- sh scripts/test-shell-session.sh "$uuid" "$@"
