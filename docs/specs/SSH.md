---
code: SSH
status: draft
version: v0.2
created: 2026-12-07
builds-on: MON
tracking: "#31"
---

# Hostswatch — SSH specification

SSH builds on MON (`docs/specs/MON.md`) and lets the user watch a Linux machine that Tailscale
does not list: a machine outside the tailnet, or one the tailnet cannot reach at the moment but
the user's own SSH setup can, over the local network or through a jump host. The user declares
such a device in the preferences by the name they give `ssh`, an alias of their `~/.ssh/config`
or a host name; the path to the machine (address, user, key, port, `ProxyJump`) stays in
`~/.ssh/config`, which already chooses it. A declared device is then sampled, pinned, and shown
like a tailnet device, and Hostswatch works without Tailscale at all. Every MON and MON2 rule
holds unless a rule below changes it. SSH replaces these parts of MON: in Audience and
environment, that the `tailscale` CLI is what lists the other devices and that without it only
this device is watched; in Out of scope, "devices outside the tailnet"; and in Menu, when the
status line shows.

## SSH devices

- An **SSH device** is a device the user declared by its **SSH name**: the destination passed to
  `ssh`, such as `fractal`, `fractal-remote`, or `nas.home.example.org`. It is stored in the
  `ssh-devices` key (see Preferences), in the order the user added them.
- An SSH name matches `^[a-z0-9][a-z0-9.-]{0,252}$`: letters, digits, `-`, and `.`, lowercase,
  never starting with `-` or `.`, so it can never be read as an option. A user, a port, or an
  address with a `:` (IPv6) is not an SSH name: it goes in a `~/.ssh/config` entry, whose `Host`
  is then the SSH name. What the user types is trimmed and lowercased before it is checked.
- At most 10 SSH devices. A stored value edited elsewhere is read lowercased, with each valid
  name once, the first 10 only; an invalid one is ignored.
- An SSH device's ID is `ssh:<SSH name>`, and its name is its SSH name. It is always watchable:
  Hostswatch has no other source for whether it is up than its own samples. Its OS is not known
  before a sample; a sample that does not parse shows MON's `bad output` error
  (`Unexpected output: is this Linux?`).
- An SSH device is sampled exactly like a tailnet device (MON, Sampling): the same stream, the
  same options, with its SSH name as the destination, so `ssh` applies the user's
  `~/.ssh/config` for that name, `Match` rules and `ProxyJump` included. The SSH name is also the
  destination of **Open htop** (MON2, Opening htop).
- MON's Device names rule that a name longer than 12 characters is ellipsized in the top bar
  applies to SSH names; the menu and the preferences show them in full.

## The device list

- The menu's list is this device, the tailnet devices read from `tailscale` (MON, Devices), and
  the SSH devices. The SSH devices are read from the settings: adding or removing one changes
  the list at the next render, which follows at once, without waiting for a `tailscale` read.
- A tailnet device whose name equals an SSH device's SSH name is not listed: the SSH device
  stands for it. Both would run the same `ssh <name>`, and the SSH device's ID does not change
  when the machine leaves the tailnet or the user switches tailnets, so its pin holds.
- An SSH device whose SSH name equals this device's name is listed like any other: it is the
  user's declaration, and its samples go through `ssh`.
- Sorting (MON, Menu) is unchanged, an SSH device being watchable: this device, the pinned
  devices in pin order, then the other watchable devices, SSH devices among them, by name, then
  the other online devices, then the offline ones.
- When `tailscale` fails, the tailnet devices are forgotten as MON says, and the SSH devices stay
  listed and sampled.

## Menu

- The **status line** (MON, Menu) shows when `tailscale` fails, except when it is not found on
  `PATH` and at least one SSH device is declared: a user who watches only SSH devices may not use
  Tailscale at all. Every other failure still shows it.
- An SSH device's row is a watchable device's row (MON, Menu), with these differences:
  - its dot is green after a successful sample, and grey before its first sample ends and while
    its last sample failed: there is no `Online` to read;
  - its name is followed by `ssh` in dim text, then by the pin button, so the user can tell it
    from a tailnet device;
  - it is never `off` and never shows `last seen`.
- An SSH device's chip (MON, Top bar) follows MON's rules for a watchable device: `…` while its
  first sample runs, `—` after a failed one. It is never `off`.

## Pinning

- An SSH device is pinned as any device (MON, Pinning), under its ID `ssh:<SSH name>` and its
  SSH name.
- Removing an SSH device in the preferences also removes its pin, so no chip is left with `—`
  for a device the user removed.

## Preferences

- A new group, **SSH devices**, before **Pinned devices**, with the description `Devices reached
  with ssh <name>, outside Tailscale. The path to each one comes from your ~/.ssh/config.`
- One row per SSH device, in the stored order, with its SSH name and a **Remove** button.
- Then an entry row, **Add a device**: the user types an SSH name and presses <kbd>Enter</kbd> or
  the row's apply button. A valid name not already declared is added at the end, and the entry
  is cleared. Otherwise nothing is added, the entry keeps the text, and the row shows why, in its
  subtitle-style error under it: `Letters, digits, - and . only. Put a user or a port in
  ~/.ssh/config.` for an invalid name, `Already in the list.` for a duplicate, and `At most 10
  devices.` when 10 are declared, in which case the entry is insensitive.
- Adding a device does not test it: its first sample, as soon as the menu opens or the device is
  pinned, shows any error with MON's Errors table, whose texts already name the fix (`Unknown host
  key: connect once with ssh <name> in a terminal.`).
- GSettings key: `ssh-devices` (as), empty by default.

## Security and privacy

- An SSH name is passed to `ssh` only when it matches the pattern above: it cannot start with
  `-`, so it is never read as an option, and it holds no space, quote, or shell character. It is
  never placed in a shell string: it is an element of `ssh`'s argument array, as MON's Security
  and privacy requires.
- Hostswatch stores the SSH names only, never an address, a user, or a key.

## Out of scope

Testing an SSH device when it is added, a user or port in the SSH name, IPv6 addresses written
in the SSH name (use a `~/.ssh/config` entry), reordering SSH devices (remove and add again),
renaming one, importing the `Host` entries of `~/.ssh/config`, and SSH devices that run anything
but Linux.

## Plans

Each plan is one PR, delivered in order. Its delivery is stamped on the tracking issue, #31.

### SSH-P1: SSH devices

**Scope**: every section of this spec.

**Acceptance**
- `node --test`: SSH name checks (valid, uppercase lowercased, leading `-` or `.`, `user@host`,
  `host:22`, spaces, 253 characters and 254), stored-value normalization (duplicates, invalid
  entries, more than 10), the list with SSH devices (sorting, a tailnet device hidden by an SSH
  device of the same name, a name equal to this device's, `tailscale` failing), the status line
  rule, and the removal of a pin with its device.
- Headless GNOME Shell 49 and 51 with the fakes: with `tailscale` absent from `PATH` and two SSH
  devices declared, no status line, both rows with `ssh` and values from `scripts/fake-collect`;
  a tailnet device and an SSH device with the same name show one row; adding a name from the
  preferences, through the entry, shows its row in the menu at once, and an invalid name and a
  duplicate show their error; removing a pinned SSH device removes its chip; a failing SSH
  device's row shows a grey dot and its error. Screenshots of the menu with SSH devices, a pinned
  SSH device's chip, and the **SSH devices** group with an error; no `JS ERROR` or `JS WARNING`.
- A real run from one machine watching another through a `~/.ssh/config` alias that the tailnet
  does not list shows values that match `free -b` there; screenshots stay out of the repository.
- README: SSH devices are described, and `scripts/screenshots.sh` regenerates the images that
  change.

**Technical notes**
- `src/devices.js` gains the SSH name check, the normalization of `ssh-devices`, and the merge
  into `deviceList()`; keep it pure. `isSshTarget()` stays as it is for tailnet names.
- `scripts/fake-collect` already answers per SSH target: give it fictional SSH names
  (`example.org` host names, no real machine). `scripts/verify.sh` hides `tailscale` by a
  `PATH` without the fake for the no-Tailscale scenario.
- The **Add a device** entry is an `Adw.EntryRow` with `show-apply-button`, which emits `apply`
  on <kbd>Enter</kbd> and on its button; the error is a label under it in the group, as the
  Terminal group shows its reason.
- Removing a device writes `pinned-devices` first, when it was pinned, then `ssh-devices`: the
  extension may render between the two writes, and an unpinned device still listed for a moment
  is harmless, where a pin whose device is gone would flash a `—` chip.
