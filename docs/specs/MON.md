---
code: MON
status: draft
version: v0.1
created: 2026-12-06
tracking: "#3"
---

# Hostswatch — MON specification

MON covers the first release of Hostswatch, a GNOME Shell extension that monitors the CPU,
memory, disk, and network of the Linux machines of a Tailscale network from the top bar, without
installing anything on them. It covers the device list read from Tailscale, sampling this device
locally and the other devices over SSH, the top bar chips that keep the pinned devices' memory in
sight, the menu with each device's details, pinning, and the preferences window. Memory comes
first everywhere: it is the resource that takes a machine down, and its gauge is the one that
turns red.

The mockup, [`mockups/MON.html`](mockups/MON.html), shows every state of the top bar, the menu,
and the preferences window; open it in a browser. Where it and the rules disagree, the rules win.

## Audience and environment

- Personal use on GNOME Shell 49, 50, and 51, on Linux.
- The extension is named Hostswatch, its UUID is `hostswatch@cr0ck.github.io`, and its settings
  live under `org.gnome.shell.extensions.hostswatch`. All UI text is in English.
- The OpenSSH client `ssh` is needed to watch other devices; the `tailscale` CLI is needed to list
  them. Both are found on `PATH` when the extension is enabled. Without `tailscale`, Hostswatch
  watches this device only (see Devices). Without `ssh`, other devices show the error of Errors.
- A watched device runs Linux with `/proc`, a POSIX `sh`, and `df`, and accepts a non-interactive
  SSH login from this user: a key in the SSH agent or in `~/.ssh/config`. Hostswatch never
  prompts, never stores a credential, never runs `sudo`, and installs nothing on any device.
- The SSH target of a device is its name (see Device names), so the user's `~/.ssh/config` entries
  for that name (user, key, port) apply.

## Devices

- The device list comes from `tailscale status --json`: `Self` is this device and each `Peer`
  entry another device. A device is identified by its `ID`, and shows its name, `OS`, `Online`,
  and `LastSeen`.
- The list is read when the extension is enabled, every 30 seconds, and when the menu opens, with
  at most one read running at a time: a read requested while one runs is dropped.
- `tailscale` fails when it is missing, exits with a code other than 0, prints no JSON, or reports
  a `BackendState` other than `Running`. Then the list holds this device only, the last list read
  is forgotten, and the menu shows the status line of Menu. This device is then named by the
  first label of the local host name.
- A device is **watchable** when it is this device, or when it is online, its `OS` is `linux`, and
  its name is a valid SSH target (see Device names). Only watchable devices are sampled.

## Device names

- A device's name is the first label of its `DNSName` (`nas` for `nas.tail1234.ts.net.`),
  else its `HostName`, lowercased.
- A name is a valid SSH target when it matches `^[a-z0-9][a-z0-9-]{0,62}$`. Any other name is
  shown but never passed to `ssh`, so a name can never be read as an option.
- Names longer than 12 characters are ellipsized in the top bar; the menu shows them in full.

## Sampling

- A **sample** is one run of the collection script (see Technical notes of MON-P1) on a device:
  locally as `sh -c <script>` for this device, and as
  `ssh <options> <name> 'exec sh -c '"'"'<script>'"'"''` for another device, where the options are
  `-T -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2
  -o ControlMaster=auto -o ControlPath=<runtime>/hostswatch/%C -o ControlPersist=60`. The
  `exec sh -c` wrapper makes the script run in `sh` whatever the remote login shell is.
- `<runtime>` is `$XDG_RUNTIME_DIR`. Hostswatch creates `<runtime>/hostswatch` with mode 0700 when
  the extension is enabled. The persistent connection means one SSH login per device and per
  minute of activity, not one per sample.
- The devices sampled are:
  - this device, when the top bar shows it or the menu is open;
  - every pinned watchable device, always;
  - every other watchable device, while the menu is open.
- Each sampled device has at most one sample running. Its next sample starts one **refresh
  interval** (see Preferences, 5 seconds by default) after the previous one ended, or 30 seconds
  after a failed one. A device that stops being sampled has its running sample killed and its
  timer removed; it keeps its last values.
- Opening the menu starts a sample at once for every watchable device that has no sample running
  and none in the last refresh interval.
- A sample fails when the command cannot start, runs longer than 10 seconds (it is then killed),
  exits with a code other than 0, or its output does not hold the `@@end` marker and a parsable
  `meminfo` section. The device then keeps its last values, marked stale, with the error of
  Errors.
- A device that goes offline, or leaves the list, forgets its values, its error, and its rate
  baseline.

## Metrics

All values come from one sample, except rates, which compare two consecutive successful samples
of the same device. With one successful sample, every rate shows `…`. A counter that went down
(a reboot, a wrap) skips that rate until the next sample. The elapsed time of a rate is the
difference between the two samples' `/proc/uptime` first fields, so it is the device's own clock.

| Metric | Definition |
|---|---|
| Memory used | `MemTotal − MemAvailable`, and its percent of `MemTotal` |
| Swap used | `SwapTotal − SwapFree`; not shown when `SwapTotal` is 0 |
| Memory pressure | `some avg10` and `full avg10` of `/proc/pressure/memory`, in percent; `n/a` when the file is missing |
| CPU usage | `1 − Δ(idle + iowait) / Δ(user + nice + system + idle + iowait + irq + softirq + steal)` of the `cpu` line of `/proc/stat`, in percent |
| Load average | The three first fields of `/proc/loadavg`, with the CPU count from `nproc` |
| Filesystems | The `df -kP` rows, one per distinct device (first column), each at its shortest mount point, sorted by mount point, at most 6; size and used in KiB |
| Disk I/O | Δ sectors read and written (fields 6 and 10 of `/proc/diskstats`) × 512 per second, summed over whole disks: names matching `^(sd[a-z]+\|vd[a-z]+\|xvd[a-z]+\|nvme\d+n\d+\|mmcblk\d+)$` |
| Network | Δ received and transmitted bytes of `/proc/net/dev` per second, summed over every interface except `lo` and names starting with `veth`, `docker`, `br-`, `virbr`, `cni`, `flannel`, or `tailscale` |

## Levels

- Each watched device has a **memory level**: `normal`, `warning`, or `critical`, the higher of:
  - memory used percent ≥ **Memory critical** → `critical`, else ≥ **Memory warning** →
    `warning`;
  - pressure `some avg10` ≥ **Pressure critical** → `critical`, else ≥ **Pressure warning** →
    `warning`.
- The thresholds are preferences (see Preferences): 80 %, 90 %, 10 %, and 40 % by default.
- The level is computed from the latest values, stale or not. A device with no values has none.
- Only memory and pressure set the level: CPU, disk, and network never color anything.

## Formatting

- Memory and filesystem sizes are binary: `GiB` (or `MiB` under 1 GiB, `TiB` from 1024 GiB),
  with one decimal under 100 and none from 100.
- Rates are decimal: `B/s`, `kB/s`, `MB/s`, `GB/s`, with one decimal under 10 and none from 10.
- Percents have no decimal, except pressure, which has one.
- A relative time is `now` under 60 seconds, then `N min`, `N h`, `N d` (floored), and a time in
  the future or missing reads as `unknown`.

## Top bar

- Hostswatch adds one button to the right of the top bar, left of the system indicators. It holds
  one **chip** per device shown: this device first, when **Show this device** is on, then the
  pinned devices in pin order. A pinned device that left the Tailscale list still shows its chip,
  with the name stored at pin time.
- A chip is, left to right: a vertical **gauge** (6 by 16 px, a track filled from the bottom to
  the memory used percent), the device name, and the memory used percent.
- The gauge's fill and the percent take the level's color: neutral (the panel's text color) for
  `normal`, amber for `warning`, red for `critical`. A `critical` chip also gets a red rounded
  background, so a machine about to fall stands out from across the screen.
- A chip with stale values shows them at 50 % opacity. A chip with no values shows an empty gauge
  and `…` while its first sample runs, `—` after a failed one, `off` when the device is offline,
  and `—` when it is not watchable.
- With no chip to show (this device hidden, nothing pinned), the button shows the Hostswatch
  symbolic icon instead, so the menu stays reachable.
- Clicking a chip opens the menu with that device expanded. Clicking the icon, or the button
  between chips, opens it as it was last left.

## Menu

From top to bottom:

- **Status line**, only when `tailscale` fails: `Tailscale unavailable: <reason>`, where the
  reason is `tailscale not found`, `Tailscale is <BackendState>` (such as `Stopped`), or the first
  line of its error output.
- **Device list**, in a scroll view at most 480 px high, sorted: this device, then the pinned
  devices in pin order, then the other watchable devices, then the other online devices, then
  the offline ones, by name within each group.
- **Footer**: **Preferences**, which opens the preferences window and closes the menu.

A device row shows:

- a dot: green when online (this device always is), grey when offline;
- the name, followed by `this device` in dim text on this device's row, and a pin glyph when
  pinned;
- on the right, for a watchable device with values: a horizontal mini gauge (40 by 6 px, colored
  by level) and the memory used and total, such as `41.2 / 62.0 GiB`, at 50 % opacity when stale;
  with no values: `…`, or the error's short text (see Errors); for an online device that is not
  watchable: its `OS`, or `no SSH name` for an invalid name; offline: `last seen <relative time>`.

Activating a row expands it below itself, and collapses any other; activating the expanded row
collapses it. The menu stays open. A refresh updates the rows in place: the expanded row stays
expanded as long as its device is listed. An offline or unwatchable device expands too, to show
its pin action.

The expanded details of a watchable device, each line in this order:

1. **Memory**: a full-width gauge colored by level, then `41.2 of 62.0 GiB · 66%`.
2. `Swap 12.0 of 15.0 GiB`, when the device has swap.
3. `Pressure 0.0% some · 0.0% full`.
4. **CPU** `34% · load 2.10 1.85 1.50 · 16 CPUs`.
5. **Disk**: one line per filesystem, `<mount>` with a mini gauge (neutral color) and
   `412 of 952 GiB`, then `I/O ↓ 1.2 MB/s read · ↑ 300 kB/s write`.
6. **Network** `↓ 1.2 MB/s · ↑ 300 kB/s`.
7. When the last sample failed: the error's long text, then `Updated <relative time> ago` when
   stale values are shown.
8. The pin action (see Pinning), except on this device's row.

Before the first sample of a watchable device ends, the details show `Sampling…` and the pin
action. An unwatchable device's details hold only the pin action.

## Pinning

- **Pin to top bar** and **Unpin from top bar** are actions of an expanded row of any device but
  this one. Pinning adds the device at the end of the pin order; unpinning removes it. The menu
  stays open and the top bar updates at once.
- Pins are stored as `(ID, name)` pairs; the stored name is refreshed when the list shows a new
  name for the ID.
- Unpinned devices are no longer sampled once the menu closes.

## Errors

The short text goes on the row and the long text in the details. The first rule that matches
wins.

| When | Short | Long |
|---|---|---|
| `ssh` not on `PATH` | `no ssh` | `ssh is not installed.` |
| Killed after 10 seconds | `timeout` | `No answer in 10 s.` |
| stderr has `Permission denied` | `SSH refused` | `SSH login refused: no key was accepted.` |
| stderr has `Host key verification failed` | `host key` | `Unknown host key: connect once with ssh <name> in a terminal.` |
| stderr has `Could not resolve hostname` | `no DNS` | `<name> does not resolve.` |
| Exit code 255 (other SSH errors) | `SSH error` | the last line of stderr |
| Any other exit code other than 0 | `error` | the last line of stderr, else `Exited with <code>.` |
| Output not parsable | `bad output` | `Unexpected output: is this Linux?` |

## Preferences

An Adwaita preferences window with one page; every change applies at once.

- **Top bar**: **Show this device** (switch, on).
- **Sampling**: **Refresh interval** (2 to 60 seconds, 5).
- **Thresholds**: **Memory warning** (50 to 99 %, 80), **Memory critical** (51 to 100 %, 90),
  **Pressure warning** (1 to 99 %, 10), **Pressure critical** (2 to 100 %, 40). A critical value
  at or below its warning value is raised to the warning value plus one when the warning changes,
  and the critical spin's lower bound is the warning value plus one.
- **Pinned devices**: one row per pin, in pin order, with its name and an **Unpin** button; `No
  device pinned. Pin one from the menu.` when there is none.
- **About**: the version (`version-name` of `metadata.json`) and a link to the repository.
- GSettings keys: `show-this-device` (b), `refresh-interval` (i), `memory-warning` (i),
  `memory-critical` (i), `pressure-warning` (i), `pressure-critical` (i), `pinned-devices`
  (a(ss)).

## Lifecycle

- Enabling starts the device list read and the samples the top bar needs.
- Disabling kills every running command, removes every timer and signal connection, and destroys
  the button. The SSH connections it opened close on their own within 60 seconds
  (`ControlPersist`).
- A reply that arrives after a disable, even after a new enable, changes nothing.
- A preference change applies at once: the interval from each device's next sample, thresholds
  and **Show this device** at the next render, which follows immediately.

## Security and privacy

- Every command is an argument array, never a shell string built from data: the only shell
  strings are the fixed collection script and its fixed wrapper.
- A name is passed to `ssh` only when it is a valid SSH target (see Device names): it cannot start
  with `-`, so it is never read as an option.
- Hostswatch only reads: nothing is written on any device, and nothing leaves this machine but
  the SSH sessions to the user's own devices.

## Out of scope

GPU, processes, notifications and alerts, history and graphs, non-Linux devices, agents installed
on a device, password or interactive SSH logins, devices outside the tailnet, opening a terminal
on a device, and reordering pins (unpin and pin again).

## Plans

Each plan is one PR, delivered in order. Its delivery is stamped on the tracking issue, #3.

### MON-P1: repository, this device, top bar, menu, preferences

**Scope**
- The repository, modeled on cr0cK/tailtray: `src/` (extension, prefs, `metadata.json` with
  shell versions 49, 50, 51, GSettings schema, symbolic icon, stylesheets), `tests/`,
  `package.json` with ESLint, `Makefile` with `make check` (schema, `node --check`, `node --test`,
  `gnome-extensions pack`), `.github/workflows` (PR checks on Fedora 43, PR title lint,
  release-please as a GitHub App), pre-commit (ESLint, tests, schema, gitleaks, typos),
  `release-please-config.json` with `src/metadata.json` `version-name`, README, CONTRIBUTING,
  AGENTS.md, `CLAUDE.md` (`@AGENTS.md`), LICENSE (MIT), PR template.
- Spec sections: Audience and environment, Sampling (this device only), Metrics, Levels,
  Formatting, Top bar (this device's chip and the icon), Menu (this device's row and details, the
  footer), Errors (the rows that apply to a local command), Preferences (all but Pinned devices),
  Lifecycle, Security and privacy.
- `scripts/fake-collect`: a stand-in for the collection command, answering from fixture files,
  so tests and screenshots never show a real machine. `scripts/sandbox.sh` (mutter devkit),
  `scripts/verify.sh` (headless scenarios), and `scripts/screenshots.sh`.

**Temporary restrictions**
- No `tailscale` call, no device list, no SSH, no status line: MON-P2. This device is named by the
  local host name, and the menu lists only it.
- No pinning, no **Pinned devices** preference group, no `pinned-devices` key: MON-P2.

**Acceptance**
- `node --test` covers the pure modules: parsing every section (with PSI missing, no swap, `df`
  duplicates by device, more than 6 filesystems), every rate with one sample, two, and a counter
  that went down, every level boundary for memory and pressure, every formatting boundary, and
  the error table.
- `make check` and `npm run lint` pass; CI is green.
- Headless GNOME Shell 49 with the fake: screenshots of the chip in `normal`, `warning`,
  `critical`, stale, first sample, and failed; of the icon with **Show this device** off; of the
  menu with this device expanded; and of the preferences window. No `JS ERROR` or `JS WARNING` in
  the shell log.
- With the fake: a sample sleeping past 10 s is killed and shows `timeout`; samples never overlap
  (a slow fake, counted calls); a changed interval applies from the next sample; disabling while
  a sample sleeps leaves no child process and no timer, and a reply delayed past a disable and
  re-enable changes nothing.
- The same headless run passes on GNOME Shell 51.
- A real run on a workstation (not the fake) shows plausible values, compared with `free -b` and
  `df -kP`; its screenshots stay out of the repository.

**Technical notes**
- **Collection script**, fixed, sent verbatim, with no single quote in it:

  ```sh
  export LC_ALL=C
  for f in uptime stat meminfo loadavg pressure/memory diskstats net/dev; do
    echo "@@$f"; cat /proc/$f 2>/dev/null
  done
  echo @@nproc; nproc 2>/dev/null
  echo @@df; df -kP -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null
  echo @@end
  ```

  Sections start at a line `@@<name>`; a missing file yields an empty section.
- **Subprocess**: copy tailtray's `CommandRunner` (`src/runner.js` there): argument arrays,
  `communicate_utf8_async`, a per-call time limit with `force_exit()`, kill all on destroy. Make
  the time limit overridable by `HOSTSWATCH_TIMEOUT_SECONDS` for the tests, and the local command
  by `HOSTSWATCH_LOCAL_COMMAND` (an executable run instead of `sh`, with the same arguments), which
  the headless scripts point at `scripts/fake-collect`.
- **Pure modules** (no `gi://` import), tested by `node --test`: `parse.js` (script output to a
  sample), `metrics.js` (rates from two samples), `levels.js`, `format.js`, `errors.js`,
  `devices.js` (MON-P2). The GNOME side: `extension.js` (button, chips, menu), `sampler.js` (one
  sample in flight per device, timers, generations), `prefs.js`.
- **Stale replies**: each enable has a generation, and each device's sample a sequence number;
  a completion whose generation or sequence is stale returns without touching anything.
- **Colors** come from `stylesheet-dark.css` and `stylesheet-light.css` (the Shell loads the one
  for its style; each is complete), as tailtray does; the top bar is dark in both. Amber and red
  must keep a 4.5:1 contrast on the panel and on the menu in both styles.
- **Gauges**: an `St.Widget` track with an `St.Widget` fill whose height (or width) is set in
  pixels from the percent; no Cairo drawing is needed.
- **Chip click**: each chip is a reactive `St.BoxLayout` whose `button-press-event` records the
  device to expand and returns `Clutter.EVENT_PROPAGATE`, so the `PanelMenu.Button` opens its
  menu as usual; the menu's `open-state-changed` expands the recorded device.
- Reuse tailtray's AGENTS.md pitfalls (GJS, St, Clutter) and its headless recipe
  (`scripts/lib/headless.sh` there): headless Wayland shell in `dbus-run-session`, keyfile
  GSettings, the unsafe-mode helper for Eval and Screenshot.

### MON-P2: tailnet devices over SSH, pinning

**Scope**: spec sections Devices, Device names, Sampling (other devices, the menu-open rules),
Top bar (pinned chips), Menu (status line, every row kind, sorting), Pinning, Errors (every
row), Preferences (Pinned devices, `pinned-devices`).

**Prototype** (first, throwaway, on two real tailnet machines)
1. With the Sampling options, three samples in a row from a `Gio.Subprocess` with piped stdout
   and stderr: the first ends in under 3 s, the next two in under 0.5 s, and none waits for the
   `ControlPersist` master to exit. Fail: an outbox entry with the replacement (a master started
   apart with its output silenced).
2. A device whose SSH port never answers is killed at 10 s and shows `timeout`, and the other
   devices' samples are not delayed meanwhile.

**Acceptance**
- `node --test`: names and SSH targets (invalid names, uppercase, missing `DNSName`), the device
  list and its sort, watchability, the `tailscale` failure reasons, pin storage and renames.
- Headless GNOME Shell 49 and 51 with `scripts/fake-tailscale` and `scripts/fake-ssh` (answering
  per target from fixture files, recording calls): screenshots of two pinned chips (one
  `critical`), the menu with every row kind, a failed device's details for each error, the status
  line, and the Pinned devices group. Calls counted: no SSH call for an unpinned device while the
  menu is closed; one sample in flight per device; a failed device is sampled again after 30 s,
  not 5 s; pin and unpin from the menu change `pinned-devices` and the chips at once; clicking a
  chip opens the menu with that device expanded.
- A real run between two tailnet machines, each watching the other, shows both chips with values
  that match `free -b` on each, and a device whose SSH is closed shows its error; screenshots
  stay out of the repository.

**Technical notes**
- **`tailscale status --json`** fields used: `BackendState`, `Self` and `Peer[*]` (`ID`,
  `DNSName`, `HostName`, `OS`, `Online`, `LastSeen`). Every field is optional. Go's zero time
  (`0001-01-01T00:00:00Z`) reads as missing. It exits 0 when stopped: parse stdout first.
- **SSH**: ConnectTimeout does not bound a connection whose TCP handshake succeeds but whose
  server never answers (seen on a real tailnet), so the 10 s time limit is the real bound.
- **`ControlPersist`**: OpenSSH 9 daemonizes the master with its standard streams detached, so the
  first sample's pipes close when the remote command ends (checked on OpenSSH on Fedora 43); the
  prototype confirms it from GJS.
- Fixtures and screenshots use fictional devices (`tail1234.ts.net`, `100.64.x.y`), never a real
  tailnet.
