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
    for key in show-this-device memory-warning memory-critical pressure-warning pressure-critical pinned-devices ssh-devices; do
        gsettings reset "$HL_SCHEMA" "$key"
    done
    gsettings reset "$HL_SCHEMA" terminal-command
    terminals_set ptyxis
    gsettings set "$HL_SCHEMA" refresh-interval "${2:-60}"
    shell_eval "GLib.unsetenv('HOSTSWATCH_TIMEOUT_SECONDS'); GLib.setenv('HOSTSWATCH_COMMAND_PATH', '$WORK/bin', true); 'ok'" >/dev/null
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
check "the disk gauges line up, and so do the right edges of their sizes" test "$(shell_eval "(() => {
    const lines = $DETAILS.diskLines;
    const x = a => Math.round(a.get_transformed_position()[0]);
    const right = a => Math.round(a.get_transformed_position()[0] + a.get_transformed_size()[0]);
    return lines.length >= 2 && new Set(lines.map(l => x(l.gauge.actor))).size === 1
        && new Set(lines.map(l => right(l.sizeLabel))).size === 1
        && lines.every(l => Math.round(l.sizeLabel.width) === Math.round(l.sizeLabel.get_preferred_width(-1)[1]));
})()")" = true
check "the values put each number in bold, and only the numbers" test "$(shell_eval "(() => {
    const Pango = imports.gi.Pango;
    const bold = l => l.clutter_text.get_layout().get_attributes().get_attributes()
        .filter(a => a.as_int()?.value === Pango.Weight.BOLD) // attribute classes are not readable from GJS
        // Pango indices count UTF-8 bytes, and the values hold '·'.
        .map(a => new TextDecoder().decode(new TextEncoder().encode(l.text).slice(a.start_index, a.end_index)))
        .join(',');
    return [bold($DETAILS.memory.text), bold($DETAILS.cpu.text), bold($DETAILS.diskLines[0].sizeLabel)].join('|');
})()")" = "13.4,32.0,42%|12%,0.80,0.60,0.50,8|412,952"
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

begin "Shell exit: a fit queued after the panel box is gone does nothing"
# The Shell destroys the box without calling disable(); taking it out reproduces that state and
# puts it back for the next scenarios.
check "the fit returns without an error" test "$(shell_eval "(() => {
    const indicator = $HL_EXT._indicator, box = indicator.get_child_at_index(0);
    indicator.remove_child(box);
    try { $HL_EXT._fitChips(); return 'ok'; } catch (e) { return String(e); }
    finally { indicator.add_child(box); }
})()")" = ok

# --- This device without a fake: /proc read in the Shell --------------------------------------
# The real reader reads this machine: the checks only look at the shape of its sample, print no
# value, and take no screenshot.
begin "This device: read from /proc and statfs, with no process" 2
shell_eval "GLib.unsetenv('HOSTSWATCH_LOCAL_COMMAND'); 'ok'" >/dev/null
ext_reload
calls=$(fake_count local)
wait_state "s.rates?.cpu !== null && s.rates?.cpu !== undefined" 20
check "a sample with memory, CPUs, disks, network, and filesystems" test "$(shell_eval "(s => s.memory.total > 0
    && s.memory.available > 0 && s.cpuCount > 0 && s.cpu !== null && s.load !== null && s.uptime > 0
    && s.bootId !== null && s.disks !== null && s.network !== null
    && s.filesystems?.length > 0 && s.filesystems.every(f => f.mount.startsWith('/') && f.size > 0))($LOCAL.sample)")" = true
check "a second sample gave rates" test "$(shell_eval "$LOCAL.rates.netRx !== undefined")" = true
spawned=0
for _ in 1 2 3 4 5 6; do
    pgrep -P "$HL_SHELL_PID" -f '@@boot_id' >/dev/null && spawned=1
    sleep 0.5
done
check "no collection process was started" test "$spawned$(fake_count local)" = "0$calls"
shell_eval "GLib.setenv('HOSTSWATCH_LOCAL_COMMAND', '$HOSTSWATCH_LOCAL_COMMAND', true); 'ok'" >/dev/null
ext_reload

begin "This device: its processes are read from /proc, only for a sample started with the menu open" 60
shell_eval "GLib.unsetenv('HOSTSWATCH_LOCAL_COMMAND'); 'ok'" >/dev/null
ext_reload
calls=$(fake_count local)
wait_state "s.sample !== null" 20
# Like the checks above, these print no value: the names are the test host's real ones, so no
# screenshot is taken either.
check "a sample started while the menu was closed read no process" test "$(shell_eval "(s => s.sample.processesSkipped === true
    && s.sample.processes === null)($LOCAL)")" = true
menu_open
shell_eval "$HL_EXT._expanded = 'local'; $HL_EXT._render(); 'ok'" >/dev/null
check "its Processes line reads … until a sample started with the menu open ends" test "$(shell_eval "(l =>
    l.length === 1 && l[0].name.text === '…')($DETAILS.processLines)")" = true
gsettings set "$HL_SCHEMA" refresh-interval 2
sleep 2.5
menu_close
menu_open
wait_state "s.sample !== null && s.sample.processesSkipped !== true" 20
sleep 0.5
check "a sample started with the menu open read 3 processes, the largest first" test "$(shell_eval "(p => p.length === 3
    && p.every(x => x.rss > 0 && x.pid > 0 && x.name.length > 0)
    && p[0].rss >= p[1].rss && p[1].rss >= p[2].rss)($LOCAL.sample.processes)")" = true
check "its details list the 3 processes, sizes in decreasing order" test "$(shell_eval "(l => l.length === 3
    && l.every(x => x.name.text.length > 0 && /^[0-9]+$/.test(x.pid.text) && /%$/.test(x.size.text)))($DETAILS.processLines)
    && $LOCAL.sample.processes.map(x => x.pid).join() === $DETAILS.processLines.map(x => x.pid.text).join()")" = true
spawned=0
for _ in 1 2 3 4 5 6; do
    # The other devices answer over the fake ssh, whose command holds the script: only a `sh -c`
    # of the script itself would be this device's.
    pgrep -P "$HL_SHELL_PID" -f '^[^ ]*(sh|fake-collect) -c export LC_ALL=C' >/dev/null && spawned=1
    pgrep -P "$HL_SHELL_PID" -x ps >/dev/null && spawned=1
    sleep 0.5
done
check "no collection process was started for this device, the menu open or not" test "$spawned$(fake_count local)" = "0$calls"
menu_close
shell_eval "GLib.setenv('HOSTSWATCH_LOCAL_COMMAND', '$HOSTSWATCH_LOCAL_COMMAND', true); 'ok'" >/dev/null
ext_reload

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
# The window reacts after the write: wait for the raised critical (the check reports a miss).
for _ in $(seq 50); do
    [[ $(gsettings get "$HL_SCHEMA" memory-critical) == 96 ]] && break
    sleep 0.2
done
check "a warning at or above the critical raises the critical" test "$(gsettings get "$HL_SCHEMA" memory-critical)" = 96
shell_eval "$PREFS.delete(global.get_current_time()); 'ok'" >/dev/null
sleep 1

# --- Tailnet devices (MON-P2) -----------------------------------------------------------------
STATE="$HL_EXT._sampler.state"
ENTRY="$HL_EXT._entries.get"
pins_ids() {
    gsettings get "$HL_SCHEMA" pinned-devices
}
row_value() {
    shell_eval "$ENTRY('$1').row.valueLabel.text"
}
expand() {
    shell_eval "$HL_EXT._expanded = '$1'; $HL_EXT._render(); 'ok'" >/dev/null
    sleep 0.3
}

begin "Devices: the menu lists the tailnet in its order, with each row kind" 2
gsettings reset "$HL_SCHEMA" pinned-devices
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null && $STATE('nDEV1').sample !== null" 20
names=$(shell_eval "$HL_EXT._devices().map(d => d.name).join(',')")
check "the order is this device, watchable, online, offline ($names)" \
    test "$names" = "atlas,agent-01,build-box,nas,my mac,pixel,old-laptop"
check "a watchable device shows its memory" test "$(row_value nDEV2)" = "13.4 / 32.0 GiB"
check "a phone shows its OS" test "$(row_value nDEV4)" = android
check "a name that is not an SSH target says so" test "$(row_value nDEV6)" = "no SSH name"
check "an offline device shows when it was last seen" bash -c "[[ '$(row_value nDEV5)' == 'last seen '* ]]"
check "no status line" test "$(shell_eval "$HL_EXT._statusItem.visible")" = false
args=$(python3 -c '
import json, sys
for line in open(sys.argv[1]):
    call = json.loads(line)
    if call["key"] == "nas":
        print(json.dumps(call["args"])); break
' "$HOSTSWATCH_FAKE_DIR/calls.log")
check "ssh gets exactly the spec's options, the name, and the fixed stream command" python3 - "$args" <<'PY'
import json, sys
args = json.loads(sys.argv[1])
want = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=5',
        '-o', 'ServerAliveCountMax=2', '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no',
        '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', '-o', 'UpdateHostKeys=no',
        '-o', 'ControlMaster=auto', '-o', 'CONTROLPATH', '-o', 'ControlPersist=120', 'nas']
got = ['CONTROLPATH' if a.startswith('ControlPath=') and a.endswith('/hostswatch/%C') else a for a in args[:-1]]
sys.exit(not (got == want and args[-1].startswith("exec sh -c 'echo\nwhile :; do\n")
              and args[-1].endswith("\ndone' hostswatch 2")))
PY
check "no call for the phone, the offline device, or the invalid name" \
    test "$(fake_count pixel)$(fake_count old-laptop)$(fake_count 'my mac')" = 000
pointer_park
menu_shot "$SHOTS/menu-devices.png"
menu_close
sleep 1
before=$(fake_samples nas)
sleep 6
check "an unpinned device is not sampled while the menu is closed" test "$(fake_samples nas)" = "$before"

# The key focus is an actor of the menu: asserted after each key, never set by grab_key_focus().
focus_is() {
    test "$(shell_eval "global.stage.get_key_focus() === $1")" = true
}
# Gives the first row the key focus as the Shell does when a key opens the menu.
focus_first() {
    shell_eval "$HL_EXT._indicator.menu.actor.navigate_focus(null, imports.gi.St.DirectionType.TAB_FORWARD, false); 'ok'" >/dev/null
    sleep 0.3
}
# Presses Down until the key focus is on an actor, at most 12 times.
down_to() {
    local _
    for _ in $(seq 12); do
        focus_is "$1" && return 0
        key_press Down
    done
    focus_is "$1"
}

begin "Rows: no pin button, and this device's row reads its name then a dim tag" 2
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
check "no row holds a button" test "$(shell_eval "[...$HL_EXT._entries.values()]
    .some(e => e.row.get_children().some(c => c instanceof imports.gi.St.Button))")" = false
check "this device's row reads <name> · this device" \
    test "$(shell_eval "[$ROW.nameLabel.text, $ROW.tagLabel.text].join('')")" = "atlas · this device"
check "the tag is dim" test "$(shell_eval "$ROW.tagLabel.opacity")" = 170
check "a tailnet device's row has no tag" test "$(shell_eval "$ENTRY('nDEV2').row.tagLabel.text")" = ""
menu_shot "$SHOTS/menu-tags.png"
menu_close

begin "Action line: Open htop and the pin action under the details of a tailnet device; Open htop only for this device" 2
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
expand nDEV2
LINE="$ENTRY('nDEV2')"
check "the line holds Open htop then Pin to top bar, right below the details" test "$(shell_eval "(() => {
    const children = $HL_EXT._list.box.get_children();
    const e = $LINE;
    return [e.actions.visible, e.open.caption.text, e.pin.caption.text, e.pin.visible,
        children.indexOf(e.actions) === children.indexOf(e.details.item) + 1].join('|');
})()")" = "true|Open htop|Pin to top bar|true|true"
expand local
check "this device's line holds Open htop only" test "$(shell_eval "(() => {
    const e = $ENTRY('local');
    return [e.actions.visible, e.open.visible, e.pin.visible].join('|');
})()")" = "true|true|false"
expand nDEV2
pointer_park
menu_shot "$SHOTS/menu-actions-unpinned.png"
menu_close

begin "Pinning: the pointer pins from the action line, the menu stays open, and it unpins again" 2
gsettings reset "$HL_SCHEMA" pinned-devices
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
expand nDEV2
PIN="$ENTRY('nDEV2').pin"
pointer_click "$PIN"
sleep 0.5
check "clicking the pin action stores the device" test "$(pins_ids)" = "[('nDEV2', 'nas')]"
check "the menu stays open, and the row is still expanded" \
    test "$(shell_eval "$HL_EXT._indicator.menu.isOpen && $HL_EXT._expanded === 'nDEV2' && $ENTRY('nDEV2').details.item.visible")" = true
check "its text switched to Unpin from top bar" test "$(shell_eval "$PIN.caption.text")" = "Unpin from top bar"
check "its accessible name is its text" test "$(shell_eval "$PIN.accessible_name")" = "Unpin from top bar"
check "a chip shows for it" test "$(shell_eval "$HL_EXT._chips.has('nDEV2')")" = true
pointer_park
menu_shot "$SHOTS/menu-actions-pinned.png"
pointer_click "$PIN"
sleep 0.5
check "clicking it again unpins" test "$(pins_ids)" = "@a(ss) []"
check "and removes its chip" test "$(shell_eval "$HL_EXT._chips.has('nDEV2')")" = false
check "the row is still expanded" test "$(shell_eval "$HL_EXT._expanded")" = nDEV2
menu_close

begin "Pinning: the keyboard reaches the action line, pins, and keeps the focus on the action through the move" 2
gsettings reset "$HL_SCHEMA" pinned-devices
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
expand nDEV2
# A short list, so that the pin moving nas up scrolls it.
shell_eval "$HL_EXT._scroll.style = 'max-height: 150px;'; 'ok'" >/dev/null
focus_first
check "the first row has the focus" focus_is "$ROW"
down_to "$ENTRY('nDEV2').row"
check "Down reaches the expanded row" focus_is "$ENTRY('nDEV2').row"
key_press Down
check "Down goes past the details to Open htop" focus_is "$ENTRY('nDEV2').open"
key_press Right
check "Right moves to the pin action" focus_is "$ENTRY('nDEV2').pin"
key_press Right
check "Right on the last action leaves the focus in place" focus_is "$ENTRY('nDEV2').pin"
check "and the menu open" test "$(shell_eval "$HL_EXT._indicator.menu.isOpen")" = true
key_press Return
sleep 0.5
check "Enter pins the device" test "$(pins_ids)" = "[('nDEV2', 'nas')]"
check "the focus is still on the pin action" focus_is "$ENTRY('nDEV2').pin"
check "the menu is open and the row expanded" \
    test "$(shell_eval "$HL_EXT._indicator.menu.isOpen && $HL_EXT._expanded === 'nDEV2'")" = true
check "its text switched to Unpin from top bar" test "$(shell_eval "$ENTRY('nDEV2').pin.caption.text")" = "Unpin from top bar"
check "the device moved up the list: nas is now right after this device" \
    test "$(shell_eval "$HL_EXT._devices().map(d => d.name).slice(0, 2).join(',')")" = "atlas,nas"
check "and its row, details, and action line moved with it" test "$(shell_eval "(() => {
    const children = $HL_EXT._list.box.get_children();
    const index = id => children.indexOf($ENTRY(id).row);
    return [index('nDEV2'), children.indexOf($ENTRY('nDEV2').details.item) - index('nDEV2'),
        children.indexOf($ENTRY('nDEV2').actions) - index('nDEV2'), index('nDEV1') - index('nDEV2')].join('|');
})()")" = "3|1|2|3"
check "a chip shows for it" test "$(shell_eval "$HL_EXT._chips.has('nDEV2')")" = true
check "the focused action is inside the scrolled list" test "$(shell_eval "(() => {
    const [, vt] = $HL_EXT._scroll.get_transformed_position();
    const [, vh] = $HL_EXT._scroll.get_transformed_size();
    const [, t] = $ENTRY('nDEV2').pin.get_transformed_position();
    const [, h] = $ENTRY('nDEV2').pin.get_transformed_size();
    return t >= vt - 1 && t + h <= vt + vh + 1;
})()")" = true
key_press Return
sleep 0.5
check "Enter again unpins" test "$(pins_ids)" = "@a(ss) []"
check "with the focus still on the action" focus_is "$ENTRY('nDEV2').pin"
key_press space
sleep 0.5
check "Space pins as well" test "$(pins_ids)" = "[('nDEV2', 'nas')]"
key_press Left
check "Left moves back to Open htop" focus_is "$ENTRY('nDEV2').open"
key_press Left
check "Left on the first action leaves the focus in place" focus_is "$ENTRY('nDEV2').open"
check "and the menu open" test "$(shell_eval "$HL_EXT._indicator.menu.isOpen")" = true
key_press Up
check "Up goes back to the row" focus_is "$ENTRY('nDEV2').row"
key_press Down
key_press Down
check "Down from an action goes to the next row" focus_is "$ENTRY('nDEV1').row"
gsettings reset "$HL_SCHEMA" pinned-devices
sleep 0.5
menu_close

begin "Scroll: Down and Up keep the focused row inside the scrolled list" 2
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
# A short list: the devices do not all fit.
shell_eval "$HL_EXT._scroll.style = 'max-height: 100px;'; 'ok'" >/dev/null
sleep 0.5
row_in_view() {
    shell_eval "(() => {
        const [, vt] = $HL_EXT._scroll.get_transformed_position();
        const [, vh] = $HL_EXT._scroll.get_transformed_size();
        const [, t] = $1.get_transformed_position();
        const [, h] = $1.get_transformed_size();
        return t >= vt - 1 && t + h <= vt + vh + 1;
    })()"
}
check "the list overflows its view" test "$(shell_eval "$HL_EXT._scroll.vadjustment.upper > $HL_EXT._scroll.vadjustment.page_size")" = true
focus_first
last=$(shell_eval "$HL_EXT._devices().length - 1")
# After every key, the focused row is the expected one and shows whole.
step_in_view() {
    sleep 0.3
    test "$(shell_eval "global.stage.get_key_focus() === $HL_EXT._entries.get($HL_EXT._devices()[$1].id).row")" = true \
        && test "$(row_in_view "global.stage.get_key_focus()")" = true
}
down_ok=true
for i in $(seq 1 "$last"); do
    key_press Down
    step_in_view "$i" || down_ok=false
done
check "every Down lands on the next row, shown whole" test "$down_ok" = true
check "and the list did scroll" test "$(shell_eval "$HL_EXT._scroll.vadjustment.value > 0")" = true
up_ok=true
for i in $(seq $((last - 1)) -1 0); do
    key_press Up
    step_in_view "$i" || up_ok=false
done
check "every Up lands on the previous row, shown whole" test "$up_ok" = true
check "and the list is back at its top" test "$(shell_eval "$HL_EXT._scroll.vadjustment.value < 1")" = true
# A hover marks the row hovered and grabs its key focus: both moves land in one frame, before the scroll runs.
shell_eval "(() => {
    const rows = $HL_EXT._devices().map(d => $HL_EXT._entries.get(d.id).row);
    rows[rows.length - 1].grab_key_focus();
    rows[0].hover = true;
    rows[0].grab_key_focus();
    return 'ok';
})()" >/dev/null
sleep 0.5
check "a hover in the frame of a keyboard move leaves the focus on the hovered row" test "$(shell_eval "global.stage.get_key_focus() === $HL_EXT._entries.get($HL_EXT._devices()[0].id).row")" = true
check "and the list scrolled to the row the keyboard reached" test "$(row_in_view "$HL_EXT._entries.get($HL_EXT._devices()[$last].id).row")" = true
shell_eval "$HL_EXT._entries.get($HL_EXT._devices()[0].id).row.hover = false; 'ok'" >/dev/null

begin "Pinning: details that grow under a focused action keep it in view" 2
gsettings reset "$HL_SCHEMA" pinned-devices
fake_set nas.sleep 8
ext_reload
menu_open
expand nDEV2
shell_eval "$HL_EXT._scroll.style = 'max-height: 150px;'; 'ok'" >/dev/null
focus_first
down_to "$ENTRY('nDEV2').row"
key_press Down
key_press Right
check "the pin action has the focus while the device is still sampling" focus_is "$ENTRY('nDEV2').pin"
check "and the sampling text shows" test "$(shell_eval "$ENTRY('nDEV2').details.sampling.visible")" = true
wait_for "$STATE('nDEV2').sample !== null" 20
sleep 1
check "the first sample grew the details" test "$(shell_eval "$ENTRY('nDEV2').details.sampling.visible")" = false
check "the focus stayed on the pin action" focus_is "$ENTRY('nDEV2').pin"
check "the focused action is inside the scrolled list" test "$(shell_eval "(() => {
    const [, vt] = $HL_EXT._scroll.get_transformed_position();
    const [, vh] = $HL_EXT._scroll.get_transformed_size();
    const [, t] = $ENTRY('nDEV2').pin.get_transformed_position();
    const [, h] = $ENTRY('nDEV2').pin.get_transformed_size();
    return t >= vt - 1 && t + h <= vt + vh + 1;
})()")" = true
pointer_park
menu_shot "$SHOTS/menu-grown-details-focus.png"
menu_close

begin "Pinning: an action that becomes insensitive, or goes away, hands the focus to its row" 2
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV1', 'agent-01'), ('nX1', 'gone-1'), ('nX2', 'gone-2'), ('nX3', 'gone-3')]"
ext_reload
menu_open
wait_for "$STATE('nDEV3').sample !== null" 20
expand nDEV3
focus_first
down_to "$ENTRY('nDEV3').row"
key_press Down
key_press Right
check "the pin action of build-box has the focus" focus_is "$ENTRY('nDEV3').pin"
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV1', 'agent-01'), ('nX1', 'gone-1'), ('nX2', 'gone-2'), ('nX3', 'gone-3'), ('nDEV2', 'nas')]"
sleep 0.5
check "pinned elsewhere until the top bar is full, it reads Top bar full and the focus is back on the row" \
    test "$(shell_eval "[$ENTRY('nDEV3').pin.caption.text, global.stage.get_key_focus() === $ENTRY('nDEV3').row].join('|')")" = "Top bar full (5 pinned)|true"
gsettings reset "$HL_SCHEMA" pinned-devices
sleep 0.5
terminals_set
shell_eval "$HL_EXT._terminal = $HL_EXT._chooseTerminal(); $HL_EXT._render(); 'ok'" >/dev/null
key_press Down
check "with no terminal, Down from the row skips Open htop and lands on the pin action" focus_is "$ENTRY('nDEV3').pin"

begin "Pinning: a device that goes offline while its action has the focus hands the focus to its row" 2
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
expand nDEV2
focus_first
down_to "$ENTRY('nDEV2').row"
key_press Down
check "Open htop of nas has the focus" focus_is "$ENTRY('nDEV2').open"
fake_status "d['Peer']['k2']['Online'] = False"
shell_eval "$HL_EXT._readStatus(); 'ok'" >/dev/null
wait_for "!$HL_EXT._devices().find(d => d.id === 'nDEV2').online" 10
sleep 0.5
check "its action line is gone and the focus is on its row" \
    test "$(shell_eval "[$ENTRY('nDEV2').actions.visible, global.stage.get_key_focus() === $ENTRY('nDEV2').row].join('|')")" = "false|true"
expand nDEV1
focus_first
down_to "$ENTRY('nDEV1').row"
key_press Down
check "Open htop of agent-01 has the focus" focus_is "$ENTRY('nDEV1').open"
fake_status "del d['Peer']['k1']"
shell_eval "$HL_EXT._readStatus(); 'ok'" >/dev/null
wait_for "!$HL_EXT._devices().some(d => d.id === 'nDEV1')" 10
sleep 0.5
check "a device that leaves the list hands the focus to the first row" focus_is "$ROW"
menu_close

begin "Pinning: P on a focused offline row pins it, and its row has no action line" 2
gsettings reset "$HL_SCHEMA" pinned-devices
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
focus_first
down_to "$ENTRY('nDEV5').row"
check "Down reaches the offline row" focus_is "$ENTRY('nDEV5').row"
key_press p
check "P pins it" test "$(pins_ids)" = "[('nDEV5', 'old-laptop')]"
key_press p
check "P again unpins it" test "$(pins_ids)" = "@a(ss) []"
expand nDEV5
check "an offline device has no action line" test "$(shell_eval "$ENTRY('nDEV5').actions.visible")" = false
pointer_click "$ENTRY('nDEV5').row"
sleep 0.3
check "clicking an offline device's row changes nothing, even when it is the expanded one" \
    test "$(shell_eval "$HL_EXT._expanded")" = nDEV5
menu_close

begin "Pinned chips: two pinned devices, one critical, sampled with the menu closed" 2
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV1', 'agent-01'), ('nDEV2', 'nas')]"
fake_values agent-01 '{"memTotalGiB": 64, "memUsedPct": 95, "psiSome": 12.4, "psiFull": 3.1}'
fake_values nas '{"memTotalGiB": 16, "memUsedPct": 35}'
ext_reload
wait_for "$HL_EXT._chips.get('nDEV1')?.value.text === '95%' && $HL_EXT._chips.get('nDEV2')?.value.text === '35%'" 20
check "the chips are this device, then the pins in order" \
    test "$(shell_eval "$HL_EXT._chipBox.get_children().map(c => c.get_children()[1].text).join(',')")" = "atlas,agent-01,nas"
check "agent-01 is critical" test "$(level_of "$HL_EXT._chips.get('nDEV1').actor")" = critical
before=$(fake_samples nas)
sleep 5
check "a pinned device is sampled with the menu closed" test "$(fake_samples nas)" -gt "$before"
panel_strip "$SHOTS/panel-pinned.png"
pointer_click "$HL_EXT._chips.get('nDEV1').actor"
wait_for "$HL_EXT._indicator.menu.isOpen"
sleep 0.5
check "clicking agent-01's chip expands agent-01" test "$(shell_eval "$HL_EXT._expanded")" = nDEV1
pointer_park
menu_shot "$SHOTS/menu-pinned-critical.png"
menu_close

begin "Errors: each SSH failure shows its short and long text" 2
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV2', 'nas')]"
ext_reload
wait_state_of() {
    wait_for "(s => $2)($STATE('$1'))" "${3:-20}"
}
for case in \
    "255 user@nas: Permission denied (publickey).|SSH refused|SSH login refused: no key was accepted." \
    "255 Host key verification failed.|host key|Unknown host key: connect once with ssh nas in a terminal." \
    "255 @ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @|host key|The host key of nas changed: check the device before you trust it again." \
    "255 ssh: Could not resolve hostname nas: Name or service not known|no DNS|nas does not resolve." \
    "255 ssh: connect to host nas port 22: Connection refused|SSH error|ssh: connect to host nas port 22: Connection refused" \
    "1 sh: 1: df: not found|error|sh: 1: df: not found"; do
    IFS='|' read -r fail short long <<<"$case"
    fake_set nas.fail "$fail"
    ext_reload
    wait_state_of nDEV2 "s.error !== null"
    check "'${fail:0:40}…' reads $short on the row" test "$(row_value nDEV2)" = "$short"
    check "and $long in the details" test "$(shell_eval "$STATE('nDEV2').error.long")" = "$long"
done
menu_open
expand nDEV2
pointer_park
menu_shot "$SHOTS/menu-ssh-error.png"
menu_close
panel_strip "$SHOTS/panel-ssh-error.png"
before=$(fake_count nas)
sleep 8
check "a failed device is not sampled again before 30 s" test "$(fake_count nas)" = "$before"

begin "Timeout: a device that never answers is settled at the time limit, the others go on" 2
shell_eval "GLib.setenv('HOSTSWATCH_TIMEOUT_SECONDS', '3', true); 'ok'" >/dev/null
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV2', 'nas'), ('nDEV1', 'agent-01')]"
fake_set nas.sleep 30
ext_reload
sleep 2.5
check "agent-01 has values while nas is still sampling" test "$(shell_eval "$STATE('nDEV1').sample !== null && $STATE('nDEV2').sample === null")" = true
wait_state_of nDEV2 "s.error !== null" 10
check "nas reads timeout" test "$(row_value nDEV2)" = timeout
check "its shared connection is closed (ssh -O exit nas)" python3 -c '
import json, sys
calls = [json.loads(line)["args"] for line in open(sys.argv[1])]
sys.exit(not any(a[-3:] == ["-O", "exit", "nas"] and any(x.startswith("ControlPath=") for x in a) for a in calls))
' "$HOSTSWATCH_FAKE_DIR/calls.log"

begin "Offline: a pinned device that goes offline reads off and forgets its values" 2
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV2', 'nas')]"
ext_reload
wait_for "$HL_EXT._chips.get('nDEV2')?.value.text === '42%'" 20
fake_status "d['Peer']['k2']['Online'] = False"
menu_open
sleep 1.5
menu_close
check "the chip reads off" test "$(shell_eval "$HL_EXT._chips.get('nDEV2').value.text")" = off
check "its values are forgotten" test "$(shell_eval "$STATE('nDEV2').sample")" = null

begin "Tailscale unavailable: the status line, this device only, pinned chips kept" 2
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV2', 'nas')]"
fake_set tailscale.fail "1 failed to connect to local tailscaled"
ext_reload
menu_open
sleep 1.5
check "the status line gives the reason" \
    test "$(shell_eval "$HL_EXT._statusLabel.text")" = "Tailscale unavailable: failed to connect to local tailscaled"
check "the list holds this device only" test "$(shell_eval "$HL_EXT._devices().length")" = 1
check "this device is named by the host name" test "$(shell_eval "$HL_EXT._devices()[0].name")" = atlas
check "the pinned chip stays, with its stored name and —" \
    test "$(shell_eval "$HL_EXT._chips.get('nDEV2').name.text + ' ' + $HL_EXT._chips.get('nDEV2').value.text")" = "nas —"
pointer_park
menu_shot "$SHOTS/menu-tailscale-down.png"
menu_close
fake_unset tailscale.fail
fake_status "d['BackendState'] = 'Stopped'"
menu_open
sleep 1.5
check "a stopped backend reads Tailscale is Stopped" \
    test "$(shell_eval "$HL_EXT._statusLabel.text")" = "Tailscale unavailable: Tailscale is Stopped"
menu_close

begin "Pins: five pinned devices fill the top bar, and the overflow folds into +N" 2
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV1', 'agent-01'), ('nX1', 'gone-1'), ('nX2', 'gone-2'), ('nX3', 'gone-3'), ('nDEV2', 'nas')]"
fake_values nas '{"memUsedPct": 95}'
ext_reload
wait_for "$STATE('nDEV2').sample !== null" 20
sleep 0.5
menu_open
expand nDEV3
check "with the top bar full, a sixth device's pin action reads Top bar full (5 pinned), insensitive" \
    test "$(shell_eval "(() => {
        const pin = $ENTRY('nDEV3').pin;
        return [pin.caption.text, pin.reactive, pin.can_focus].join('|');
    })()")" = "Top bar full (5 pinned)|false|false"
focus_first
down_to "$ENTRY('nDEV3').row"
stored=$(pins_ids)
key_press p
check "P does nothing on its row" test "$(pins_ids)" = "$stored"
key_press Down
check "Down from its row lands on Open htop" focus_is "$ENTRY('nDEV3').open"
key_press Right
check "Right stays on Open htop: the pin action takes no focus" focus_is "$ENTRY('nDEV3').open"
pointer_park
menu_shot "$SHOTS/menu-actions-full.png"
terminals_set
shell_eval "$HL_EXT._terminal = $HL_EXT._chooseTerminal(); $HL_EXT._render(); 'ok'" >/dev/null
check "with no terminal and 5 pinned, no action of the line is sensitive" \
    test "$(shell_eval "[$ENTRY('nDEV3').open.reactive, $ENTRY('nDEV3').pin.reactive].join('|')")" = "false|false"
down_to "$ENTRY('nDEV3').row"
key_press Down
check "Down from the row skips the line, to the next row" focus_is "$ENTRY('nDEV6').row"
terminals_set ptyxis
check "six chips are made" test "$(shell_eval "$HL_EXT._chipBox.get_n_children()")" = 6
shown=$(shell_eval "$HL_EXT._chipBox.get_children().filter(c => c.visible).length")
check "this device's chip shows first, then the pins in order, as a prefix ($shown shown)" \
    test "$(shell_eval "$HL_EXT._chipBox.get_children().map(c => c.visible ? 1 : 0).join('')")" = \
    "$(python3 -c "import sys; n = int(sys.argv[1]); print('1' * n + '0' * (6 - n))" "$shown")"
check "at least two chips show at 1280 px" test "$shown" -ge 2
check "the ones that do not fit fold into +N ($shown shown)" \
    test "$(shell_eval "$HL_EXT._more.visible && $HL_EXT._moreLabel.text")" = "+$((6 - shown))"
check "a critical device folded away turns +N critical" test "$(level_of "$HL_EXT._more")" = critical
pointer_park
menu_shot "$SHOTS/menu-pins-full.png"
menu_close
panel_strip "$SHOTS/panel-pins-full.png"

nas_children() {
    pgrep -P "$HL_SHELL_PID" -f "/ssh .* nas exec sh" | wc -l
}
begin "Stream: one SSH process serves every sample of a device, and none is left after disable" 2
# Pinned while the extension is off: a pin change on a running one starts a nas stream at once,
# which the reload then kills, and the fake logs it or not depending on how far it got.
shell_eval "Main.extensionManager.disableExtension('$HL_UUID')" >/dev/null
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV2', 'nas')]"
# The Pins scenario left nas pinned: a fake of its stream may still be dying. Truncate the log
# once none is left, and fail loudly if one stays (5 s).
nas_gone() {
    for _ in $(seq 50); do
        test "$(nas_children)" = 0 && return 0
        sleep 0.1
    done
    return 1
}
check "no nas ssh child is left from the Pins scenario" nas_gone
: >"$HOSTSWATCH_FAKE_DIR/calls.log"
ext_reload
wait_for "$STATE('nDEV2').rates?.cpu !== null && $STATE('nDEV2').rates?.cpu !== undefined" 20
first=$(shell_eval "$STATE('nDEV2').updatedAt")
before=$(fake_samples nas)
# Two more samples at the 2 s interval: poll for them instead of a fixed sleep, which a loaded
# host outruns. A stream that stopped still fails, after 15 s.
nas_sampled_twice() {
    for _ in $(seq 150); do
        test "$(fake_samples nas)" -ge $((before + 2)) && return 0
        sleep 0.1
    done
    return 1
}
nas_sampled_twice || true
check "nas sampled again ($before, then $(fake_samples nas) samples)" test "$(fake_samples nas)" -ge $((before + 2))
check "its values refreshed" test "$(shell_eval "$STATE('nDEV2').updatedAt > $first")" = true
check "from one ssh process in all ($(fake_count nas) started)" test "$(fake_count nas)" = 1
check "one ssh child of the shell for nas ($(nas_children))" test "$(nas_children)" = 1
shell_eval "Main.extensionManager.disableExtension('$HL_UUID')" >/dev/null
sleep 1
check "no ssh child is left after disable" test "$(nas_children)" = 0
shell_eval "Main.extensionManager.enableExtension('$HL_UUID')" >/dev/null
wait_for "Main.extensionManager.lookup('$HL_UUID')?.state === 1"
wait_for "$STATE('nDEV2').sample !== null" 20
gsettings set "$HL_SCHEMA" pinned-devices "@a(ss) []"
sleep 1
check "a device no longer sampled has its ssh process killed" test "$(nas_children)" = 0

# --- Top processes (MON2-P1) --------------------------------------------------------------------
LINES="$ENTRY('local').details.processLines"
# The text of a column of the Processes lines, comma separated.
proc_col() {
    shell_eval "$LINES.map(l => l.$1.text).join('|')"
}
# The bold parts of a label, as the details check above reads them.
BOLD_JS="const Pango = imports.gi.Pango;
    const bold = l => (l.clutter_text.get_layout().get_attributes()?.get_attributes() ?? [])
        .filter(a => a.as_int()?.value === Pango.Weight.BOLD)
        .map(a => new TextDecoder().decode(new TextEncoder().encode(l.text).slice(a.start_index, a.end_index)))
        .join(',');"

begin "Processes: this device's details list its top 3 in the script's order, numbers in bold" 2
wait_state "s.sample !== null"
menu_open
expand local
check "the names, in the order of the section" test "$(proc_col name)" = "firefox|Web Content|gnome-shell"
check "the PIDs" test "$(proc_col pid)" = "4021|4388|1873"
check "the sizes and the percents of MemTotal" test "$(proc_col size)" = "4.2 GiB · 13%|2.3 GiB · 7%|892 MiB · 3%"
check "the caption sits on the first line" test "$(shell_eval "$LINES.map(l => l.caption.text).join('|')")" = "Processes||"
check "the sizes share their right edge, the PIDs theirs, each label as wide as its text" test "$(shell_eval "(() => {
    const right = a => Math.round(a.get_transformed_position()[0] + a.get_transformed_size()[0]);
    const lines = $LINES;
    return lines.length === 3 && new Set(lines.map(l => right(l.size))).size === 1
        && new Set(lines.map(l => right(l.pid))).size === 1
        && lines.every(l => Math.round(l.size.width) === Math.round(l.size.get_preferred_width(-1)[1]));
})()")" = true
check "only the numbers of the sizes are bold, not the names or the PIDs" test "$(shell_eval "(() => {
    $BOLD_JS
    return [...$LINES.map(l => bold(l.size)), $LINES.map(l => bold(l.name) + bold(l.pid)).join('')].join('|');
})()")" = "4.2,13%|2.3,7%|892,3%|"
check "the PIDs are dimmed" test "$(shell_eval "$LINES.every(l => l.pid.opacity === 170)")" = true
pointer_park
menu_shot "$SHOTS/menu-processes.png"
menu_close

begin "Processes: a name is plain text, never markup, and one past 24 characters is ellipsized" 2
fake_values local '{"processes": ["900 12 <b>x</b>", "800 13 a&amp;b", "700 14 abcdefghijklmnopqrstuvwxyz"]}'
ext_reload
wait_state "s.sample !== null"
menu_open
expand local
check "the markup of a name reads as written" test "$(proc_col name)" = "<b>x</b>|a&amp;b|abcdefghijklmnopqrstuvw…"
check "no name is read as markup, and none is bold" test "$(shell_eval "(() => {
    $BOLD_JS
    return $LINES.every(l => !l.name.clutter_text.use_markup && bold(l.name) === '');
})()")" = true
menu_close

begin "Processes: a line that does not read makes this device's Processes n/a, and its sample does not fail" 2
fake_values local '{"processes": ["500 1 first", "12.3m 10 x", "100 11 y"]}'
ext_reload
wait_state "s.sample !== null"
menu_open
expand local
check "the line reads Processes n/a" test "$(proc_col name)" = "n/a"
check "the sample did not fail" test "$(shell_eval "$LOCAL.error === null && $LOCAL.sample.processes === null")" = true
check "the other lines still show" test "$(shell_eval "$DETAILS.memory.text.text.length > 0")" = true
menu_close

begin "Processes: stale values keep their processes, at 60% opacity" 2
wait_state "s.sample !== null"
fake_set local.fail "1 oops"
wait_state "s.stale"
menu_open
expand local
check "the details are at 60% opacity with their 3 processes" test "$(shell_eval "$DETAILS.values.opacity === 153
    && $DETAILS.processes.visible && $LINES.length === 3")" = true
menu_close

begin "Processes: a remote device lists its top 3 too, and reads n/a on a BusyBox line" 2
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV2', 'nas')]"
fake_values nas '{"memTotalGiB": 16}'
ext_reload
wait_for "$STATE('nDEV2').sample !== null" 20
menu_open
expand nDEV2
NLINES="$ENTRY('nDEV2').details.processLines"
check "its names, PIDs, and sizes (over its own 16 GiB)" test "$(shell_eval "$NLINES.map(l => [l.name.text, l.pid.text, l.size.text].join(' ')).join('|')")" = \
    "firefox 4021 4.2 GiB · 26%|Web Content 4388 2.3 GiB · 14%|gnome-shell 1873 892 MiB · 5%"
check "its sizes share their right edge" test "$(shell_eval "new Set($NLINES.map(l =>
    Math.round(l.size.get_transformed_position()[0] + l.size.get_transformed_size()[0]))).size === 1")" = true
menu_close
fake_values nas '{"processes": ["12.3m 1 x"]}'
ext_reload
wait_for "$STATE('nDEV2').sample !== null" 20
menu_open
expand nDEV2
check "a 12.3m line reads Processes n/a" test "$(shell_eval "$NLINES.map(l => l.name.text).join('|')")" = "n/a"
check "and its sample did not fail" test "$(shell_eval "$STATE('nDEV2').error === null")" = true
menu_close

# --- Open htop (MON2-P2) ------------------------------------------------------------------------
# The text of the fixed scripts, as the spec gives them: the arrays below are checked against it.
HOLD_TEXT='"$@"; s=$?; [ "$s" -eq 0 ] || { printf '"'"'\n%s exited with %s. Press Enter to close.\n'"'"' "$1" "$s"; read -r _; }; exit 0'
HTOP_TEXT='export LC_ALL=C; command -v htop >/dev/null 2>&1 && exec htop --sort-key PERCENT_MEM; top -o +%MEM 2>/dev/null || exec top'
OPEN="$ENTRY('local').open"
TERMLOG=$HOSTSWATCH_FAKE_DIR/terminal.log
term_count() {
    wc -l <"$TERMLOG" 2>/dev/null || echo 0
}
# Waits until the fake terminal has run $1 times in all.
wait_terminal() {
    local _
    for _ in $(seq 100); do
        [[ $(term_count) -ge $1 ]] && return 0
        sleep 0.2
    done
    echo "Timed out waiting for terminal run $1"
    HL_FAILURES=$((HL_FAILURES + 1))
    return 1
}
# A field of the Nth run of the fake terminal, as a Python expression on its record `r`.
term_get() {
    python3 -c 'import json, sys
r = json.loads(open(sys.argv[1]).read().splitlines()[int(sys.argv[2]) - 1])
print(eval(sys.argv[3]))' "$TERMLOG" "$1" "$2"
}
# The arguments of the Nth run, and the same words as JSON.
term_argv() {
    term_get "$1" "json.dumps(r['argv'])"
}
json_args() {
    python3 -c 'import json, sys; print(json.dumps(sys.argv[1:]))' "$@"
}
notices() {
    shell_eval "Main.messageTray.getSources().flatMap(s => s.notifications).map(n => n.title + ': ' + n.body).join('|')"
}
clear_notices() {
    shell_eval "Main.messageTray.getSources().forEach(s => s.destroy()); 'ok'" >/dev/null
}
# The program for this device and for agent-01, after the terminal's own arguments.
LOCAL_PROGRAM=(sh -c "$HOLD_TEXT" hostswatch sh -c "$HTOP_TEXT")
REMOTE_PROGRAM=(sh -c "$HOLD_TEXT" hostswatch ssh -t -o BatchMode=no -o ClearAllForwardings=yes -o ForwardAgent=no
    -o ForwardX11=no -o PermitLocalCommand=no agent-01 "exec sh -c '$HTOP_TEXT'")
# Opens the menu with a device expanded.
open_expanded() {
    menu_open
    expand "$1"
}

begin "Open htop: the pointer closes the menu, then runs the terminal with the program for this device" 2
wait_state "s.sample !== null"
open_expanded local
check "the button reads Open htop, sensitive, in the line right below the details" test "$(shell_eval "(() => {
    const children = $HL_EXT._list.box.get_children();
    const item = $ENTRY('local').actions;
    return [$OPEN.caption.text, $OPEN.reactive, item.visible,
        children.indexOf(item) === children.indexOf($DETAILS.item) + 1].join('|');
})()")" = "Open htop|true|true|true"
pointer_park
menu_shot "$SHOTS/menu-htop.png"
pointer_click "$OPEN"
wait_terminal 1
check "the item's label is its accessible label" test "$(shell_eval "$OPEN.accessible_name === $OPEN.caption.text")" = true
check "the fake terminal ran once, the automatic ptyxis, with its arguments and the program" \
    test "$(term_get 1 "r['name']"):$(term_argv 1)" = "ptyxis:$(json_args --new-window -- "${LOCAL_PROGRAM[@]}")"
check "the menu was closed when it ran" test "$(term_get 1 "r['menuOpen']")" = False
check "it ran in the home directory" test "$(term_get 1 "r['cwd']")" = "$HOME"
check "with the activation token or startup ID of a Shell launch" test "$(term_get 1 "r['activation']")" = True
check "the menu is closed" test "$(shell_eval "$HL_EXT._indicator.menu.isOpen")" = false
check "nothing was notified" test "$(notices)" = ""

begin "Open htop: the keyboard does the same, for another device" 2
# A Linux device whose name is not a valid SSH target: only the name rule keeps it unwatched.
fake_status "d['Peer']['k6']['OS'] = 'linux'"
ext_reload
menu_open
expand nDEV1
wait_for "$HL_EXT._sampler.state('nDEV1').sample !== null" 20
shell_eval "$ENTRY('nDEV1').open.grab_key_focus(); 'ok'" >/dev/null
sleep 0.3
check "the item can take the key focus, and holds it" test "$(shell_eval "$ENTRY('nDEV1').open.can_focus && $ENTRY('nDEV1').open.has_key_focus()")" = true
key_press Return
wait_terminal 1
check "the fake terminal ran with the ssh program for the device" \
    test "$(term_argv 1)" = "$(json_args --new-window -- "${REMOTE_PROGRAM[@]}")"
check "the menu was closed when it ran" test "$(term_get 1 "r['menuOpen']")" = False
check "the menu is closed" test "$(shell_eval "$HL_EXT._indicator.menu.isOpen")" = false
# A device that cannot be watched has no item; even if one were activated, no name that is not a
# valid SSH target reaches ssh.
check "the action line of a device with no SSH name is hidden, and its button yet reactive" \
    test "$(shell_eval "[$ENTRY('nDEV6').actions.visible, $ENTRY('nDEV6').open.reactive].join('|')")" = "false|true"
shell_eval "$ENTRY('nDEV6').open.emit('clicked', 0); 'ok'" >/dev/null
sleep 1
check "activating it anyway runs nothing" test "$(term_count)" = 1

begin "Open htop: the terminal is spawned only once the menu has closed" 2
wait_state "s.sample !== null"
open_expanded local
# A menu that refuses to close: the activation closes it, and nothing may run before it has.
shell_eval "globalThis.__menuClose = $HL_EXT._indicator.menu.close; $HL_EXT._indicator.menu.close = () => {}; 'ok'" >/dev/null
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
sleep 1.5
check "with the menu still open, no terminal has run" test "$(term_count)" = 0
shell_eval "delete $HL_EXT._indicator.menu.close; $HL_EXT._indicator.menu.close(); 'ok'" >/dev/null
wait_terminal 1
check "once it closes, the terminal runs, with the menu closed" test "$(term_get 1 "r['menuOpen']")" = False

begin "Open htop: an activation whose menu has not closed when the extension is disabled opens nothing" 2
wait_state "s.sample !== null"
open_expanded local
shell_eval "$HL_EXT._indicator.menu.close = () => {}; 'ok'" >/dev/null
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
# The real close comes back: the shell closes the menu itself while it destroys it, which must not
# open the terminal.
shell_eval "delete $HL_EXT._indicator.menu.close; Main.extensionManager.disableExtension('$HL_UUID')" >/dev/null
sleep 2
check "no terminal ran" test "$(term_count)" = 0
shell_eval "Main.extensionManager.enableExtension('$HL_UUID')" >/dev/null
wait_for "Main.extensionManager.lookup('$HL_UUID')?.state === 1"

begin "Open htop: a relative directory of the search path is made absolute" 2
wait_state "s.sample !== null"
shell_eval "GLib.setenv('HOSTSWATCH_TERMINAL_PATH', '$(python3 -c 'import os, sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))' "$HOSTSWATCH_TERMINAL_PATH" "$(shell_eval "GLib.get_current_dir()")")', true); 'ok'" >/dev/null
check "the search path is relative now" test "$(shell_eval "GLib.getenv('HOSTSWATCH_TERMINAL_PATH')[0] !== '/'")" = true
ext_reload
open_expanded local
check "the terminal is found through the relative entry" test "$(shell_eval "[$OPEN.reactive, $OPEN.caption.text].join('|')")" = "true|Open htop"
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
wait_terminal 1
check "and it is run by its absolute path" test "$(term_get 1 "r['exe']")" = "$HOSTSWATCH_TERMINAL_PATH/ptyxis"
shell_eval "GLib.setenv('HOSTSWATCH_TERMINAL_PATH', '$HOSTSWATCH_TERMINAL_PATH', true); 'ok'" >/dev/null

begin "Open htop: the item shows while the first sample runs, after a failed first sample, and with stale values" 2
fake_set local.sleep 4
ext_reload
open_expanded local
check "while the first sample runs: the details read Sampling… and the item is there" test "$(shell_eval "[$DETAILS.sampling.visible, $ENTRY('local').actions.visible, $OPEN.reactive, $OPEN.caption.text].join('|')")" = "true|true|true|Open htop"
pointer_park
menu_shot "$SHOTS/menu-htop-sampling.png"
menu_close
begin "Open htop: after a failed first sample"
fake_set local.fail "2 sh: boom"
ext_reload
wait_state "s.error !== null"
open_expanded local
check "the error shows and the item is there" test "$(shell_eval "[$DETAILS.error.visible, $ENTRY('local').actions.visible, $OPEN.reactive, $OPEN.caption.text].join('|')")" = "true|true|true|Open htop"
pointer_park
menu_shot "$SHOTS/menu-htop-failed.png"
terminals_set ptyxis
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
wait_terminal 1
check "it still opens the terminal, where the error can be answered" test "$(term_get 1 "r['name']")" = ptyxis
begin "Open htop: with stale values" 2
wait_state "s.sample !== null"
fake_set local.fail "1 oops"
wait_state "s.stale"
open_expanded local
check "the stale details and the item are there" test "$(shell_eval "[$DETAILS.updated.visible, $ENTRY('local').actions.visible, $OPEN.reactive].join('|')")" = "true|true|true"
pointer_park
menu_shot "$SHOTS/menu-htop-stale.png"
menu_close
check "the action line goes with the details when the device is collapsed" test "$(shell_eval "(() => {
    $HL_EXT._expanded = null; $HL_EXT._render();
    return [$DETAILS.item.visible, $ENTRY('local').actions.visible].join('|');
})()")" = "false|false"

begin "Open htop: the automatic choice follows the table's order"
names=(xdg-terminal-exec ptyxis gnome-terminal kgx)
args=("" "--new-window --" "--" "--")
for i in 0 1 2 3; do
    # Every terminal from this one on is installed: the first of the table wins.
    terminals_set "${names[@]:i}"
    open_expanded local
    shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
    wait_terminal $((i + 1))
    # shellcheck disable=SC2086
    check "with ${names[i]} the first found, it runs with ${args[i]:-no argument} before the program" \
        test "$(term_get $((i + 1)) "r['name']"):$(term_argv $((i + 1)))" = "${names[i]}:$(json_args ${args[i]} "${LOCAL_PROGRAM[@]}")"
done

begin "Open htop: a set Terminal command with quotes replaces the automatic choice"
ln -sf "$HL_ROOT/scripts/fake-terminal" "$WORK/bin/kitty"
gsettings set "$HL_SCHEMA" terminal-command "kitty --title 'two words' --"
sleep 0.5
open_expanded local
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
wait_terminal 1
check "the set command runs, split by GLib's shell parser, before the program" \
    test "$(term_get 1 "r['name']"):$(term_argv 1)" = "kitty:$(json_args --title 'two words' -- "${LOCAL_PROGRAM[@]}")"
check "and the automatic ptyxis did not" test "$(term_count)" = 1

begin "Open htop: an unclosed quote counts as no terminal"
gsettings set "$HL_SCHEMA" terminal-command "kitty --title 'x"
sleep 0.5
open_expanded local
check "the item is insensitive and reads no terminal found" test "$(shell_eval "[$OPEN.reactive, $OPEN.caption.text].join('|')")" = "false|Open htop: no terminal found"
pointer_park
menu_shot "$SHOTS/menu-no-terminal.png"
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
sleep 1
check "activating it runs nothing" test "$(term_count)" = 0
check "the menu stays open" test "$(shell_eval "$HL_EXT._indicator.menu.isOpen")" = true
menu_close

begin "Open htop: a command that splits into nothing, and a search path with no terminal"
gsettings set "$HL_SCHEMA" terminal-command "   "
sleep 0.5
open_expanded local
check "a blank command is no terminal" test "$(shell_eval "[$OPEN.reactive, $OPEN.caption.text].join('|')")" = "false|Open htop: no terminal found"
menu_close
gsettings reset "$HL_SCHEMA" terminal-command
terminals_set
open_expanded local
check "an empty search path finds none: the item is insensitive" test "$(shell_eval "[$OPEN.reactive, $OPEN.caption.text].join('|')")" = "false|Open htop: no terminal found"
menu_close
terminals_set kgx
open_expanded local
check "a terminal installed since is found when the menu opens" test "$(shell_eval "[$OPEN.reactive, $OPEN.caption.text].join('|')")" = "true|Open htop"
menu_close

begin "Open htop: a terminal that cannot start, or exits with 1 at once, is notified"
clear_notices
gsettings set "$HL_SCHEMA" terminal-command "nonesuch-terminal --"
sleep 0.5
open_expanded local
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
wait_for "Main.messageTray.getSources().flatMap(s => s.notifications).length > 0" 10
check "a missing program shows the notification with the error" \
    grep -qE '^Hostswatch: could not open a terminal: .*nonesuch-terminal' <<<"$(notices)"
clear_notices
gsettings reset "$HL_SCHEMA" terminal-command
fake_set terminal.exit 1
sleep 0.5
open_expanded local
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
wait_for "Main.messageTray.getSources().flatMap(s => s.notifications).length > 0" 10
check "a fake that exits with 1 at once shows the notification with the status" \
    grep -qE '^Hostswatch: could not open a terminal: .*code 1' <<<"$(notices)"

begin "Open htop: an exit with 1 after 6 seconds is the window closing, and exit 0 is quiet"
clear_notices
fake_set terminal.exit 1
fake_set terminal.delay 6
open_expanded local
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
wait_terminal 1
sleep 9
check "a fake that exits with 1 after 6 s shows none" test "$(notices)" = ""
fake_unset terminal.exit
fake_unset terminal.delay
open_expanded local
shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
wait_terminal 2
sleep 2
check "a fake that exits with 0 shows none" test "$(notices)" = ""

begin "Open htop: disabling the extension leaves the terminal running and notifies nothing"
clear_notices
fake_set terminal.hold 1
for after in disable reload; do
    rm -f "$HOSTSWATCH_FAKE_DIR/terminal.pid"
    open_expanded local
    shell_eval "$OPEN.emit('clicked', 0); 'ok'" >/dev/null
    for _ in $(seq 50); do
        [[ -s $HOSTSWATCH_FAKE_DIR/terminal.pid ]] && break
        sleep 0.2
    done
    pid=$(cat "$HOSTSWATCH_FAKE_DIR/terminal.pid")
    if [[ $after == disable ]]; then
        shell_eval "Main.extensionManager.disableExtension('$HL_UUID')" >/dev/null
    else
        ext_reload
    fi
    sleep 1
    check "after $after, the terminal is still running" kill -0 "$pid"
    kill -9 "$pid"
    sleep 2
    check "after $after, its death notifies nothing" test "$(notices)" = ""
    [[ $after == disable ]] && { shell_eval "Main.extensionManager.enableExtension('$HL_UUID')" >/dev/null; wait_for "Main.extensionManager.lookup('$HL_UUID')?.state === 1"; }
done

# --- Preferences: the Terminal group ----------------------------------------------------------
prefs_shot() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
        --method org.gnome.Shell.Screenshot.ScreenshotWindow true false false "$1" >/dev/null
}
# The number of pixels that differ between two screenshots in the area $3 (WxH+X+Y).
diff_pixels() {
    magick "$1" "$2" -alpha off -crop "$3" +repage -compose difference -composite -threshold 0 -colorspace Gray \
        -format '%[fx:round(mean*w*h)]' info:
}
# The number of pixels of a screenshot in the colour of an invalid entry.
red_pixels() {
    magick "$1" -alpha off -fuzz 12% -fill black +opaque '#ff7b63' -fill white -opaque '#ff7b63' -colorspace Gray \
        -format '%[fx:round(mean*w*h)]' info:
}

begin "Preferences: the Terminal group shows the automatic choice and the error under an unclosed quote" 2
gnome-extensions prefs "$HL_UUID" >/dev/null 2>&1 &
wait_for "!!$PREFS" 90
# Maximized, so the whole page shows without scrolling.
shell_eval "$PREFS.maximize(); $PREFS.activate(global.get_current_time()); 'ok'" >/dev/null
sleep 2
prefs_shot "$SHOTS/prefs-terminal-auto.png"
check "automatic with ptyxis found: no invalid entry" test "$(red_pixels "$SHOTS/prefs-terminal-auto.png")" = 0
# The preferences window chooses again when the setting changes: make it change and change back.
rechoose() {
    gsettings set "$HL_SCHEMA" terminal-command "x"
    sleep 0.5
    gsettings reset "$HL_SCHEMA" terminal-command
    sleep 1
}
terminals_set kgx
rechoose
prefs_shot "$SHOTS/prefs-terminal-kgx.png"
# The Terminal group starts at about 650 px from the top of the maximized window.
check "the page above the Terminal group does not change with the terminal found" \
    test "$(diff_pixels "$SHOTS/prefs-terminal-auto.png" "$SHOTS/prefs-terminal-kgx.png" 1260x640+0+0)" = 0
check "the placeholder and the line under it follow the terminal found (kgx, not ptyxis)" \
    test "$(diff_pixels "$SHOTS/prefs-terminal-auto.png" "$SHOTS/prefs-terminal-kgx.png" 1280x1168+0+0)" -gt 100
# The line under the field, where the command run, or the reason it is no terminal, is written.
SUBTITLE=290x60+366+668
check "the line under the field names the terminal found" \
    test "$(diff_pixels "$SHOTS/prefs-terminal-auto.png" "$SHOTS/prefs-terminal-kgx.png" $SUBTITLE)" -gt 100
gsettings set "$HL_SCHEMA" terminal-command "kitty --title 'x"
sleep 1
prefs_shot "$SHOTS/prefs-terminal-bad.png"
check "an unclosed quote marks the entry as invalid" test "$(red_pixels "$SHOTS/prefs-terminal-bad.png")" -gt 50
gsettings set "$HL_SCHEMA" terminal-command "alacritty -e"
sleep 1
prefs_shot "$SHOTS/prefs-terminal-set.png"
check "a command that splits is valid again" test "$(red_pixels "$SHOTS/prefs-terminal-set.png")" = 0
check "and the line under the field changes from the error to the command run" \
    test "$(diff_pixels "$SHOTS/prefs-terminal-bad.png" "$SHOTS/prefs-terminal-set.png" $SUBTITLE)" -gt 100
terminals_set
rechoose
prefs_shot "$SHOTS/prefs-terminal-none.png"
check "with no terminal found the placeholder and the line change" \
    test "$(diff_pixels "$SHOTS/prefs-terminal-kgx.png" "$SHOTS/prefs-terminal-none.png" 1280x1168+0+0)" -gt 100
check "the line under the field says that none was found" \
    test "$(diff_pixels "$SHOTS/prefs-terminal-kgx.png" "$SHOTS/prefs-terminal-none.png" $SUBTITLE)" -gt 100
shell_eval "$PREFS.delete(global.get_current_time()); 'ok'" >/dev/null
sleep 1

begin "Preferences: the pinned devices group lists the pins and unpins"
gsettings set "$HL_SCHEMA" pinned-devices "[('nDEV1', 'agent-01'), ('nDEV2', 'nas')]"
gnome-extensions prefs "$HL_UUID" >/dev/null 2>&1 &
wait_for "!!$PREFS" 90
shell_eval "$PREFS.activate(global.get_current_time()); 'ok'" >/dev/null
sleep 1.5
# Scroll the page to its end, where the pinned devices group is.
read -r px py pw ph <<<"$(shell_eval "(r => [r.x, r.y, r.width, r.height].join(' '))($PREFS.get_frame_rect())")"
pointer_scroll_at $((px + pw / 2)) $((py + ph / 2)) 15
gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell/Screenshot \
    --method org.gnome.Shell.Screenshot.ScreenshotWindow true false false "$SHOTS/prefs-pinned.png" >/dev/null
shell_eval "$PREFS.delete(global.get_current_time()); 'ok'" >/dev/null
sleep 1

# --- SSH devices (SSH-P2) -----------------------------------------------------------------------
# Directories of fakes for HOSTSWATCH_COMMAND_PATH, in place of PATH: `ssh` only, so `tailscale` is
# not found, and `ssh` with a `tailscale` that a scenario then removes.
SSH_ONLY=$WORK/ssh-only
GONE_BIN=$WORK/gone-bin
mkdir -p "$SSH_ONLY" "$GONE_BIN"
ln -s "$HL_ROOT/scripts/fake-collect" "$SSH_ONLY/ssh"
ln -s "$HL_ROOT/scripts/fake-collect" "$GONE_BIN/ssh"
ln -s "$HL_ROOT/scripts/fake-tailscale" "$GONE_BIN/tailscale"
# Sets the directory the extension finds ssh and tailscale in, and makes sure the shell took it.
use_commands() {
    local _
    for _ in 1 2 3 4 5; do
        shell_eval "GLib.setenv('HOSTSWATCH_COMMAND_PATH', '$1', true); 'ok'" >/dev/null
        [[ $(shell_eval "GLib.getenv('HOSTSWATCH_COMMAND_PATH')") == "$1" ]] && return 0
        sleep 1
    done
    echo "The shell did not take HOSTSWATCH_COMMAND_PATH=$1"
    HL_FAILURES=$((HL_FAILURES + 1))
}
ssh_declare() {
    gsettings set "$HL_SCHEMA" ssh-devices "$1"
}
# What the extension reads of the setting, written from the shell as another process would.
ssh_write() {
    shell_eval "$HL_EXT._settings.set_strv('ssh-devices', $1); 'ok'" >/dev/null
}
row_text() {
    shell_eval "(r => r.nameLabel.text + r.tagLabel.text)($ENTRY('$1').row)"
}
dot_online() {
    shell_eval "$ENTRY('$1').row.dot.has_style_class_name('hostswatch-online')"
}
status_text() {
    shell_eval "$HL_EXT._statusItem.visible ? $HL_EXT._statusLabel.text : 'hidden'"
}
# The fake runs as `ssh`, so its command line holds the options of a sample, not its own name.
ssh_child_running() {
    pgrep -P "$HL_SHELL_PID" -f 'BatchMode=yes' >/dev/null
}
# Waits until the shell has no ssh child, for up to 6 seconds.
wait_no_ssh_child() {
    local _
    for _ in $(seq 30); do
        ssh_child_running || return 0
        sleep 0.2
    done
    return 1
}

begin "SSH devices: tailscale not found, two SSH devices are listed, sampled, and tagged, with no status line" 2
use_commands "$SSH_ONLY"
ssh_declare "['forge', 'lab.example.org']"
fake_values forge '{"memUsedPct": 42}'
fake_values lab.example.org '{"memUsedPct": 91}'
# The calls of the instance that begin started, with tailscale on its path, are not this one's.
sleep 1
: >"$HOSTSWATCH_FAKE_DIR/calls.log"
ext_reload
menu_open
wait_for "$STATE('ssh:forge').sample !== null && $STATE('ssh:lab.example.org').sample !== null" 20
check "the extension did not find tailscale" test "$(shell_eval "$HL_EXT._tailscale")" = null
check "so the menu shows no status line" test "$(status_text)" = hidden
check "tailscale was never run" test "$(fake_count tailscale)" = 0
check "the list is this device, then the SSH devices by name" \
    test "$(shell_eval "$HL_EXT._devices().map(d => d.name).join(',')")" = "atlas,forge,lab.example.org"
check "both rows read <name> · ssh" \
    test "$(row_text ssh:forge)|$(row_text ssh:lab.example.org)" = "forge · ssh|lab.example.org · ssh"
check "the tag is dim" test "$(shell_eval "$ENTRY('ssh:forge').row.tagLabel.opacity")" = 170
check "the rows show the values of the fake" \
    test "$(row_value ssh:forge) $(row_value ssh:lab.example.org)" = "13.4 / 32.0 GiB 29.1 / 32.0 GiB"
check "their dots are green after a sample" test "$(dot_online ssh:forge)$(dot_online ssh:lab.example.org)" = truetrue
check "each device got its own stream, started with its SSH name" \
    test "$(fake_count forge)$(fake_count lab.example.org)" = 11
check "no row says off or last seen" \
    bash -c "! grep -qE 'off|last seen' <<<'$(menu_texts)'"
expand ssh:forge
pointer_park
menu_shot "$SHOTS/menu-ssh.png"
menu_close
ssh_declare "@as []"
sleep 0.5
check "with no SSH device declared, the status line shows again" \
    test "$(status_text)" = "Tailscale unavailable: tailscale not found"

begin "SSH devices: a tailscale that goes missing after the enable reads the same way" 2
use_commands "$GONE_BIN"
ssh_declare "['forge']"
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null" 20
check "tailscale answers while it is there: no status line" test "$(status_text)" = hidden
rm "$GONE_BIN/tailscale"
shell_eval "$HL_EXT._readStatus(); 'ok'" >/dev/null
wait_for "$HL_EXT._status.missing === true" 20
check "the tailnet devices are forgotten, the SSH device stays listed" \
    test "$(shell_eval "$HL_EXT._devices().map(d => d.name).join(',')")" = "atlas,forge"
before=$(shell_eval "$STATE('ssh:forge').updatedAt")
sleep 5
check "the SSH device is still sampled, and its samples still read" \
    test "$(shell_eval "$STATE('ssh:forge').updatedAt > $before")" = true
check "the tailnet devices lose their values and their stream" \
    test "$(shell_eval "$STATE('nDEV2').sample")" = null
check "no ssh child of the tailnet device is left" bash -c "
    for _ in \$(seq 30); do pgrep -P $HL_SHELL_PID -f ' nas exec sh' >/dev/null || exit 0; sleep 0.2; done; exit 1"
check "a start that fails with a missing executable hides the line while an SSH device is declared" \
    test "$(status_text)" = hidden
ssh_declare "@as []"
sleep 0.5
check "and shows it with none" test "$(status_text)" = "Tailscale unavailable: tailscale not found"
ln -s "$HL_ROOT/scripts/fake-tailscale" "$GONE_BIN/tailscale"
menu_close

begin "SSH devices: tailscale failing for any other reason shows the line, and the SSH devices stay" 2
ssh_declare "['forge']"
fake_set tailscale.fail "1 tailscale not found in the container"
ext_reload
menu_open
wait_for "$STATE('ssh:forge').sample !== null" 20
check "the line shows, the reason never read from its text" \
    test "$(status_text)" = "Tailscale unavailable: tailscale not found in the container"
check "the list is this device and the SSH device" \
    test "$(shell_eval "$HL_EXT._devices().map(d => d.name).join(',')")" = "atlas,forge"
check "the SSH device is sampled" test "$(row_value ssh:forge)" = "13.4 / 32.0 GiB"
menu_close

begin "SSH devices: a tailnet device and an SSH device of the same name are two rows; pinning one leaves the other" 2
ssh_declare "['nas']"
ext_reload
menu_open
wait_for "$STATE('nDEV2').sample !== null && $STATE('ssh:nas').sample !== null" 20
check "both are listed, the tailnet one first, the second tagged ssh" \
    test "$(shell_eval "(() => { const ids = $HL_EXT._devices().map(d => d.id);
        return [ids.indexOf('nDEV2') + 1 === ids.indexOf('ssh:nas'), $ENTRY('nDEV2').row.tagLabel.text,
            $ENTRY('ssh:nas').row.tagLabel.text].join('|'); })()")" = "true|| · ssh"
check "each has its own stream" test "$(fake_count nas)" -ge 2
expand ssh:nas
pointer_click "$ENTRY('ssh:nas').pin"
sleep 0.5
check "pinning the SSH device stores its own ID" test "$(pins_ids)" = "[('ssh:nas', 'nas')]"
check "the tailnet device is not pinned" \
    test "$(shell_eval "$HL_EXT._devices().find(d => d.id === 'nDEV2').pinned")" = false
check "its pin action still reads Pin to top bar" test "$(shell_eval "$ENTRY('nDEV2').pin.caption.text")" = "Pin to top bar"
check "the chip is the SSH device's" test "$(shell_eval "[...$HL_EXT._chips.keys()].join(',')")" = "local,ssh:nas"
expand nDEV2
pointer_click "$ENTRY('nDEV2').pin"
sleep 0.5
check "pinning the tailnet device leaves the SSH pin, after it" \
    test "$(pins_ids)" = "[('ssh:nas', 'nas'), ('nDEV2', 'nas')]"
check "both read nas in the Pinned devices, in pin order" \
    test "$(shell_eval "$HL_EXT._pins().map(([id, name]) => id + ':' + name).join(',')")" = "ssh:nas:nas,nDEV2:nas"
ssh_declare "@as []"
sleep 0.5
check "removing the SSH device removes its pin and keeps the tailnet one" test "$(pins_ids)" = "[('nDEV2', 'nas')]"
ssh_declare "['nas']"
sleep 0.5
check "declaring a name moves no pin" test "$(pins_ids)" = "[('nDEV2', 'nas')]"
check "and gives none to the SSH device" \
    test "$(shell_eval "$HL_EXT._devices().map(d => d.id + ':' + d.pinned).filter(t => /nas|nDEV2/.test(t)).join(',')")" = "nDEV2:true,ssh:nas:false"
menu_close

begin "SSH devices: at enable, a pin of an SSH device that is no longer declared is removed" 2
ssh_declare "['forge']"
gsettings set "$HL_SCHEMA" pinned-devices "[('ssh:gone', 'gone'), ('ssh:forge', 'forge'), ('nDEV2', 'nas')]"
ext_reload
sleep 1
check "only the declared SSH device and the tailnet device stay pinned" \
    test "$(pins_ids)" = "[('ssh:forge', 'forge'), ('nDEV2', 'nas')]"
gsettings set "$HL_SCHEMA" ssh-devices "['other']"
sleep 0.5
check "a change made by another process removes the pin of the name that left" \
    test "$(pins_ids)" = "[('nDEV2', 'nas')]"
check "and its chip" test "$(shell_eval "[...$HL_EXT._chips.keys()].join(',')")" = "local,nDEV2"

begin "SSH devices: pinned, then removed: the chip and the running sample go; declared again, it starts over" 4
ssh_declare "['forge']"
ext_reload
menu_open
wait_for "$STATE('ssh:forge').sample !== null" 20
expand ssh:forge
pointer_click "$ENTRY('ssh:forge').pin"
sleep 0.5
check "pinning an SSH device adds its chip, named by its SSH name" \
    test "$(shell_eval "$HL_EXT._chips.get('ssh:forge').name.text + ' ' + $HL_EXT._chips.get('ssh:forge').value.text")" = "forge 42%"
pointer_park
panel_shot "$SHOTS/panel-ssh-pinned.png"
menu_close
fake_set forge.sleep 30
# The next block of the stream is a sample that runs: it never answers.
wait_for "$STATE('ssh:forge').sampling" 20
check "its stream runs as an ssh child of the shell" ssh_child_running
ssh_write "[]"
sleep 0.5
check "removing the device removes its chip" test "$(shell_eval "$HL_EXT._chips.has('ssh:forge')")" = false
check "and its pin" test "$(pins_ids)" = "@a(ss) []"
check "the sample that ran leaves no child process" wait_no_ssh_child
check "its values are forgotten" test "$(shell_eval "$STATE('ssh:forge').sample")" = null
fake_values forge '{"memUsedPct": 60}'
menu_open
fake_set forge.sleep 2
ssh_write "['forge']"
sleep 0.5
check "declared again, it reads … with no values" test "$(row_value ssh:forge)" = "…"
fake_unset forge.sleep
wait_for "$STATE('ssh:forge').sample !== null" 20
check "its first sample shows fresh values" test "$(row_value ssh:forge)" = "19.2 / 32.0 GiB"
check "with no rate before its second sample" test "$(shell_eval "$STATE('ssh:forge').rates?.cpu ?? null")" = null
wait_for "$STATE('ssh:forge').rates?.cpu != null" 20
check "which gives one" test "$(shell_eval "$STATE('ssh:forge').rates.cpu != null")" = true
menu_close

begin "SSH devices: a failing device reads a grey dot and its error; Open htop passes a name that holds a dot" 2
ssh_declare "['forge', 'lab.example.org']"
fake_set lab.example.org.sleep 30
ext_reload
menu_open
wait_for "$STATE('ssh:forge').sample !== null" 20
check "while its first sample runs, the dot is grey and the value reads …" \
    test "$(dot_online ssh:lab.example.org) $(row_value ssh:lab.example.org)" = "false …"
fake_unset lab.example.org.sleep
fake_set lab.example.org.fail "255 Host key verification failed."
shell_eval "$HL_EXT._sampler.forget('ssh:lab.example.org'); 'ok'" >/dev/null
wait_for "$STATE('ssh:lab.example.org').error !== null" 20
check "a failed sample reads its short error, with a grey dot" \
    test "$(dot_online ssh:lab.example.org) $(row_value ssh:lab.example.org)" = "false host key"
check "the other device keeps its green dot" test "$(dot_online ssh:forge)" = true
expand ssh:lab.example.org
check "the details name the fix" \
    test "$(shell_eval "$ENTRY('ssh:lab.example.org').details.error.text")" = "Unknown host key: connect once with ssh lab.example.org in a terminal."
pointer_park
menu_shot "$SHOTS/menu-ssh-failed.png"
pointer_click "$ENTRY('ssh:lab.example.org').open"
wait_terminal 1
REMOTE_LAB=("${REMOTE_PROGRAM[@]//agent-01/lab.example.org}")
check "the fake terminal ran ssh with the SSH name, dots included" \
    test "$(term_argv 1)" = "$(json_args --new-window -- "${REMOTE_LAB[@]}")"

begin "SSH devices: a 253-character name ellipsizes in the row, inside a menu of 480 px at most" 2
LONG=$(python3 -c "print(('long-name.example.org-' * 12)[:253])")
ssh_declare "['$LONG', 'forge']"
fake_values long '{"memUsedPct": 42}'
ext_reload
menu_open
wait_for "$STATE('ssh:$LONG').sample !== null" 20
LROW="$ENTRY('ssh:$LONG').row"
# A short list, so that it scrolls and its scrollbar takes a strip of the scroll view.
shell_eval "$HL_EXT._scroll.style = 'max-height: 150px;'; 'ok'" >/dev/null
wait_for "$HL_EXT._scroll.vscrollbar_visible" 10
shell_eval "$HL_EXT._scrollTo($LROW); 'ok'" >/dev/null
sleep 0.5
check "the list scrolls, with a scrollbar that takes its own strip" test "$(shell_eval "$HL_EXT._scroll.vscrollbar_visible && !$HL_EXT._scroll.overlay_scrollbars")" = true
# is_ellipsized() is also true for a start or a middle ellipsis: the mode must be END as well.
check "the name is ellipsized at its end, the tag and the value are not" test "$(shell_eval "(() => {
    const Pango = imports.gi.Pango;
    const l = a => a.clutter_text.get_layout().is_ellipsized();
    const end = a => a.clutter_text.get_layout().get_ellipsize() === Pango.EllipsizeMode.END;
    return [l($LROW.nameLabel), end($LROW.nameLabel), l($LROW.tagLabel), l($LROW.valueLabel)].join('|');
})()")" = "true|true|false|false"
# SSH.md only caps the menu: no lower bound. That the name did not fit is the END ellipsis above.
check "the menu is 480 px wide at most, and laid out" \
    test "$(shell_eval "(w => w > 0 && w <= 480)($HL_EXT._indicator.menu.actor.get_allocation_box().get_width())")" = true
check "the tag and the value are visible inside the list, which is what clips them" test "$(shell_eval "(() => {
    const row = $LROW;
    const view = $HL_EXT._scroll;
    // The allocation, not the transformed size, which reads the natural width of a clipped label.
    const left = a => a.get_transformed_position()[0];
    const right = a => left(a) + a.get_allocation_box().get_width();
    const top = a => a.get_transformed_position()[1];
    const bottom = a => top(a) + a.get_allocation_box().get_height();
    // The viewport is the scroll view without its scrollbar's strip, which is the width the list gets.
    const viewRight = right($HL_EXT._list.actor);
    const inside = a => a.mapped && left(a) >= left(view) && right(a) <= viewRight + 0.5 &&
        top(a) >= top(view) - 0.5 && bottom(a) <= bottom(view) + 0.5;
    return [row.tagLabel.text, row.valueLabel.text, inside(row.tagLabel), inside(row.valueLabel),
        right(row) <= viewRight + 0.5, right(view) - viewRight > 0].join('|');
})()")" = " · ssh|13.4 / 32.0 GiB|true|true|true|true"
pointer_park
menu_shot "$SHOTS/menu-ssh-long.png"
menu_close
gsettings set "$HL_SCHEMA" pinned-devices "[('ssh:$LONG', '$LONG')]"
sleep 0.5
check "its chip ellipsizes to 12 characters" test "$(shell_eval "$HL_EXT._chips.get('ssh:$LONG').name.text.length")" = 12

begin "SSH devices: the Tailscale status row appearing keeps a focused action of the shrunk list in view" 2
use_commands "$SSH_ONLY"
ssh_declare "['forge', 'lab.example.org', 'rack1.example.org', 'rack2.example.org']"
for name in forge lab.example.org rack1.example.org rack2.example.org; do
    fake_values "$name" '{"memUsedPct": 42}'
done
ext_reload
menu_open
wait_for "$STATE('ssh:forge').sample !== null" 20
# A menu capped in height, as on a short screen: the status row then takes its height from the list.
shell_eval "$HL_EXT._indicator.menu.actor.style = 'max-height: 225px;'; $HL_EXT._scroll.style = 'max-height: 150px;'; 'ok'" >/dev/null
sleep 1
expand ssh:forge
focus_first
down_to "$ENTRY('ssh:forge').row"
key_press Down
key_press Right
key_press Right
check "the pin action has the focus, at the bottom of the list" focus_is "$ENTRY('ssh:forge').pin"
check "the action sits at the bottom of the view" test "$(shell_eval "(() => {
    const [, vt] = $HL_EXT._scroll.get_transformed_position();
    const [, vh] = $HL_EXT._scroll.get_transformed_size();
    const [, t] = $ENTRY('ssh:forge').pin.get_transformed_position();
    const [, h] = $ENTRY('ssh:forge').pin.get_transformed_size();
    return t >= vt - 1 && t + h <= vt + vh + 1 && vt + vh - (t + h) < 8;
})()")" = true
check "the status row is hidden" test "$(shell_eval "$HL_EXT._statusItem.visible")" = false
# Tailscale is found now, and fails: the status row shows, the list keeps its devices.
fake_set tailscale.fail "1 failed to connect to local tailscaled"
shell_eval "$HL_EXT._tailscale = '$WORK/bin/tailscale'; $HL_EXT._readStatus(); 'ok'" >/dev/null
wait_for "$HL_EXT._statusItem.visible" 10
sleep 1
check "the list lost height to the status row" test "$(shell_eval "$HL_EXT._scroll.get_transformed_size()[1] < 150")" = true
check "the focus stayed on the pin action" focus_is "$ENTRY('ssh:forge').pin"
check "the focused action is inside the shrunk list" test "$(shell_eval "(() => {
    const [, vt] = $HL_EXT._scroll.get_transformed_position();
    const [, vh] = $HL_EXT._scroll.get_transformed_size();
    const [, t] = $ENTRY('ssh:forge').pin.get_transformed_position();
    const [, h] = $ENTRY('ssh:forge').pin.get_transformed_size();
    return t >= vt - 1 && t + h <= vt + vh + 1;
})()")" = true
menu_close

begin "SSH devices: a refresh that drops a running device and renames a queued pinned one starts the renamed one once" 60
ssh_declare "['rnr1']"
gsettings set "$HL_SCHEMA" pinned-devices "[('ssh:rnr1', 'rnr1'), ('nDEV3', 'build-box'), ('nDEV2', 'nas'), ('nDEV1', 'agent-01')]"
# This device, rnr1, build-box and nas take the four slots; agent-01 waits for one.
for target in local rnr1 build-box nas; do
    fake_set "$target.sleep" 30
done
ext_reload
# Counts the streams the shell starts for each name, at the moment it starts them: a stream killed at
# once may never reach the fake's call log.
shell_eval "(e => { e.verifyStarts = []; const open = e._collectRemote.bind(e); e._collectRemote = d => { e.verifyStarts.push(d.name); return open(d); }; return 'ok'; })($HL_EXT)" >/dev/null
starts() {
    shell_eval "$HL_EXT.verifyStarts.filter(n => n === '$1').length"
}
wait_for "$HL_EXT._sampler._running === 4 && $HL_EXT._sampler._queue.has('nDEV1') && $HL_EXT._sampler.state('nDEV3').sampling" 20
check "the four slots are busy and agent-01 has not started" test "$(starts agent-01)" = 0
fake_status "del d['Peer']['k3']; d['Peer']['k1']['HostName'] = 'agent-02'; d['Peer']['k1']['DNSName'] = 'agent-02.tail1234.ts.net.'"
shell_eval "$HL_EXT._readStatus(); 'ok'" >/dev/null
wait_for "$HL_EXT._devices().some(d => d.id === 'nDEV1' && d.name === 'agent-02')" 10
wait_for "$STATE('nDEV1').sample !== null" 20
check "the renamed device started once, under its new name" test "$(starts agent-02)" = 1
check "and never under the old one" test "$(starts agent-01)" = 0
check "its pin follows the new name" test "$(pins_ids)" = "[('ssh:rnr1', 'rnr1'), ('nDEV3', 'build-box'), ('nDEV2', 'nas'), ('nDEV1', 'agent-02')]"
check "it has a sample" test "$(shell_eval "$STATE('nDEV1').sample !== null")" = true
# Back to the extension's own method, so later scenarios neither count nor keep the list.
shell_eval "(e => { delete e._collectRemote; delete e.verifyStarts; return 'ok'; })($HL_EXT)" >/dev/null

# --- Preferences: the SSH devices group (SSH-P2) ------------------------------------------------
ssh_setting() {
    gsettings get "$HL_SCHEMA" ssh-devices
}

begin "Preferences: the SSH devices group adds by Enter and by the apply button, and says why it did not" 2
ssh_declare "@as []"
gnome-extensions prefs "$HL_UUID" >/dev/null 2>&1 &
wait_for "!!$PREFS" 90
shell_eval "$PREFS.maximize(); $PREFS.activate(global.get_current_time()); 'ok'" >/dev/null
sleep 2
prefs_shot "$SHOTS/prefs-ssh-empty.png"
# The entry row of an empty group, 30 px below the group's title.
pointer_click_at 500 873
type_text "forge"
key_press Return
check "Enter adds the name" test "$(ssh_setting)" = "['forge']"
check "its row shows in the menu at once, tagged ssh" test "$(shell_eval "$ENTRY('ssh:forge') ? $HL_EXT._entries.get('ssh:forge').row.tagLabel.text : 'none'")" = " · ssh"
type_text "lab.example.org"
key_press Tab
key_press Return
check "the apply button adds the next one, at the end" test "$(ssh_setting)" = "['forge', 'lab.example.org']"
prefs_shot "$SHOTS/prefs-ssh-added.png"
check "an added name leaves no error line" test "$(red_pixels "$SHOTS/prefs-ssh-added.png")" = 0
type_text "user@forge"
key_press Return
check "a name with a user is not added" test "$(ssh_setting)" = "['forge', 'lab.example.org']"
prefs_shot "$SHOTS/prefs-ssh-invalid.png"
check "the error line shows" test "$(red_pixels "$SHOTS/prefs-ssh-invalid.png")" -gt 100
# The mean lightness of an area of a screenshot, in percent: the apply button of an entry that is not
# sensitive is dimmed.
lightness() {
    magick "$1" -alpha off -crop "$2" +repage -colorspace Gray -format '%[fx:round(mean*100)]' info:
}
erase() {
    shell_eval "(() => {
        let t = GLib.get_monotonic_time();
        for (let i = 0; i < $1; i++) {
            globalThis.__keyboard.notify_keyval(t, Clutter.KEY_BackSpace, Clutter.KeyState.PRESSED);
            globalThis.__keyboard.notify_keyval(t + 2000, Clutter.KEY_BackSpace, Clutter.KeyState.RELEASED);
            t += 6000;
        }
        return 'erased';
    })()" >/dev/null
    sleep 0.6
}
erase 1
prefs_shot "$SHOTS/prefs-ssh-edited.png"
check "the next edit of the text clears the line" test "$(red_pixels "$SHOTS/prefs-ssh-edited.png")" = 0
erase 9
type_text "forge"
key_press Return
check "a duplicate is not added" test "$(ssh_setting)" = "['forge', 'lab.example.org']"
prefs_shot "$SHOTS/prefs-ssh-duplicate.png"
check "the line says so" test "$(red_pixels "$SHOTS/prefs-ssh-duplicate.png")" -gt 100
check "and it reads another text than the error of an invalid name" \
    test "$(diff_pixels "$SHOTS/prefs-ssh-invalid.png" "$SHOTS/prefs-ssh-duplicate.png" 576x50+352+983)" -gt 100
ssh_write "['lab.example.org']"
sleep 0.5
key_press Return
check "after the name was removed from elsewhere, Enter on the unchanged text adds it" \
    test "$(ssh_setting)" = "['lab.example.org', 'forge']"
prefs_shot "$SHOTS/prefs-ssh-readded.png"
check "and the line is gone" test "$(red_pixels "$SHOTS/prefs-ssh-readded.png")" = 0
ssh_declare "['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9']"
sleep 0.5
type_text "n10"
key_press Return
check "the tenth device is added" test "$(ssh_setting)" = "['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10']"
read -r px py pw ph <<<"$(shell_eval "(r => [r.x, r.y, r.width, r.height].join(' '))($PREFS.get_frame_rect())")"
pointer_scroll_at $((px + pw / 2)) $((py + ph / 2)) 25
prefs_shot "$SHOTS/prefs-ssh-full.png"
# The entry takes neither the focus nor the text: its row looks the same after a click and keys.
pointer_click_at 500 786
type_text "zz"
prefs_shot "$SHOTS/prefs-ssh-full-typed.png"
check "with 10 declared, the entry takes no text" \
    test "$(diff_pixels "$SHOTS/prefs-ssh-full.png" "$SHOTS/prefs-ssh-full-typed.png" 576x60+352+722)" = 0
check "and adds nothing" test "$(ssh_setting)" = "['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10']"
pointer_click_at 867 235
sleep 0.5
check "Remove takes the first name out" test "$(ssh_setting)" = "['n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10']"
prefs_shot "$SHOTS/prefs-ssh-nine.png"
check "with room again, the line is gone" test "$(red_pixels "$SHOTS/prefs-ssh-nine.png")" = 0
# The apply button of the entry, with 10 devices and with 9: a dimmed one is darker.
check "with 10 declared the entry is insensitive: its apply button is dimmed against the one with 9" \
    bash -c "[[ $(lightness "$SHOTS/prefs-ssh-nine.png" 20x20+887+799) -ge $(( $(lightness "$SHOTS/prefs-ssh-full.png" 20x20+887+744) + 8 )) ]]"
pointer_click_at 500 840
type_text "extra"
key_press Return
check "the entry, sensitive again, adds the tenth" \
    test "$(ssh_setting)" = "['n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10', 'extra']"
shell_eval "$PREFS.delete(global.get_current_time()); 'ok'" >/dev/null
sleep 1

begin "Preferences: removing a pinned SSH device in the window removes its chip and its pin" 2
ssh_declare "['forge', 'lab.example.org']"
gsettings set "$HL_SCHEMA" pinned-devices "[('ssh:forge', 'forge'), ('ssh:lab.example.org', 'lab.example.org')]"
ext_reload
wait_for "$HL_EXT._chips.get('ssh:forge')?.value.text === '42%'" 20
check "both pinned SSH devices have a chip" test "$(shell_eval "[...$HL_EXT._chips.keys()].join(',')")" = "local,ssh:forge,ssh:lab.example.org"
gnome-extensions prefs "$HL_UUID" >/dev/null 2>&1 &
wait_for "!!$PREFS" 90
shell_eval "$PREFS.maximize(); $PREFS.activate(global.get_current_time()); 'ok'" >/dev/null
sleep 2
prefs_shot "$SHOTS/prefs-ssh-pinned.png"
pointer_click_at 867 873
sleep 1
check "Remove drops the name from the setting" test "$(ssh_setting)" = "['lab.example.org']"
check "and its pin" test "$(pins_ids)" = "[('ssh:lab.example.org', 'lab.example.org')]"
check "and its chip" test "$(shell_eval "[...$HL_EXT._chips.keys()].join(',')")" = "local,ssh:lab.example.org"
check "and its row in the menu" test "$(shell_eval "$HL_EXT._entries.has('ssh:forge')")" = false
prefs_shot "$SHOTS/prefs-ssh-removed.png"
shell_eval "$PREFS.delete(global.get_current_time()); 'ok'" >/dev/null
sleep 1

check "the shell log has no JS ERROR or JS WARNING" assert_log_clean

echo
if ((HL_FAILURES > 0)); then
    echo "$HL_FAILURES check(s) failed. Screenshots: $SHOTS"
    exit 1
fi
echo "All checks passed. Screenshots: $SHOTS"
