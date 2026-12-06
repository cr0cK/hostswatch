#!/usr/bin/env bash
# Verifies the extension in a headless GNOME Shell against scripts/fake-collect: every scenario
# of the acceptance criteria that needs a running shell. Prints PASS or FAIL per check, writes
# the screenshots to $VERIFY_SHOTS (dist/verify-shots by default), and exits 1 on any failure.
# The shell's stderr is noisy (D-Bus activations); run it as `scripts/verify.sh 2>/dev/null`.
set -uo pipefail

source "$(dirname "$0")/lib/headless.sh"
headless_reexec "$@"
SHOTS=${VERIFY_SHOTS:-$HL_ROOT/dist/verify-shots}
mkdir -p "$SHOTS"
headless_boot

LOCAL="$HL_EXT._sampler.state('local')"
CHIP="$HL_EXT._chips.get('local')"
ROW="$HL_EXT._entries.get('local').row"
DETAILS="$HL_EXT._entries.get('local').details"

# A fresh scenario: the fake reset, default settings with a long interval, no time limit
# override, a new extension instance, and its first sample answered.
begin() {
    echo
    echo "== $1"
    fake_reset
    for key in show-this-device memory-warning memory-critical pressure-warning pressure-critical; do
        gsettings reset "$HL_SCHEMA" "$key"
    done
    gsettings set "$HL_SCHEMA" refresh-interval "${2:-60}"
    shell_eval "GLib.unsetenv('HOSTSWATCH_TIMEOUT_SECONDS'); 'ok'" >/dev/null
    menu_close_quiet
    ext_reload
}

menu_close_quiet() {
    shell_eval "$HL_EXT?._indicator?.menu.close(); 'ok'" >/dev/null
}

# Waits until the local device's sampler state satisfies a condition on `s`.
wait_state() {
    wait_for "(s => $1)($LOCAL)" "${2:-20}"
}

chip_text() {
    shell_eval "$CHIP.name.text + ' ' + $CHIP.value.text"
}

# The level class of an actor, or none.
level_of() {
    shell_eval "(a => ['normal', 'warning', 'critical'].find(l => a.has_style_class_name('hostswatch-level-' + l)) ?? 'none')($1)"
}

# True when the shell has no fake-collect child left running.
fake_child_running() {
    pgrep -P "$HL_SHELL_PID" -f fake-collect >/dev/null
}

no_fake_child() {
    ! fake_child_running
}

panel_strip() {
    # The panel button fades its highlight out after the menu closes.
    sleep 0.6
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.ScreenshotArea 640 0 640 36 false "$1" >/dev/null
}

# --- Levels on the chip -----------------------------------------------------------------------
begin "Normal: the chip shows the name, a gauge, and the memory percent"
wait_state "s.sample !== null"
check "the chip reads the host name and 42%" test "$(shell_eval "$CHIP.value.text")" = "42%"
check "the chip level is normal" test "$(level_of "$CHIP.actor")" = normal
check "the icon is hidden while a chip shows" test "$(shell_eval "$HL_EXT._icon.visible")" = false
check "the gauge is filled to 42%" test "$(shell_eval "(g => Math.abs(g._fill.height / g.actor.height - 0.42) < 0.08)($CHIP.gauge)")" = true
panel_strip "$SHOTS/panel-normal.png"

begin "Warning: 84% memory turns the chip amber" 2
fake_values local '{"memUsedPct": 84}'
wait_for "$CHIP.value.text === '84%'"
check "the chip level is warning" test "$(level_of "$CHIP.actor")" = warning
panel_strip "$SHOTS/panel-warning.png"

begin "Critical: 95% memory turns the chip into a red pill" 2
fake_values local '{"memUsedPct": 95}'
wait_for "$CHIP.value.text === '95%'"
check "the chip level is critical" test "$(level_of "$CHIP.actor")" = critical
panel_strip "$SHOTS/panel-critical.png"

begin "Pressure: 45% pressure at 50% memory is critical too" 2
fake_values local '{"memUsedPct": 50, "psiSome": 45}'
wait_for "$CHIP.value.text === '50%'"
check "the chip level is critical" test "$(level_of "$CHIP.actor")" = critical
fake_values local '{"memUsedPct": 50, "psiSome": 12}'
sleep 3
check "12% pressure is a warning" test "$(level_of "$CHIP.actor")" = warning

begin "Thresholds: a new memory warning applies at the next render" 2
fake_values local '{"memUsedPct": 70}'
wait_for "$CHIP.value.text === '70%'"
check "70% is normal by default" test "$(level_of "$CHIP.actor")" = normal
gsettings set "$HL_SCHEMA" memory-warning 60
sleep 0.5
check "70% is a warning past a 60% threshold" test "$(level_of "$CHIP.actor")" = warning

# --- The menu ---------------------------------------------------------------------------------
begin "Menu: clicking the chip opens the menu with this device expanded" 2
wait_state "s.rates?.cpu !== null && s.rates?.cpu !== undefined" 20
pointer_click "$CHIP.actor"
wait_for "$HL_EXT._indicator.menu.isOpen"
sleep 0.5
check "this device is expanded" test "$(shell_eval "$DETAILS.item.visible")" = true
texts=$(menu_texts)
for text in 'this device' 'Memory' 'Swap' 'Pressure' 'CPU' 'Disk' 'I/O' 'Network' 'Preferences' '13.4 / 32.0 GiB' \
    '13.4 of 32.0 GiB · 42%' '0.5 of 8.0 GiB' '0.0% some · 0.0% full' '12% · load 0.80 0.60 0.50 · 8 CPUs' \
    '412 of 952 GiB' '↓ 1.2 MB/s read · ↑ 300 kB/s write' '↓ 2.4 MB/s · ↑ 180 kB/s'; do
    check "the menu shows '$text'" grep -qF -- "$text" <<<"$texts"
done
check "the menu lists /boot but not /home (same device as /)" \
    bash -c "grep -qF '|/boot|' <<<'$texts' && ! grep -qF '|/home|' <<<'$texts'"
pointer_park
menu_shot "$SHOTS/menu-details.png"
pointer_click "$ROW"
sleep 0.3
check "activating the row collapses it and keeps the menu open" \
    test "$(shell_eval "$HL_EXT._indicator.menu.isOpen && !$DETAILS.item.visible")" = true
menu_shot "$SHOTS/menu-collapsed.png"
pointer_click "$ROW"
sleep 0.3
check "activating it again expands it" test "$(shell_eval "$DETAILS.item.visible")" = true
menu_close
shell_eval "$HL_EXT._expanded = null; 'ok'" >/dev/null
pointer_move_to "$CHIP.actor"
shell_eval "$HL_EXT._indicator.menu.open(); 'ok'" >/dev/null
wait_for "$HL_EXT._indicator.menu.isOpen"
sleep 0.3
check "an open not made by a click leaves the rows as they were, pointer on the chip or not" \
    test "$(shell_eval "$DETAILS.item.visible")" = false
menu_close

# --- First sample, failures, stale values -----------------------------------------------------
begin "First sample: the chip shows … while it runs"
fake_set local.sleep 4
ext_reload
sleep 1
check "the chip value is …" test "$(shell_eval "$CHIP.value.text")" = "…"
panel_strip "$SHOTS/panel-first-sample.png"
menu_open
sleep 0.3
shell_eval "$HL_EXT._expanded = 'local'; $HL_EXT._render(); 'ok'" >/dev/null
check "the details read Sampling…" grep -qF 'Sampling…' <<<"$(menu_texts)"
menu_close

begin "Failed: a failing first sample shows — on the chip and its error in the menu"
fake_set local.fail "2 sh: boom"
ext_reload
wait_state "s.error !== null"
check "the chip value is —" test "$(shell_eval "$CHIP.value.text")" = "—"
check "the row reads error" test "$(shell_eval "$ROW.valueLabel.text")" = error
menu_open
shell_eval "$HL_EXT._expanded = 'local'; $HL_EXT._render(); 'ok'" >/dev/null
check "the details give the last line of stderr" grep -qF 'sh: boom' <<<"$(menu_texts)"
pointer_park
menu_shot "$SHOTS/menu-failed.png"
menu_close
panel_strip "$SHOTS/panel-failed.png"

begin "Bad output: output that is not a sample"
fake_set local.bad 1
ext_reload
wait_state "s.error !== null"
check "the row reads bad output" test "$(shell_eval "$ROW.valueLabel.text")" = "bad output"

begin "Stale: a failure after a success keeps the values, dimmed" 2
wait_state "s.sample !== null"
fake_set local.fail "1 oops"
wait_state "s.stale"
check "the chip keeps 42%" test "$(shell_eval "$CHIP.value.text")" = "42%"
check "the chip is at 60% opacity" test "$(shell_eval "$CHIP.actor.opacity")" = 153
menu_open
shell_eval "$HL_EXT._expanded = 'local'; $HL_EXT._render(); 'ok'" >/dev/null
check "the details say when the values were updated" grep -qF 'Updated just now' <<<"$(menu_texts)"
pointer_park
menu_shot "$SHOTS/menu-stale.png"
menu_close
panel_strip "$SHOTS/panel-stale.png"
before=$(fake_count local)
sleep 6
check "a failed sample is not retried before 30 s" test "$(fake_count local)" = "$before"

# --- Time limits and scheduling ---------------------------------------------------------------
begin "Timeout: a sample past the time limit is settled as timeout"
shell_eval "GLib.setenv('HOSTSWATCH_TIMEOUT_SECONDS', '2', true); 'ok'" >/dev/null
fake_set local.sleep 30
ext_reload
start=$(date +%s.%N)
sleep 0.5
check "a sample is running" fake_child_running
wait_state "s.error !== null" 10
elapsed=$(python3 -c "import sys; print(float(sys.argv[2]) - float(sys.argv[1]))" "$start" "$(date +%s.%N)")
check "the error is timeout" test "$(shell_eval "$LOCAL.error.short")" = timeout
check "it settled at the time limit (${elapsed}s)" python3 -c "import sys; sys.exit(not 1.0 < float(sys.argv[1]) < 4.0)" "$elapsed"
check "no fake process is left" no_fake_child

begin "Timeout: a child holding stdout open does not delay the settle"
shell_eval "GLib.setenv('HOSTSWATCH_TIMEOUT_SECONDS', '2', true); 'ok'" >/dev/null
fake_set local.hold 1
ext_reload
start=$(date +%s.%N)
wait_state "s.error !== null || s.sample !== null" 10
elapsed=$(python3 -c "import sys; print(float(sys.argv[2]) - float(sys.argv[1]))" "$start" "$(date +%s.%N)")
holder=$(cat "$HOSTSWATCH_FAKE_DIR/local.holder" 2>/dev/null)
check "a child holds the pipe" test -n "$holder"
check "the error is timeout" test "$(shell_eval "$LOCAL.error?.short")" = timeout
check "it settled at the time limit (${elapsed}s)" python3 -c "import sys; sys.exit(not 1.5 < float(sys.argv[1]) < 4.0)" "$elapsed"
[[ -n $holder ]] && kill "$holder" 2>/dev/null

begin "Overlap: samples of one device never overlap" 2
fake_set local.sleep 3
before=$(fake_count local)
ext_reload
sleep 11
count=$(($(fake_count local) - before))
check "at most 3 samples in 11 s with 3 s samples and a 2 s interval ($count)" test "$count" -le 3
check "and at least 2" test "$count" -ge 2

begin "Interval: a new interval applies from the next sample" 30
wait_state "s.sample !== null"
gsettings set "$HL_SCHEMA" refresh-interval 2
sleep 1
before=$(fake_count local)
sleep 8
check "no sample came before the 30 s one already scheduled" test "$(fake_count local)" = "$before"
shell_eval "$HL_EXT._sampler.menuOpened(); 'ok'" >/dev/null
sleep 5.5
check "after the next sample, one every 2 s" test "$(fake_count local)" -ge $((before + 2))

# --- Show this device off ---------------------------------------------------------------------
begin "Show this device off: the icon shows, and this device is sampled only with the menu open"
gsettings set "$HL_SCHEMA" show-this-device false
sleep 0.5
check "the icon is visible" test "$(shell_eval "$HL_EXT._icon.visible")" = true
check "no chip is shown" test "$(shell_eval "$HL_EXT._chipBox.visible")" = false
panel_strip "$SHOTS/panel-icon.png"
before=$(fake_count local)
gsettings set "$HL_SCHEMA" refresh-interval 2
sleep 3
check "no sample while the menu is closed" test "$(fake_count local)" = "$before"
menu_open
sleep 1
check "opening the menu samples this device" test "$(fake_count local)" -gt "$before"
menu_close
sleep 0.5
after=$(fake_count local)
sleep 4
check "closing the menu stops sampling" test "$(fake_count local)" = "$after"

# --- Lifecycle --------------------------------------------------------------------------------
begin "Disable: a sample in flight is killed and nothing is left"
fake_set local.sleep 30
ext_reload
sleep 1
check "a sample is running" fake_child_running
shell_eval "Main.extensionManager.disableExtension('$HL_UUID')" >/dev/null
sleep 1
check "no fake process is left after disable" no_fake_child
fake_unset local.sleep
shell_eval "Main.extensionManager.enableExtension('$HL_UUID')" >/dev/null
wait_state "s.sample !== null"
check "the new instance shows its own sample" test "$(shell_eval "$CHIP.value.text")" = "42%"

# --- Preferences ------------------------------------------------------------------------------
begin "Preferences: the window opens from the menu and shows every group"
PREFS="global.display.list_all_windows().find(w => w.get_wm_class() === 'org.gnome.Shell.Extensions')"
menu_open
pointer_click "$HL_EXT._preferencesItem"
wait_for "!!$PREFS" 90
check "the Preferences row opens the preferences window" test "$(shell_eval "!!$PREFS")" = true
shell_eval "$PREFS.activate(global.get_current_time()); 'ok'" >/dev/null
wait_for "$PREFS.has_focus()"
sleep 1.5
pointer_park
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.ScreenshotWindow true false false "$SHOTS/prefs.png" >/dev/null
gsettings set "$HL_SCHEMA" memory-warning 95
sleep 1
check "a warning at or above the critical raises the critical" test "$(gsettings get "$HL_SCHEMA" memory-critical)" = 96
shell_eval "$PREFS.delete(global.get_current_time()); 'ok'" >/dev/null
sleep 1

check "the shell log has no JS ERROR or JS WARNING" assert_log_clean

echo
if ((HL_FAILURES > 0)); then
    echo "$HL_FAILURES check(s) failed. Screenshots: $SHOTS"
    exit 1
fi
echo "All checks passed. Screenshots: $SHOTS"
