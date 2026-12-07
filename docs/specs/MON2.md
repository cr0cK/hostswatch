---
code: MON2
status: draft
version: v0.1
created: 2026-12-06
builds-on: MON
tracking: "#10"
---

# Hostswatch — MON2 specification

MON2 builds on MON (`docs/specs/MON.md`) and takes the first step from watching to acting. Every
watchable device's details show the processes that hold the most memory, and an **Open htop**
item opens `htop` on the device in a terminal, sorted by memory, where the user can kill a
process. Both show at every memory level: when a chip turns red, they are one click away.
Hostswatch itself still only reads: the user acts, in the terminal. Every MON rule holds unless a
rule below changes it.

## Top processes

- The collection script (MON, Sampling) gains a `ps` section, after `df` and before `@@end`:
  `echo @@ps; timeout 2 ps -eo rss=,pid=,comm= 2>/dev/null | sort -rn | head -n 3 | tr -c
  '[:print:]\n' '?'`, under the script's `LC_ALL=C`. Only `sh`, `timeout`, `ps`, `sort`, `head`,
  and `tr` run: nothing new is installed on a device, and the section adds 3 lines to a sample.
  `timeout 2` bounds it as `df` is bounded, so a slow `ps` costs the section, not the sample.
- This device runs no script (MON, Sampling), and reading every process costs the Shell's main
  thread, so it reads its processes only while the menu is open, when the details can show them.
  Its section is then built inside the Shell from `/proc`: the process directories, listed
  asynchronously, and each one's `status` file (its `Name`, and its `VmRSS` in KiB), read
  asynchronously at most 16 at a time; a process without `VmRSS` (a kernel thread) is left out.
  The three largest make the same lines as the script's section, `<rss> <pid> <name>` with every
  byte of the name that is not printable ASCII turned into `?`, and the same parser reads them.
  Reads that take longer than 2 seconds make the section `n/a`, as `timeout 2` does, and a process
  that ends during the read is left out.
- A sample of this device taken while the menu is closed reads no process: its Processes line
  reads `Processes …` until a sample taken with the menu open has ended. Opening the menu starts
  a sample of this device at once when its latest sample has no processes and none runs.
- With `HOSTSWATCH_LOCAL_COMMAND` set (MON, Technical notes), this device's samples come from that
  command, `ps` section included, whether or not the menu is open.
- `tr` turns every byte that is not printable ASCII into `?`: a process can set any name, and a
  name that is not valid UTF-8 must not make the whole output unreadable.
- A process line is `<rss> <pid> <comm>`: the resident set size in KiB, the process ID, and the
  command name, which can hold spaces (`Web Content`).
- When any line of the section does not read as two integers then a name (a BusyBox `ps` that
  prints `12.3m`, a name holding a newline), the whole section reads as `n/a`: a partial list
  could name the wrong process first. So does a missing `ps` or an empty section. It never fails
  the sample, as for every section but `meminfo` (MON, Metrics).
- The processes are listed one per process, in the order of the section, at most 3. Processes of
  one application (a browser's) are not summed: each line is a process the user can find by its
  PID in `htop`.
- The percent of a process is its resident size over `MemTotal` of the same sample. A process
  shares pages with others, so the three percents can add up to more than the memory used: the
  line is a pointer to the culprit, not an accounting.

## Details

The expanded details of a watchable device (MON, Menu), with the new lines in bold:

1. **Memory**, 2. **Swap**, 3. **Pressure**, as in MON.
4. **Processes**: one line per top process, in a grid like the disk lines: the command name,
   then the PID in dim text, then the resident size and the percent of `MemTotal`, such as
   `firefox  4021  4.2 GiB · 13%`. The size and percent are right-aligned on one edge; their
   numbers are bold, as every number of the details. The name is plain text, never markup, and
   is ellipsized past 24 characters. `Processes n/a` when the section reads as `n/a`.
5. **CPU**, 6. **Disk** and **I/O**, 7. **Network**, as in MON.
8. The error and `Updated …` lines, as in MON.

The processes come from the latest sample, stale or not: stale values show at 60 % opacity with
the rest of the details. Under the details, the **Open htop** item (see Opening htop) shows in
every state of a watchable device: with values, stale, failed with no values, and while the
first sample runs (`Sampling…`). It shows exactly when the device's details do, right below them,
and moves, hides, and goes with them.

## Opening htop

- **Open htop** is a menu item under the expanded details of a watchable device, this device
  included, indented like the details. It shows whatever the last sample did: an SSH error shows
  in the terminal, where the user can answer it (a new host key, a password).
- Activating it, by pointer or keyboard, closes the menu as any item does; the terminal is then
  spawned from an idle callback, so the menu is gone before the window opens.
- The terminal runs the **program**: `sh -c <HOLD_SCRIPT> hostswatch <command…>`, where the
  command is, for this device, `sh -c <HTOP_SCRIPT>`, and for another device,
  `ssh -t -o BatchMode=no -o ClearAllForwardings=yes -o ForwardAgent=no -o ForwardX11=no
  -o PermitLocalCommand=no <name> 'exec sh -c '"'"'<HTOP_SCRIPT>'"'"''`: the forwarding and local
  command protections of a sample, an interactive login, and the rest of the user's
  `~/.ssh/config`. A setting there that still conflicts (a `RemoteCommand`) fails in `ssh`, whose
  error stays on screen.
- `HOLD_SCRIPT` is fixed: `"$@"; s=$?; [ "$s" -eq 0 ] || { printf '\n%s exited with %s. Press
  Enter to close.\n' "$1" "$s"; read -r _; }; exit 0`. A failure (`ssh` exits with 255 when it
  cannot log in) keeps the window open until the user has read it, and the program always exits
  0, so a terminal that reports its program's status never reads as a failed start.
- `HTOP_SCRIPT` is fixed: `export LC_ALL=C; command -v htop >/dev/null 2>&1 && exec htop
  --sort-key PERCENT_MEM; top -o +%MEM 2>/dev/null || exec top`. It runs `htop` sorted by
  memory; without `htop`, procps `top` sorted by memory, largest first; without that option
  (BusyBox), plain `top`.
- To kill a process in `htop`: select it, press <kbd>F9</kbd> or <kbd>k</kbd>, check the signal
  (`15 SIGTERM`) and that no other process is tagged, then press <kbd>Enter</kbd>. Hostswatch
  never sends a signal itself.
- `htop` may save its own settings on the device (`~/.config/htop/htoprc`) when it exits: that
  is the program the user opened, not a write of Hostswatch.
- When the window closes, nothing changes in Hostswatch: the next sample shows the new values.

### Terminal

- **Terminal command** (Preferences) empty, the default, means automatic: the first of these
  found on `PATH`, with the program appended:

  | Terminal | Arguments before the program |
  |---|---|
  | `xdg-terminal-exec` | none |
  | `ptyxis` | `--new-window --` |
  | `gnome-terminal` | `--` |
  | `kgx` | `--` |

- A **Terminal command** that is set is split like a shell command line
  (`GLib.shell_parse_argv`), and the program is appended to it: `kitty --`, `alacritty -e`,
  `wezterm start --`. One that does not split, such as an unclosed quote, or splits into
  nothing, counts as no terminal.
- With no terminal (automatic finds none, or the command does not split), the item is
  insensitive and reads `Open htop: no terminal found`. Preferences says why under the field.
- The terminal is spawned as an argument array through `Gio.Subprocess`, and its exit is
  watched without blocking: when it cannot start (missing or not executable), or exits with a
  status other than 0 within 5 seconds of its start (a launcher that found no terminal, such as
  `xdg-terminal-exec` with no terminal entry), a Shell notification `Hostswatch: could not open a
  terminal` gives the error's message or the exit status. A later exit is the window closing,
  whatever its status (a terminal that stays in the foreground, such as `kitty --`, closed during
  `htop`): no notification. The next candidate is not tried. Hostswatch never kills it: on
  disable, the terminal stays open and its exit is no longer watched.
- Each activation opens its own terminal, in the home directory, with the Shell's environment.
  An activation whose idle callback has not run when the extension is disabled opens nothing.
- Preferences runs in its own process and looks for the terminals on its own `PATH`, which is the
  session's `PATH`, as the Shell's is: its placeholder names the terminal it finds there.

## Preferences

A **Terminal** group, after **Thresholds**:

- **Terminal command**: an entry row, empty by default, whose placeholder names the terminal the
  automatic choice finds (`Automatic: ptyxis`), or reads `Automatic: none found` when there is
  none. Under it, `Runs <command> followed by the program to run.`, or the error when the
  command does not split.
- GSettings key: `terminal-command` (s).

## Security and privacy

MON's rules hold, with these changes:

- The only shell strings stay fixed: the collection script, `HOLD_SCRIPT`, `HTOP_SCRIPT`, and
  their wrapper. The command `HOLD_SCRIPT` runs is passed as its positional arguments, never
  joined into a string. The device name is an argument of `ssh`, and a remote device gets the
  item only when its name is a valid SSH target (MON, Device names); this device always does.
- A sample of another device now also runs `ps`, and a sample of this device taken with the menu
  open reads each process's `status`: both read every process's name, and the names are shown in
  the menu and never stored or logged.
- A process name is shown as plain text: a name such as `<b>x</b>` reads as such, never as
  markup.
- Opening a terminal is the only action Hostswatch takes on a device, and only when the user
  activates the item; what the terminal does is the user's.

## Out of scope

Killing or signaling a process from the menu, summing processes by application, more than 3
processes, sorting by CPU, a terminal embedded in the menu, a terminal opened from the top bar
without the menu, and every item of MON's Out of scope that this spec does not take up (GPU,
notifications, history, non-Linux devices, and the rest).

## Plans

Each plan is one PR, delivered in order. Its delivery is stamped on the tracking issue, #10.

### MON2-P1: top processes in the details

**Scope**
- Spec sections: Top processes, Details (the Processes line; the **Open htop** item is
  MON2-P2's), Security and privacy (the `ps` and plain-name rules).
- The `ps` section of the collection script, its parser in `src/parse.js`, this device's reader of
  `/proc/<pid>/status` in `src/local.js` (the lines it builds from the files' text in a pure
  function of `src/parse.js`), the Processes grid in the details, `scripts/fake-collect` answering a `processes` value per target (raw lines, so a
  BusyBox-style `12.3m` or a non-ASCII name goes through the real parser; `local` included), README
  (the details table) and `docs/screenshots/menu.png`.

**Temporary restrictions**
- No **Open htop** item, no **Terminal** preferences group, no `terminal-command` key.

**Acceptance**
- Unit tests: a `ps` section with 3 lines, with a name holding spaces, with one line that does
  not read (the whole section is `n/a`), empty, and missing; the percent over `MemTotal`.
- The collection script run for real on this machine (procps): its `ps` section reads as 3
  processes, largest first; with `ps` replaced by a script that sleeps 5 s, the sample still
  succeeds within 10 s and the section is `n/a`; with a process renamed to a name holding a
  byte above 127 (`printf` into `/proc/self/comm`), the sample still reads.
- Unit tests of the lines built from `status` files: the three largest in order, a name holding
  spaces, a name with a byte above 127 turned into `?`, a `status` without `VmRSS` left out, a
  file that cannot be read left out, and fewer than 3 processes; and of this device's reader with
  its file reads injected: no `status` file is read while the menu is closed.
- `scripts/verify.sh` on GNOME Shell 49 and 51, without the fake for this device (the real
  reader): with the menu open, its Processes line lists 3 processes, sizes in decreasing order,
  and no process was started.
- `scripts/verify.sh` on GNOME Shell 49 and 51: the details of this device and of a remote
  device list their 3 processes in the section's order, with sizes and percents right-aligned on
  one edge and only the numbers bold; a name `<b>x</b>` reads as written; a device whose `ps`
  section holds a `12.3m` line reads `Processes n/a` and its sample does not fail; stale
  processes show at 60 % opacity.

**Technical notes**
- The grid reuses the disk lines' `Clutter.GridLayout`, with its own columns.
- `comm` is at most 15 characters on Linux (`TASK_COMM_LEN`); the 24-character ellipsis is for
  other systems' `ps`.

### MON2-P2: Open htop in a terminal

**Scope**
- Spec sections: Details (the item), Opening htop, Terminal, Preferences, Security and privacy
  (the fixed scripts, the terminal as the only action).
- `HOLD_SCRIPT`, `HTOP_SCRIPT`, terminal choice and the program's argument array in a pure
  module (the shell-line parser injected, so Node tests it with a stand-in and the Shell with
  `GLib.shell_parse_argv`), the item, the notification, the **Terminal** preferences group, the
  `terminal-command` key, README (Opening htop, with the steps to kill a process),
  `docs/screenshots/menu.png` and `docs/screenshots/preferences.png`.

**Acceptance**
- Unit tests: the automatic choice for each terminal of the table and for none; a set command
  split with quotes; an unclosed quote; a command that splits into nothing; the argument array
  for this device and for another.
- `scripts/verify.sh` on GNOME Shell 49 and 51, with fake terminals that record their arguments
  and `HOSTSWATCH_TERMINAL_PATH` set (see Technical notes), so no terminal of the test host is
  seen: activating **Open htop** by pointer and by keyboard closes the menu, then runs the fake
  with the exact array for this device and for a remote device; the item shows while the first
  sample runs, after a failed first sample, and with stale values; the automatic choice follows
  the table's order; a set **Terminal command** with quotes is used instead, through the real
  `GLib.shell_parse_argv`; an unclosed quote and a search path with no terminal in it make the
  item insensitive, reading `Open htop: no terminal found`; a set command whose program is
  missing, and a fake that exits with 1 at once, each show the notification, and a fake that exits
  with 1 after 6 seconds shows none; disabling the extension with a fake terminal running leaves
  it running and notifies nothing; the preferences group shows the automatic
  choice in its placeholder and the error under an unclosed quote.

**Prototype**
- Before writing the item, the implementer runs the real program, held by `HOLD_SCRIPT`, through
  the real `ptyxis --new-window --`, in the headless GNOME Shell of `scripts/verify.sh` (a real
  Wayland session, so the window can be screenshot), and answers each check yes or no from the
  screenshots:
  1. the window opens and runs the program;
  2. for this device, `htop` sorted by memory (`MEM%` marked as the sort column), or, without
     `htop`, `top` sorted by `%MEM`, largest first;
  3. for a remote device reachable over SSH from the test session, the same; with none
     reachable, the check is recorded as not run;
  4. a failed login (`ssh` to a name that does not resolve) keeps the window open on the
     `exited with 255` line until <kbd>Enter</kbd>;
  5. the window closes when the program exits.
- The answers, without any device name, go in the PR text. A check that fails changes this
  spec first: the terminal's arguments, or its row of the table. The other rows of the table
  (`xdg-terminal-exec`, `gnome-terminal`, `kgx`) are not run by the prototype, and the README
  says that ptyxis is the terminal tested.

**Technical notes**
- `HOSTSWATCH_TERMINAL_PATH`, read at enable like the other `HOSTSWATCH_*` variables, replaces
  `PATH` for the automatic choice only; the headless scenarios set it to a directory of fakes.
- `Gio.Subprocess` with `Gio.SubprocessFlags.NONE`, its exit watched with `wait_check_async`,
  whose result after a disable is ignored; `Main.notifyError(title, body)` for the failure.
- The item is a regular `PopupMenuItem`: its `activate` closes the menu, and the spawn runs from
  `GLib.idle_add`.
