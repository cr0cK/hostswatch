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
holds unless a rule below changes it. Since the device list grows, SSH also clears the device
rows: the pin button leaves them for the details, next to **Open htop**. SSH replaces these parts
of MON and MON2: in MON's Audience and environment, that the `tailscale` CLI is what lists the
other devices and that without it only this device is watched; in MON's Out of scope, "devices
outside the tailnet"; in MON's Menu, when the status line shows and what follows a row's name;
MON's Pinning, but for the pin storage; and in MON2, the **Open htop** item, which becomes a
button of the action line.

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
- A device row shows, after the name, a **tag** in dim text, separated from the name by ` · `:
  `this device` on this device's row (`litua · this device`), `ssh` on an SSH device's row
  (`fractal · ssh`), and nothing on a tailnet device's row. Rows carry no pin button: pinning is
  in the details (see Pinning).
- An SSH device's row is otherwise a watchable device's row (MON, Menu), with these differences:
  - its dot is green after a successful sample, and grey before its first sample ends and while
    its last sample failed: there is no `Online` to read;
  - it is never `off` and never shows `last seen`.
- An SSH device's chip (MON, Top bar) follows MON's rules for a watchable device: `…` while its
  first sample runs, `—` after a failed one. It is never `off`.

## Action line

- Under the expanded details of a watchable device, in place of MON2's **Open htop** item, one
  **action line** holds the device's actions side by side, indented like the details:
  **Open htop**, then, on any device but this one, the pin action, **Pin to top bar** or **Unpin
  from top bar**, with the `view-pin-symbolic` icon before its text.
- It shows exactly when MON2's **Open htop** item did: in every state of a watchable device's
  details, right below them, and it moves, hides, and goes with them.
- **Open htop** keeps every MON2 rule: activating it closes the menu, then opens the terminal;
  with no terminal it is insensitive and reads `Open htop: no terminal found`.
- Activating the pin action pins or unpins the device (see Pinning), leaves the menu open and
  the device expanded, and its text switches at once.
- Each action is focusable: the keyboard reaches the action line from the details with
  <kbd>Down</kbd>, moves between its actions with <kbd>Left</kbd> and <kbd>Right</kbd>, and
  activates one with <kbd>Enter</kbd> or <kbd>Space</kbd>. Each action's accessible name is its
  text.

## Pinning

- MON's pin storage holds: pins are `(ID, name)` pairs in `pinned-devices`, at most 5, in pin
  order, each stored name refreshed when the list shows a new name for the ID. Pinning adds the
  device at the end; unpinning removes it. The top bar updates at once, and unpinned devices are
  no longer sampled once the menu closes.
- A device is pinned and unpinned from its action line, or with <kbd>P</kbd> on its focused row,
  for any device but this one. <kbd>P</kbd> works on every row, so a device that is not watchable,
  and has no details (an offline device), can still be pinned or unpinned from the keyboard; the
  **Pinned devices** preferences group unpins any pin too.
- With 5 devices pinned, an unpinned device's pin action is insensitive and reads `Top bar full
  (5 pinned)`, and <kbd>P</kbd> does nothing on its row.
- An SSH device is pinned as any device, under its ID `ssh:<SSH name>` and its SSH name.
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

### SSH-P1: row tags, action line, pinning from the details

**Scope**: Menu (the tag after a row's name, for this device; no pin button on rows), Action
line, and Pinning, but for the SSH device rules.

**Temporary restrictions**
- No SSH device, no `ssh` tag, no `ssh-devices` key, no **SSH devices** group, and the status
  line as in MON: SSH-P2.

**Acceptance**
- Headless GNOME Shell 49 and 51 with the fakes: no row has a pin button; this device's row
  reads `<name> · this device` with the tag dim; a tailnet device's expanded details end with an
  action line holding **Open htop** and **Pin to top bar**, and this device's holds **Open htop**
  only; activating the pin action by pointer and by keyboard (<kbd>Down</kbd> to the line,
  <kbd>Right</kbd>, <kbd>Enter</kbd>) pins the device, keeps the menu open and the row expanded,
  switches the text to **Unpin from top bar**, and adds the chip; activating it again unpins;
  with 5 pinned, a sixth device's action reads `Top bar full (5 pinned)` and is insensitive;
  <kbd>P</kbd> on a focused offline row pins it; **Open htop** by pointer and by keyboard still
  closes the menu and runs the fake terminal (MON2's scenarios pass unchanged but for the item
  becoming a button). Screenshots of rows with tags and of the action line, unpinned, pinned,
  and full; no `JS ERROR` or `JS WARNING`.
- `make check` and `npm run lint` pass; CI is green.
- README and `scripts/screenshots.sh` images updated where the menu changed.

**Technical notes**
- The rows' pin button (`_renderPinButton`, `hostswatch-pin-button` in `src/extension.js` and
  the stylesheets) goes; `_togglePin` stays, called by the action and by <kbd>P</kbd>.
- The Shell's menu focus moves from item to item and never into one (the reason MON used
  <kbd>P</kbd>). The action line is one non-activatable item (`{activate: false, hover: false,
  can_focus: false}`) holding two `St.Button`s with `can_focus: true`: check first, in the
  headless shell, that <kbd>Down</kbd> from the last details item reaches the first button and
  that <kbd>Left</kbd>/<kbd>Right</kbd> move between them (`St.Widget.navigate_focus`). If the
  menu's key handling swallows them, handle <kbd>Left</kbd>/<kbd>Right</kbd> on the buttons
  themselves.
- Pressing a button must not reach the item or the device row: the pin action must not collapse
  the row, and **Open htop** keeps MON2's close-then-spawn order.

### SSH-P2: SSH devices

**Scope**: SSH devices, The device list, Menu (status line, the `ssh` tag, an SSH device's row
and chip), Pinning (the SSH device rules), Preferences, Security and privacy.

**Acceptance**
- `node --test`: SSH name checks (valid, uppercase lowercased, leading `-` or `.`, `user@host`,
  `host:22`, spaces, 253 characters and 254), stored-value normalization (duplicates, invalid
  entries, more than 10), the list with SSH devices (sorting, a tailnet device hidden by an SSH
  device of the same name, a name equal to this device's, `tailscale` failing), the status line
  rule, and the removal of a pin with its device.
- Headless GNOME Shell 49 and 51 with the fakes: with `tailscale` absent from `PATH` and two SSH
  devices declared, no status line, both rows read `<name> · ssh` with values from
  `scripts/fake-collect`; a tailnet device and an SSH device with the same name show one row;
  adding a name from the preferences, through the entry, shows its row in the menu at once, and
  an invalid name and a duplicate show their error; pinning an SSH device from its action line
  adds its chip, and removing it in the preferences removes the chip; a failing SSH device's row
  shows a grey dot and its error. Screenshots of the menu with SSH devices, a pinned SSH
  device's chip, and the **SSH devices** group with an error; no `JS ERROR` or `JS WARNING`.
- `make check` and `npm run lint` pass; CI is green.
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
