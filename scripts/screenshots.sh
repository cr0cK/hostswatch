#!/usr/bin/env bash
# Regenerates the README screenshots in docs/screenshots/. Runs the checkout in a headless GNOME
# Shell on a private D-Bus session, with scripts/fake-collect answering every sample, so the
# images show fictional data and never a real machine.
set -euo pipefail

source "$(dirname "$0")/lib/headless.sh"
if ! command -v magick >/dev/null; then
    echo "Missing magick (ImageMagick)."
    exit 1
fi
headless_reexec "$@"
OUT=$HL_ROOT/docs/screenshots
mkdir -p "$OUT"
headless_boot
WORKSHOTS=$WORK/shots
mkdir -p "$WORKSHOTS"
CHIP="$HL_EXT._chips.get('local')"

gsettings set "$HL_SCHEMA" refresh-interval 2

# The panel strip around the chips, once the device reads $1 percent of memory in use.
strip() {
    fake_values local "{\"memUsedPct\": $1, \"psiSome\": ${2:-0.4}, \"psiFull\": 0.1}"
    wait_for "$CHIP.value.text === '$1%'" 20
    pointer_park
    sleep 0.6
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.ScreenshotArea 880 0 400 36 false "$WORKSHOTS/strip-$1.png" >/dev/null
}
strip 42
strip 84
strip 95 12
magick "$WORKSHOTS/strip-42.png" "$WORKSHOTS/strip-84.png" "$WORKSHOTS/strip-95.png" -append "$OUT/top-bar.png"

# The menu with this device expanded, at a warning level.
fake_values local '{"memUsedPct": 84, "psiSome": 3.2, "psiFull": 0.4}'
wait_for "$CHIP.value.text === '84%'" 20
sleep 2.5
pointer_park
menu_open
shell_eval "$HL_EXT._expanded = 'local'; $HL_EXT._render(); 'ok'" >/dev/null
sleep 0.5
menu_shot "$OUT/menu.png"
menu_close

# The menu with SSH devices, from a directory that holds `ssh` only: no tailnet, no status line.
SSH_ONLY=$WORK/ssh-only
mkdir -p "$SSH_ONLY"
ln -s "$HL_ROOT/scripts/fake-collect" "$SSH_ONLY/ssh"
shell_eval "GLib.setenv('HOSTSWATCH_COMMAND_PATH', '$SSH_ONLY', true); 'ok'" >/dev/null
fake_values forge '{"memUsedPct": 63, "psiSome": 1.2, "psiFull": 0.2}'
fake_set lab.example.org.fail "255 Host key verification failed."
gsettings set "$HL_SCHEMA" ssh-devices "['forge', 'lab.example.org']"
shell_eval "Main.extensionManager.disableExtension('$HL_UUID')" >/dev/null
shell_eval "Main.extensionManager.enableExtension('$HL_UUID')" >/dev/null
wait_for "Main.extensionManager.lookup('$HL_UUID')?.state === 1" 20
menu_open
wait_for "$HL_EXT._sampler.state('ssh:forge').rates?.cpu != null && $HL_EXT._sampler.state('ssh:lab.example.org').error !== null" 30
shell_eval "$HL_EXT._expanded = 'ssh:forge'; $HL_EXT._render(); 'ok'" >/dev/null
sleep 0.5
pointer_park
menu_shot "$OUT/menu-ssh.png"
menu_close

# The preferences window, at the default interval.
gsettings reset "$HL_SCHEMA" refresh-interval
PREFS="global.display.list_all_windows().find(w => w.get_wm_class() === 'org.gnome.Shell.Extensions')"
gnome-extensions prefs "$HL_UUID" >/dev/null 2>&1 &
wait_for "!!$PREFS" 90
# Maximized, so every group shows without scrolling; the page is centered, so keep its middle.
shell_eval "$PREFS.maximize(); $PREFS.activate(global.get_current_time()); 'ok'" >/dev/null
sleep 2
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.ScreenshotWindow true false false "$WORKSHOTS/preferences-full.png" >/dev/null
magick "$WORKSHOTS/preferences-full.png" -gravity north -crop 760x1060+0+0 +repage "$OUT/preferences.png"
# The SSH devices group, after a name it did not accept: the entry of a group with two devices.
pointer_click_at 500 982
type_text "user@forge"
key_press Return
sleep 1
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.ScreenshotWindow true false false "$WORKSHOTS/preferences-ssh-full.png" >/dev/null
magick "$WORKSHOTS/preferences-ssh-full.png" -crop 600x330+340+730 +repage "$OUT/preferences-ssh.png"
# Closing the window ends the preferences process, which would otherwise outlive the session.
shell_eval "$PREFS.delete(global.get_current_time()); 'ok'" >/dev/null
sleep 1
echo "Screenshots written to $OUT"
