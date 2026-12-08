---
code: MON
status: done
version: v0.1
created: 2026-12-06
amended: [v0.1, v0.2]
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
- A watched device runs Linux with `/proc`, a POSIX `sh`, and GNU coreutils `df` and `timeout`, and accepts a
  non-interactive SSH login from this user, with a login shell that runs a `-c` command: a key in
  the SSH agent or in `~/.ssh/config`, and its host key already in `known_hosts`. Hostswatch never
  prompts, never stores a credential, never runs `sudo`, and installs nothing on any device.
- The SSH target of a device is its name (see Device names), so the user's `~/.ssh/config` entries
  for that name (user, key, port) apply.

## Devices

- The device list comes from `tailscale status --json`: `Self` is this device and each `Peer`
  entry another device. A device is identified by its `ID`, and shows its name, `OS`, `Online`,
  and `LastSeen`.
- The list is read when the extension is enabled, every 30 seconds, and when the menu opens, with
  at most one read running at a time: a read requested while one runs is dropped. A read is
  killed after 10 seconds.
- `tailscale` fails when it is missing, is killed at its time limit, exits with a code other than
  0, prints output that is not a JSON object with a `Self` object, or reports a `BackendState`
  other than `Running`. Then the list holds this device only, the last list read
  is forgotten, and the menu shows the status line of Menu. This device is then named by the
  first label of the local host name.
- A `Peer` entry without an `ID` string is ignored. A missing `OS` reads as empty, a missing
  `Online` as offline, and a missing `LastSeen` as unknown. A `Peer` with a `Location` object is a
  relay of a VPN provider (Mullvad), not a device of the tailnet: it is not listed.
- A device is **watchable** when it is this device, or when it is online, its `OS` is `linux`,
  its name is a valid SSH target (see Device names), and it is not shared in from another tailnet.
  Only watchable devices are sampled. A device is **shared in** when its `ShareeNode` is true, or
  when its `DNSName` has a domain other than the one of `Self`'s `DNSName`: it belongs to someone
  else, and Hostswatch never logs into it.

## Device names

- A device's name is the first label of its `DNSName` (`nas` for `nas.tail1234.ts.net.`),
  else its `HostName`, lowercased.
- A name is a valid SSH target when it matches `^[a-z0-9][a-z0-9-]{0,62}$`. Any other name is
  shown but never passed to `ssh`, so a name can never be read as an option.
- Names longer than 12 characters are ellipsized in the top bar. The menu shows every name in
  full, unless SSH devices are declared: the menu is then at most 480 px wide, and a row's name
  that does not fit in its row ellipsizes its end (SSH, SSH devices).

## Sampling

- A **sample** is one run of the collection script (see Technical notes of MON-P1) on a device,
  or its equivalent. This device is read inside the Shell, with no process: the same `/proc`
  files, read asynchronously, and the filesystem sizes from asynchronous `statfs` calls (see
  Filesystems in Metrics). Another device runs the script in a loop over one long-lived
  connection, its **stream**:
  `ssh <options> <name> 'exec sh -c '"'"'<loop>'"'"' hostswatch <interval>'`, where `<loop>`
  runs the script, then sleeps `$1` seconds (the refresh interval), and again; each run's output,
  up to its `@@end` line, is one sample. A sample of another device is the newest block its
  stream printed since the previous sample, or the next one. The options are
  `-T -o BatchMode=yes -o ConnectTimeout=5 -o ServerAliveInterval=5 -o ServerAliveCountMax=2
  -o ClearAllForwardings=yes -o ForwardAgent=no -o ForwardX11=no -o PermitLocalCommand=no
  -o UpdateHostKeys=no -o ControlMaster=auto -o ControlPath=<runtime>/hostswatch/%C
  -o ControlPersist=120`. The `exec sh -c` wrapper makes the loop run in `sh` whatever the
  remote login shell is, as long as that shell accepts a `-c` command. Every other SSH setting,
  such as the user, the key, the port, or a `HostName`, comes from the user's `~/.ssh/config`.
- `<runtime>` is the user runtime directory (`GLib.get_user_runtime_dir()`). Hostswatch creates
  `<runtime>/hostswatch` with mode 0700 when the extension is enabled; when it cannot, the
  `ControlMaster`, `ControlPath`, and `ControlPersist` options are left out and each stream logs
  in anew. The persistent connection means one SSH login per device for as long as it is sampled,
  not one per stream; it closes 2 minutes after the device's last stream. After a sample of
  another device times out or its stream exits with 255, Hostswatch closes that device's shared
  connection (`ssh -O exit`), so a connection left dead by a suspend or a network change does not
  fail the retry too.
- A stream is opened by the first sample of a device, and again by the first sample after a
  failure, after a change of the refresh interval, or after a change of the device's name. It is
  killed when its sample fails, when the device stops being sampled, and on disable; in steady
  state, sampling starts no process.
- The devices sampled are:
  - this device, when the top bar shows it or the menu is open;
  - every pinned watchable device, always;
  - every other watchable device, while the menu is open.
- Each sampled device has at most one sample running. Its next sample starts one **refresh
  interval** (see Preferences, 5 seconds by default) after the previous one ended, or 30 seconds
  after a failed one. A new interval applies to the next sample scheduled after the change.
- At most 4 samples run at once across all devices. A sample that is due while 4 run waits, and
  the one that has waited longest starts first; samples that become due together start in the
  order of the menu's device list (this device, then the pinned devices, then the others), so a
  device whose samples keep failing never starves the others.
- A device that stops being sampled and becomes sampled again (the menu reopens) is sampled when
  its next sample is due: one interval after its last success, 30 seconds after its last failure,
  at once when it has none.
- A device that stops being sampled has its running sample killed and its timer removed; it keeps
  its last values. A killed sample is not a failure.
- Opening the menu starts a sample at once for every watchable device that has no sample running
  and whose last sample ended more than one refresh interval ago, a failed one included: opening
  the menu cuts the 30-second wait short.
- A sample fails when the command cannot start, runs longer than 10 seconds, exits with a code
  other than 0, or its output does not hold the `@@end` marker and a `meminfo` section with
  `MemTotal` and `MemAvailable`. For another device, it runs longer than 10 seconds when its
  stream prints no block within 10 seconds of the sample's start, and it fails as an exit when its
  stream ends. At 10 seconds the sample is settled as failed at once, whether or
  not its process has exited and its pipes closed: the process is killed and its reply, if one
  comes later, is ignored. The device then keeps its last values, marked stale, with the error of
  Errors.
- A device that goes offline, leaves the list, stops being watchable, or changes its name forgets its values, its
  error, and its rate baselines, and a sample of it still running is killed and its reply
  ignored.

## Metrics

All values come from one sample, except rates, which compare two consecutive successful samples
of the same device. With one successful sample, every rate shows `…`. The elapsed time of a rate
is the difference between the two samples' `/proc/uptime` first fields, so it is the device's own
clock. Over more than 2 minutes (the menu stayed closed, the device slept), there is no rate: the
average would not be a current value.

- A different `boot_id` (`/proc/sys/kernel/random/boot_id`), or an elapsed time that is not above
  zero, resets every rate baseline of the device: its rates show `…` until the next sample.
- Disk and network rates are summed over the disks and interfaces present in both samples, each
  compared with its own previous counters; one whose counter went down is left out of the sum.
- A CPU field that went down counts as 0; a CPU total that did not grow shows the CPU usage as
  `…`.
- A section that is empty or unparsable shows its line as `n/a`, except `meminfo`, which fails
  the sample.

| Metric | Definition |
|---|---|
| Memory used | `MemTotal − MemAvailable`, and its percent of `MemTotal` |
| Swap used | `SwapTotal − SwapFree`; not shown when `SwapTotal` is 0 |
| Memory pressure | `some avg10` and `full avg10` of `/proc/pressure/memory`, in percent; `n/a` when the file is missing |
| CPU usage | `1 − Δ(idle + iowait) / Δ(user + nice + system + idle + iowait + irq + softirq + steal)` of the `cpu` line of `/proc/stat`, in percent |
| Load average | The three first fields of `/proc/loadavg`, with the CPU count: the number of `cpuN` lines of `/proc/stat` |
| Filesystems | The `df -klPT` rows of local filesystems, without the FUSE ones (type `fuse` or `fuse.*`, such as a cloud drive) and with `df` sent SIGTERM after 3 seconds and SIGKILL a second later, so a hung mount cannot stall the sample; one per distinct device (first column), each at its shortest mount point, sorted by mount point, at most 6; size and used in KiB. On this device, the same filesystems come from `/proc/self/mounts` (those `df -l` keeps, less the types the script excludes and FUSE) with their `statfs` size and used, and none when the sizes take over 3 seconds |
| Disk I/O | Δ sectors read and written (fields 6 and 10 of `/proc/diskstats`) × 512 per second, summed over whole disks: names matching `^(sd[a-z]+\|vd[a-z]+\|xvd[a-z]+\|nvme\d+n\d+\|mmcblk\d+)$` |
| Network | Δ received and transmitted bytes of `/proc/net/dev` per second, summed over every interface except `lo` and names starting with `veth`, `docker`, `br-`, `virbr`, `cni`, `flannel`, or `tailscale` |

## Levels

- Each watched device has a **memory level**: `normal`, `warning`, or `critical`, the higher of:
  - memory used percent ≥ **Memory critical** → `critical`, else ≥ **Memory warning** →
    `warning`;
  - pressure `some avg10` ≥ **Pressure critical** → `critical`, else ≥ **Pressure warning** →
    `warning`.
- The values compared are the values shown: memory rounded to a whole percent, pressure to one
  decimal, so a chip that reads `90%` is critical at a 90 % threshold.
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
  pinned devices in pin order, at most 5 (see Pinning). A pinned
  device that is not in the device list (it left the tailnet, or `tailscale` fails) still shows
  its chip, with the name stored at pin time and `—`.
- A chip is, left to right: a vertical **gauge** (6 by 16 px, a track filled from the bottom to
  the memory used percent), the device name, and the memory used percent.
- The gauge's fill and the percent take the level's color: neutral (the panel's text color) for
  `normal`, amber for `warning`. A `critical` chip gets a red rounded background with its gauge
  fill, name, and percent in white, so a machine about to fall stands out from across the screen.
- A chip with stale values shows them at 60 % opacity. Every text of a chip keeps a 4.5:1 contrast
  against what it is drawn on, stale or not. A chip with no values shows an empty gauge
  and `…` while its first sample runs, `—` after a failed one, `off` when the device is offline,
  and `—` when it is not watchable.
- The chips that do not fit the room left of the system indicators (the right half of the top
  bar, less the other indicators) fold, from the last, into one `+N` chip, N being their number.
  It takes the worst level among them: amber for a warning, the red pill for a critical, so a
  machine about to fall is never hidden. The first chip always shows. The fit is recomputed when
  the chips, the screen, the clock, or the other indicators change size.
- With no chip to show (this device hidden, nothing pinned), the button shows the Hostswatch
  symbolic icon instead, so the menu stays reachable.
- Clicking a chip opens the menu with that device expanded: when the menu opens, the chip under
  the pointer, if any, names the device, but only when a pointer button opened it (the Shell's
  current event is a button press or release). Opening the menu from the keyboard, by touch, on the
  icon, or between chips opens it as it was last left. A chip whose device is not in the device
  list opens the menu as it was last left.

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
- the name, followed by `this device` in dim text on this device's row, or by the pin button on
  any other row (see Pinning);
- on the right, for a watchable device with values: a horizontal mini gauge (40 by 6 px, colored
  by level) and the memory used and total, such as `41.2 / 62.0 GiB`; when the last sample failed:
  the error's short text (see Errors) in amber, in place of the values; with no values and no
  error: `…`; for an online device that is not
  watchable: `shared device` when shared in, else its `OS` (`unknown OS` when missing), or
  `no SSH name` for an invalid name; offline: `last seen <relative time>`.

Activating a watchable device's row expands it below itself, and collapses any other;
activating the expanded row collapses it. Activating the row of a device that is not watchable
does nothing: it has no details. The menu stays open. A refresh updates the rows in place: the
expanded row stays expanded as long as its device is listed.

The expanded details of a watchable device, each line in this order:

1. **Memory**: a full-width gauge colored by level, then `41.2 of 62.0 GiB · 66%`.
2. `Swap 12.0 of 15.0 GiB`, when the device has swap.
3. `Pressure 0.0% some · 0.0% full`.
4. **CPU** `34% · load 2.10 1.85 1.50 · 16 CPUs`.
5. **Disk**: one line per filesystem, `<mount>` with a mini gauge (neutral color) and
   `412 of 952 GiB`, then `I/O ↓ 1.2 MB/s read · ↑ 300 kB/s write`. The filesystem lines form a
   grid: their gauges start at one x, and their sizes are right-aligned on one edge.
6. **Network** `↓ 1.2 MB/s · ↑ 300 kB/s`.
7. When the last sample failed: the error's long text, then `Updated <relative time> ago` when
   stale values are shown (`Updated just now` under a minute). Stale values in the details are at 60 % opacity.

The numbers of lines 1 to 6 are bold (a percent sign with its number), and their words and units
stay regular, so the values read at a glance; at the critical level the memory line is bold in
full, as its red already says. Before the first sample of a watchable device
ends, the details show `Sampling…`.

## Pinning

- Every row but this device's has a pin button after the name. A pinned device's pin always
  shows; an unpinned device's pin shows dimmed while its row is hovered or focused, and is
  hidden otherwise; a hidden pin does not react, so a tap there expands the row. Clicking the pin
  pins or unpins the device and leaves the rows as they were (it neither expands nor collapses
  one). From the keyboard, <kbd>P</kbd> on a focused row does the same. Its accessible name is
  `Pin to top bar` or `Unpin from top bar`. Pinning adds the device at the end of the pin order; unpinning removes it. With 5
  devices pinned, an unpinned device's pin stays hidden and does not react. The menu stays open
  and the top bar updates at once.
- Pins are stored as `(ID, name)` pairs; the stored name is refreshed when the list shows a new
  name for the ID. A stored value edited elsewhere is read with each ID once, the first 5 only.
- Unpinned devices are no longer sampled once the menu closes.

## Errors

The short text goes on the row and the long text in the details. The first rule that matches
wins. The SSH rows (from `host key` to `SSH error`) apply to remote samples only: a local sample
that exits with any code other than 0 reads `error`.

| When | Short | Long |
|---|---|---|
| `ssh` not on `PATH` | `no ssh` | `ssh is not installed.` |
| The command cannot start | `error` | `Could not start: <message>.` |
| Settled after 10 seconds | `timeout` | `No answer in 10 s.` |
| stderr has `REMOTE HOST IDENTIFICATION HAS CHANGED` | `host key` | `The host key of <name> changed: check the device before you trust it again.` |
| stderr has `Host key verification failed` | `host key` | `Unknown host key: connect once with ssh <name> in a terminal.` |
| stderr has `Permission denied` | `SSH refused` | `SSH login refused: no key was accepted.` |
| stderr has `Could not resolve hostname` | `no DNS` | `<name> does not resolve.` |
| Exit code 255 (other SSH errors) | `SSH error` | the last non-empty line of stderr, else `SSH failed with exit 255.` |
| Any other exit code other than 0 | `error` | the last non-empty line of stderr, else `Exited with <code>.` |
| Output not parsable | `bad output` | `Unexpected output: is this Linux?` |

The `tailscale` reasons of the status line follow the same order: `tailscale not found`,
`tailscale did not answer in 10 s`, `Tailscale is <BackendState>`, `unexpected tailscale output`,
else the last non-empty line of its stderr, else `tailscale exited with <code>`.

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
  the button. The SSH connections it opened close on their own within 2 minutes
  (`ControlPersist`).
- A reply that arrives after a disable, even after a new enable, changes nothing.
- A preference change applies at once: the interval from each device's next sample, thresholds
  and **Show this device** at the next render, which follows immediately.

## Security and privacy

- Every command is an argument array, never a shell string built from data: the only shell
  strings are the fixed collection script, its fixed loop, and their fixed wrapper, whose one
  argument is the refresh interval, an integer of the schema's range.
- A name is passed to `ssh` only when it is a valid SSH target (see Device names): it cannot start
  with `-`, so it is never read as an option.
- Hostswatch only reads `/proc` and runs `df` (this device: `statfs`) on a device: it writes nothing there beyond what the
  device's SSH server records of a login, and its SSH sessions forward nothing and run no local
  command. The SSH destination, and any proxy, are the user's own `~/.ssh/config` for the
  device's name.

## Out of scope

GPU, processes, notifications and alerts, history and graphs, non-Linux devices, agents installed
on a device, password or interactive SSH logins, devices outside the tailnet, opening a terminal
on a device, reordering pins (unpin and pin again), and devices shared into the tailnet from
another one (they are listed, and sampled like any other, failing with an SSH error when they
refuse the login).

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
- Spec sections: Audience and environment, Sampling (this device only, including its sampling
  while the menu is open and **Show this device** is off), Metrics, Levels,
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
- With the fake: a sample sleeping past 10 s is settled as `timeout` at 10 s, also when the fake
  leaves a background child holding its stdout open; samples never overlap (a slow fake, counted
  calls); a changed interval applies from the next sample; with **Show this device** off, opening
  the menu starts a local sample and closing it stops sampling (counted calls); disabling while a
  sample sleeps leaves no child process and no timer, and a reply delayed past a disable and
  re-enable changes nothing.
- The same headless run passes on GNOME Shell 51 (the agent host). GNOME Shell 50 is declared in
  `metadata.json` without its own run: the APIs used are the same from 49 to 51, and any
  difference found between 49 and 51 is handled for 50 too.
- A real run on a workstation (not the fake) shows plausible values, compared with `free -b` and
  `df -kP`; its screenshots stay out of the repository.

**Technical notes**
- **Collection script**, fixed, sent verbatim, with no single quote in it:

  ```sh
  export LC_ALL=C
  for f in uptime stat meminfo loadavg pressure/memory diskstats net/dev; do
    echo "@@$f"; cat /proc/$f 2>/dev/null
  done
  echo @@boot_id; cat /proc/sys/kernel/random/boot_id 2>/dev/null
  echo @@df; timeout -k 1 3 df -klPT -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null
  echo @@end
  ```

  Sections start at a line `@@<name>`; a missing file yields an empty section.
- **Subprocess**: start from tailtray's `CommandRunner` (`src/runner.js` there): argument arrays,
  `communicate_utf8_async`, a per-call time limit with `force_exit()`, kill all on destroy. Unlike
  tailtray's, the time limit settles the result at once and cancels that call's own
  `Gio.Cancellable`, without waiting for EOF: a child left by the command can hold the pipes open
  (greenlight met it with `gh`). Make
  the time limit overridable by `HOSTSWATCH_TIMEOUT_SECONDS` for the tests, and the local reader
  by `HOSTSWATCH_LOCAL_COMMAND` (an executable run as `<command> -c <script>` for each sample of
  this device, in place of reading `/proc`), which the headless scripts point at
  `scripts/fake-collect`; and this device's name by
  `HOSTSWATCH_LOCAL_NAME`, so headless screenshots never show a real host name.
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
- **Chip click**: the menu's `open-state-changed` (open) reads `global.get_pointer()` and expands
  the device of the chip whose transformed box holds it, if any. This needs no event handler on
  the chips, so it works the same with the pointer-press code of Shell 49 and the
  `Clutter.ClickGesture` of Shell 51.
- **Rows that keep the menu open**: `PopupBaseMenuItem.activate()` emits `activate`, which closes
  the menu. Device rows override `activate()` to act without calling the
  parent, as tailtray's keep-open rows do; keyboard activation goes through the same method.
- **Shell 51**: `PopupMenu.open()` and `close()` take a parameters object in 51
  (gjs.guide porting guide); call them only through `PanelMenu.Button`'s own handling, or pass
  what each version takes.
- Reuse tailtray's AGENTS.md pitfalls (GJS, St, Clutter) and its headless recipe
  (`scripts/lib/headless.sh` there): headless Wayland shell in `dbus-run-session`, keyfile
  GSettings, the unsafe-mode helper for Eval and Screenshot.

### MON-P2: tailnet devices over SSH, pinning

**Scope**: spec sections Devices, Device names, Sampling (other devices, the menu-open rules),
Top bar (pinned chips), Menu (status line, every row kind, sorting), Pinning, Errors (every
row), Preferences (Pinned devices, `pinned-devices`).

**Prototype** (first, throwaway, on two real tailnet machines)
1. With the Sampling options, three samples in a row from a `Gio.Subprocess` with piped stdout
   and stderr: each completes when its remote command ends, none waits for the `ControlPersist`
   master to exit, and `ssh -O check` reports the same master PID after each. The times are
   reported, not judged. Fail: an outbox entry with the replacement (a master started apart with
   its output silenced).
2. Three failure kinds, each settled by 10 s with the other devices' samples not delayed: a
   closed port, a port that accepts TCP but never sends the SSH banner, and an authenticated
   command that hangs (`sleep 60` in place of the script).

**Acceptance**
- `node --test`: names and SSH targets (invalid names, uppercase, missing `DNSName`), the device
  list and its sort, watchability, the `tailscale` failure reasons, pin storage and renames.
- Headless GNOME Shell 49 and 51 with `scripts/fake-tailscale` and `scripts/fake-ssh` (answering
  per target from fixture files, recording calls): screenshots of two pinned chips (one
  `critical`), the top bar with 5 pinned devices and no pin on a hovered unpinned row, the menu with
  every row kind, a failed device's details for each error, the status
  line, and the Pinned devices group. Calls counted: no SSH call for an unpinned device while the
  menu is closed; one sample in flight per device; a failed device is sampled again after 30 s,
  not 5 s; pin and unpin from a row's pin button change `pinned-devices` and the chips at once; clicking a
  chip opens the menu with that device expanded; at 1280 px, 6 chips fold the last ones into
  `+N`, red when one of them is critical.
- A real run between two tailnet machines, each watching the other, shows both chips with values
  that match `free -b` on each, and a device whose SSH is closed shows its error; screenshots
  stay out of the repository.

**Technical notes**
- **`tailscale status --json`** fields used: `BackendState`, `Self` and `Peer[*]` (`ID`,
  `DNSName`, `HostName`, `OS`, `Online`, `LastSeen`). Every field is optional. Go's zero time
  (`0001-01-01T00:00:00Z`) reads as missing. It exits 0 when stopped: parse stdout first.
- **SSH**: a device whose TCP port accepts but whose SSH server never answered was seen on a real
  tailnet outliving `ConnectTimeout=5`; the 10 s settle is the bound that holds in every case.
- **`ControlPersist`**: OpenSSH 9 daemonizes the master with its standard streams detached, so the
  first sample's pipes close when the remote command ends (checked on OpenSSH on Fedora 43); the
  prototype confirms it from GJS.
- Fixtures and screenshots use fictional devices (`tail1234.ts.net`, `100.64.x.y`), never a real
  tailnet.
