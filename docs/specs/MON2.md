---
code: MON2
status: draft
version: v0.2
created: 2026-12-06
builds-on: MON
---

# Hostswatch — MON2 specification

MON2 builds on MON (`docs/specs/MON.md`) and takes the first step from watching to acting. When a
device's memory turns red, its details show the processes that hold the most memory, and a button
opens `htop` on it in a terminal, sorted by memory, where the user can kill a process. Hostswatch
itself still only reads: the user acts, in the terminal. Every MON rule holds unless a rule below
changes it.

## Top processes

- The collection script (MON, Sampling) gains a `ps` section, after `df` and before `@@end`:
  `echo @@ps; ps -eo rss=,pid=,comm= 2>/dev/null | sort -rn | head -n 3`. Only `sh`, `ps`, `sort`,
  and `head` run: nothing new is installed on a device, and the section adds 3 lines to a sample.
- A process line is `<rss> <pid> <comm>`: the resident set size in KiB, the process ID, and the
  command name, which can hold spaces (`Web Content`). A line that does not read as two integers
  then a name is left out.
- A missing `ps`, or a section with no line that reads, shows the processes line as `n/a`; it
  never fails the sample, as for every section but `meminfo` (MON, Metrics).
- The processes are listed one per process, in the order of the section, at most 3. Processes of
  one application (a browser's) are not summed: each line is a process the user can find by its
  PID in `htop`.
- The percent of a process is its resident size over `MemTotal` of the same sample. A process
  shares pages with others, so the three percents can add up to more than the memory used: the
  line is a pointer to the culprit, not an accounting.

## Details

The expanded details of a watchable device (MON, Menu), with the new lines in bold:

1. **Memory**, 2. **Swap**, 3. **Pressure**, as in MON.
4. **Processes**: one line per top process, in a grid like the disk lines (MON2 amends MON's
   disk rule only by sharing it): the command name, then the PID in dim text, then the resident
   size and the percent of `MemTotal`, such as `firefox  4021  4.2 GiB · 13%`. The size and percent
   are right-aligned on one edge; their numbers are bold, as every number of the details. The
   name is plain text, never markup, and is ellipsized past 24 characters.
5. **CPU**, 6. **Disk** and **I/O**, 7. **Network**, as in MON.
8. The error and `Updated …` lines, as in MON.
9. **Open htop**: a button the width of the details (see Opening htop).

The processes come from the latest sample, stale or not: stale values show at 60 % opacity with
the rest of the details. Before the first sample ends, the details show `Sampling…` and the
**Open htop** button.

## Opening htop

- **Open htop** is in the details of every watchable device, this device included, whether its
  last sample succeeded or failed: an SSH error shows in the terminal, where the user can answer
  it (a new host key, a password).
- Activating it closes the menu and opens a terminal window running, for this device,
  `sh -c <HTOP_SCRIPT>`, and for another device, `ssh -t <name> 'exec sh -c '"'"'<HTOP_SCRIPT>'"'"''`,
  with the same wrapper as a sample and no option but `-t`: the user's `~/.ssh/config` applies,
  and the login is interactive, unlike a sample's.
- `HTOP_SCRIPT` is fixed: `command -v htop >/dev/null 2>&1 && exec htop --sort-key
  PERCENT_MEM; top -o %MEM 2>/dev/null || exec top`. It runs `htop` sorted by memory; without
  `htop`, `top` sorted by memory (procps); without that option (BusyBox), plain `top`.
- In `htop`, <kbd>F9</kbd> or <kbd>k</kbd> on a process, then <kbd>Enter</kbd>, sends it
  `SIGTERM`. Hostswatch never sends a signal itself.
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
  `wezterm start --`. One that does not split, such as an unclosed quote, counts as no terminal.
- With no terminal (automatic finds none, or the command does not split), the button is
  insensitive and reads `Open htop: no terminal found`. Preferences says why under the field.
- A terminal that fails to start (its program missing, or not executable) shows a Shell
  notification `Hostswatch: could not open a terminal` with the error's message; the menu is
  already closed.
- The terminal is spawned as an argument array through `Gio.Subprocess`, detached: Hostswatch
  neither waits for it nor kills it on disable.

## Preferences

A **Terminal** group, after **Thresholds**:

- **Terminal command**: an entry row, empty by default, whose placeholder names the terminal the
  automatic choice finds (`Automatic: ptyxis`), or reads `Automatic: none found` when there is
  none. Under it, `Runs <command> followed by the program to run.`, or the error when the
  command does not split.
- GSettings key: `terminal-command` (s).

## Security and privacy

MON's rules hold, with these changes:

- The only shell strings stay fixed: the collection script, `HTOP_SCRIPT`, and their
  wrapper. The device name is an argument of `ssh`, and only a valid SSH target (MON, Device
  names) gets a button.
- A sample now also runs `ps`, which reads every process's name: the names are shown in the menu
  and never stored or logged.
- A process name is shown as plain text: a name such as `<b>x</b>` reads as such, never as
  markup.
- Opening a terminal is the only action Hostswatch takes on a device, and only when the user
  activates the button; what the terminal does is the user's.

## Out of scope

Killing or signaling a process from the menu, summing processes by application, more than 3
processes, sorting by CPU, a terminal embedded in the menu, a terminal opened from the top bar
without the menu, and every item of MON's Out of scope that this spec does not take up (GPU,
notifications, history, non-Linux devices, and the rest).

## Plans

Each plan is one PR, delivered in order. Its delivery is stamped on the tracking issue.

### MON2-P1: top processes in the details

**Scope**
- Spec sections: Top processes, Details (the Processes line; the button is MON2-P2's), Security
  and privacy (the `ps` and plain-name rules).
- The `ps` section of the collection script, its parser in `src/parse.js`, the Processes grid in
  the details, `scripts/fake-collect` answering a `processes` value per target, README (the
  details table) and `docs/screenshots/menu.png`.

**Temporary restrictions**
- No **Open htop** button, no **Terminal** preferences group, no `terminal-command` key.

**Acceptance**
- Unit tests: a `ps` section with 3 lines, with a name holding spaces, with a line that does not
  read, empty, and missing; the percent over `MemTotal`.
- `scripts/verify.sh` on GNOME Shell 49 and 51: the details of this device and of a remote
  device list their 3 processes in the section's order, with sizes and percents right-aligned on
  one edge and only the numbers bold; a name `<b>x</b>` reads as written; a device whose `ps`
  section is empty reads `Processes n/a` and its sample does not fail; stale processes show at
  60 % opacity.

**Technical notes**
- The grid reuses the disk lines' `Clutter.GridLayout`, with its own columns.
- `comm` is at most 15 characters on Linux (`TASK_COMM_LEN`); the 24-character ellipsis is for
  other systems' `ps`.

### MON2-P2: Open htop in a terminal

**Scope**
- Spec sections: Details (the button), Opening htop, Terminal, Preferences, Security and privacy
  (the fixed htop script, the terminal as the only action).
- `HTOP_SCRIPT`, terminal detection and spawning in a pure module where they can live
  without GNOME APIs, the button, the notification, the **Terminal** preferences group, the
  `terminal-command` key, README (Opening htop, with the keys to kill a process).

**Acceptance**
- Unit tests: the automatic choice for each terminal of the table and for none; a set command
  split with quotes; an unclosed quote; the argument array for this device and for another.
- `scripts/verify.sh` on GNOME Shell 49 and 51, with a fake terminal on `PATH` that records its
  arguments: clicking **Open htop** closes the menu and runs the fake with the exact array for
  this device and for a remote device; a set **Terminal command** is used instead; with no
  terminal on `PATH`, the button is insensitive and reads `Open htop: no terminal found`; a set
  command whose program is missing shows the notification; the preferences group shows the
  automatic choice in its placeholder.

**Prototype**
- Before writing the button, check on Fedora 43 that `ptyxis --new-window -- <program>`,
  `gnome-terminal -- <program>`, and `kgx -- <program>` each open a window running the program
  and close it when the program exits, and that `htop --sort-key PERCENT_MEM` sorts by memory on
  htop 3. A form that does not hold changes the table in this spec first.

**Technical notes**
- `Gio.Subprocess` with `Gio.SubprocessFlags.NONE`, not waited on; `Main.notifyError(title,
  body)` for the failure.
- The menu closes through the item's `activate` signal, as any item that does not keep it open.
