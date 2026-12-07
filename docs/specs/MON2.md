---
code: MON2
status: done
version: v0.1
created: 2026-12-06
builds-on: MON
amended: [v0.1]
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
  `echo @@ps; p=$(timeout -k 1 2 ps -eo rss=,pid=,comm= 2>/dev/null) && { printf "%s\n" "$p" |
  grep -qv "^ *[0-9][0-9]*  *[0-9][0-9]*  *[^ ]"; [ $? -eq 1 ]; } && printf "%s\n" "$p" | sort -rn
  | head -n 3 | tr -c "[:print:]\n" "?"`, under the script's `LC_ALL=C`. It holds no single quote, since the SSH
  wrapper quotes the whole script in single quotes (MON, Sampling). Only `sh`, `timeout`, `ps`,
  `grep`, `sort`, `head`, and `tr` run: nothing new is installed on a device, and the section adds
  3 lines to a sample. `timeout -k 1 2` bounds it as `df` is bounded, a `ps` that ignores SIGTERM
  included, so a slow `ps` costs the section, not the sample; a `ps` that fails or times out
  prints nothing, so a list it had begun is never shown. `grep` checks every line `ps` printed
  before `sort` and `head` cut the list: when one does not read as two integers then a name that
  is not only spaces, or when `grep` itself fails or is missing (any status but 1), the section
  prints nothing, so a malformed line the cut would drop still makes it `n/a`. The check is over
  the lines as `ps` prints them: procps `ps` prints a name's control characters as `?`, so a name
  never spans two lines there.
- This device runs no script (MON, Sampling), and reading every process costs the Shell's main
  thread, so it reads its processes only while the menu is open, when the details can show them.
  Its section is then built inside the Shell from `/proc`: the process directories, listed with
  `Gio.File.enumerate_children_async` and `next_files_async` in batches, and each one's `status`
  file, read as bytes with `load_contents_async`, at most 16 at a time. Of a `status`, only the
  `Name` line (up to its line end, the kernel's `\n` and `\\` escapes kept as written, every
  byte that is not printable ASCII turned into `?`) and the `VmRSS` line (KiB) count; a process
  without `VmRSS` (a kernel thread), or whose file cannot be read (it ended), is left out. Only
  the three largest seen so far are kept while the reads come in, so the work per file is a few
  comparisons. They make the same lines as the script's section, `<rss> <pid> <name>`, and the
  same parser reads them. The whole read, listing included, has one deadline of 2 seconds: past
  it, the reads still pending are cancelled and the section is `n/a`, as with `timeout 2`.
- Whether a sample of this device reads its processes is decided when it starts: one started
  while the menu is open does, one started while it is closed does not, and closing or opening
  the menu changes nothing for a sample already running. The Processes line shows the latest
  sample's processes, `Processes n/a` when its section read as `n/a`, and `Processes …` when it
  read none because the menu was closed. Sampling keeps its cap of 4, and opening the menu adds no
  sample of its own: `Processes …` lasts until a sample started with the menu open has ended.
  When a sample of this device started with the menu closed ends without a failure while the
  menu is open, the next one is due at once instead of a refresh interval later, and waits for a
  free place under the cap like any due sample (MON, Sampling). A failure keeps its 30 s delay,
  and a sample that ends after the menu has closed keeps the refresh interval.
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
- Activating it, by pointer or keyboard, closes the top bar menu (the item sits in the scrolled
  device list, whose section is not linked to the menu, so it closes the menu itself); the
  terminal is then spawned once the menu has closed (its `open-state-changed` to closed), so the
  menu is gone before the window opens.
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
  `wezterm start --`. One that does not split (an unclosed quote, or spaces only), splits into
  nothing, or whose first word is empty (`'' --`) counts as no terminal: only the empty setting
  is automatic.
- With no terminal (automatic finds none, or the command does not split), the item is
  insensitive and reads `Open htop: no terminal found`. Preferences says why under the field.
- The terminal is spawned as an argument array through `Gio.Subprocess`, the terminal's
  executable by the absolute path the choice found, and its exit is watched without blocking:
  when it cannot start (missing or not executable), or its exit, observed within 5 seconds of its
  start on the monotonic clock, is a status other than 0 or a signal (a launcher that found no terminal, such as
  `xdg-terminal-exec` with no terminal entry), a Shell notification `Hostswatch: could not open a
  terminal` gives the error's message or the exit status. A later exit is the window closing,
  whatever its status (a terminal that stays in the foreground, such as `kitty --`, closed during
  `htop`): no notification. The next candidate is not tried. Hostswatch never kills it: on
  disable, the terminal stays open and its exit is no longer watched.
- Each activation spawns its own terminal command, in the home directory
  (`Gio.SubprocessLauncher.set_cwd`), with the environment of a Shell launch context
  (`global.create_app_launch_context(timestamp, -1).get_environment()`, set with
  `set_environ`). That environment holds no activation token: when the context's
  `get_startup_notify_id(null, [])` returns an id, that id is the token, set as
  `XDG_ACTIVATION_TOKEN` and `DESKTOP_STARTUP_ID` so the terminal's window can take the focus,
  and handed back with `launch_failed` when the launcher or the spawn throws. What the terminal does next
  (a running `ptyxis` opening the window in its own process) is the terminal's. An activation
  whose menu has not closed yet when the extension is disabled opens nothing. The terminal is
  not one of the commands that disable kills (MON), and an exit observed after a disable, or
  after a disable and enable, notifies nothing.
- Preferences runs in its own process and makes the same choice from its own environment: its
  own `PATH`, or `HOSTSWATCH_TERMINAL_PATH` when set. Both processes start from the session's
  environment, so their choices agree; its placeholder names the terminal it finds.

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
  the menu, kept in memory with the sample, and never written to disk or logged.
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
  `/proc/<pid>/status`, split so Node tests its logic: the reads' orchestration in a pure
  `src/processes.js`, the status parsing and ranking in `src/parse.js`, and the Gio reads, GLib
  timers, and sample assembly in `src/local.js`; the Processes grid in the details, `scripts/fake-collect` answering a `processes` value per target (raw lines, so a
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
  its file reads injected: no `status` file is read by a sample started while the menu is closed;
  a listing or a read that never answers makes the section `n/a` at 2 seconds; a name holding the
  kernel's `\n` escape, a literal backslash, and invalid UTF-8.
- `scripts/verify.sh` on GNOME Shell 51, without the fake for this device (the real reader):
  with the menu open, its Processes line lists 3 processes (the test session has more than 3),
  sizes in decreasing order, checked through Eval only: the scenario takes no screenshot and
  prints no name, since the names are the test host's real ones; MON's check that this device's sampling starts no collection
  process still passes.
- The section run through the exact SSH wrapper (`sh -c 'exec sh -c '"'"'<STREAM_SCRIPT>'"'"'
  hostswatch 1'`) gives two whole samples in a row, each with its `ps` section, with a process
  named with a byte above 127 running; a `ps` stand-in that prints one line then exits with 124
  makes the section `n/a`.
- `scripts/verify.sh` on GNOME Shell 51: the details of this device and of a remote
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
- `scripts/verify.sh` on GNOME Shell 51, with fake terminals that record their arguments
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
  the real `ptyxis --new-window --`, in a headless GNOME Shell booted as `scripts/verify.sh` boots
  it (a real Wayland session, so the window can be screenshot) but with the real `ssh`, no fake
  on `PATH`, and answers each check yes or no from screenshots taken before and after each key
  sent:
  1. the window opens and runs the program;
  2. for this device, `htop` sorted by memory (`MEM%` marked as the sort column), recorded as
     not run when `htop` is not installed; and, run again with `PATH` set to a scratch directory
     of links to `sh`, `timeout`, and `top` only, `top` sorted by `%MEM`, largest first;
  3. for a remote device reachable over SSH from the test session, the same; with none
     reachable, the check is recorded as not run;
  4. a failed login (`ssh` to a name that does not resolve) keeps the window open on the
     `exited with 255` line until <kbd>Enter</kbd>;
  5. the window closes when the program exits;
  6. the new window is the focused one (`global.display.focus_window`, read through Eval).
- The answers, without any device name, go in the PR text. A check that fails changes this
  spec first: the terminal's arguments, or its row of the table. The other rows of the table
  (`xdg-terminal-exec`, `gnome-terminal`, `kgx`) are not run by the prototype, and the README
  says that ptyxis is the terminal tested.

**Technical notes**
- `HOSTSWATCH_TERMINAL_PATH`, read at enable like the other `HOSTSWATCH_*` variables (and by
  Preferences when it opens), replaces `PATH` for the automatic choice only; the headless
  scenarios export it, set to a directory of fakes, before the session starts, so the Shell and
  Preferences both see it.
- `Gio.Subprocess` with `Gio.SubprocessFlags.NONE`, its exit watched with `wait_check_async`,
  whose result after a disable is ignored; `Main.notifyError(title, body)` for the failure.
- The item is a `PopupMenuItem` whose `activate` closes the top menu with `menu.close()` and
  spawns on the menu's `open-state-changed` to closed; the pointer and keyboard checks assert
  that the menu is closed when the fake terminal runs.
