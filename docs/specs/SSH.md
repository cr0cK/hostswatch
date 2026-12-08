---
code: SSH
status: done
version: v0.2
created: 2026-12-07
builds-on: MON
tracking: "#31"
amended: [v0.2]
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
  `ssh`, such as `forge`, `forge-remote`, `nas.home.example.org`, or `100.64.0.20`. It is
  stored in the `ssh-devices` key (see Preferences), in the order the user added them.
- An SSH name matches `^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$`: letters, digits, `-`, and `.`, never
  starting with `-` or `.`, so it can never be read as an option. Its case is kept: `ssh` matches
  a `~/.ssh/config` `Host` pattern case-sensitively, so `Lab` and `lab` can select different
  entries. A user, a port, or an IPv6 address (a `:`) is not an SSH name: it goes in a
  `~/.ssh/config` entry, whose `Host` is then the SSH name. What the user types is trimmed before
  it is checked.
- Two SSH names are the same device when they are equal, case included. At most 10 SSH devices.
  A stored value edited elsewhere is read with each valid name once, the first 10 only; an
  invalid one is ignored.
- An SSH device's ID is `ssh:<SSH name>`, and its name is its SSH name. It is always watchable:
  Hostswatch has no other source for whether it is up than its own samples. A sample of it fails
  as any remote sample does (MON, Sampling and Errors); a machine whose `sh` runs the script but
  that has no Linux `/proc` prints no `meminfo`, which reads `bad output`.
- An SSH device is sampled exactly like a tailnet device (MON, Sampling): the same stream, the
  same options, with its SSH name as the destination, so `ssh` applies the user's
  `~/.ssh/config` for that name, `Match` rules and `ProxyJump` included.
- MON's shared connection (`ControlPath=<runtime>/hostswatch/%C`) applies: `%C` hashes the local
  host, the destination host name, port, and user, and the jump host, so two SSH names that
  `~/.ssh/config` resolves to the same machine, user, port, and route share one connection, as
  two names of one machine would. Closing it after a failure (MON, Sampling) also ends the other
  name's stream, which then fails and is reopened as MON's Sampling says. `%C` does not hash a
  `ProxyCommand`: two names whose `~/.ssh/config` entries differ only by their `ProxyCommand` share
  one connection, so they reach the same machine. That limit is the user's to avoid, with a
  `ProxyJump` or a distinct `HostName`, and is listed in Out of scope.
- The SSH name is also the destination of **Open htop** (MON2, Opening htop). Each source keeps
  its own check: a tailnet device's name must be a valid SSH target (MON, Device names), an SSH
  device's must be a valid SSH name (above), before either is passed to `ssh`.
- The top bar ellipsizes an SSH name past 12 characters (MON, Device names). The menu row shows
  it in full when it fits and ellipsizes its end when it does not: the name alone shrinks, and the
  tag, the error text, and the values keep their natural width, so ` · ssh` stays visible after the
  ellipsis. A long name never makes the menu wider than 480 px: past that width, it ellipsizes. The
  preferences show it in full, wrapped. While an SSH device is declared, the 480 px cap holds for
  every row: the name of this device or of a tailnet device that does not fit ellipsizes its end
  the same way.

## The device list

- The menu's list is this device, the tailnet devices read from `tailscale` (MON, Devices), and
  the SSH devices. The SSH devices are read from the settings, at enable and on each change of
  `ssh-devices`: adding or removing one changes the list at the next render, which follows at
  once, without waiting for a `tailscale` read.
- A tailnet device and an SSH device are always listed apart, even when their names are the
  same: Hostswatch never merges them. Each has its own ID, row, values, stream, and pin, so a
  machine that is in the tailnet and also declared shows two rows, the SSH one tagged `ssh`.
  Declaring a name moves no pin, and removing it gives none back. Both can be pinned: their chips,
  and their rows in **Pinned devices**, then read the same name, in pin order.
- An SSH device whose SSH name equals this device's name is listed like any other: it is the
  user's declaration, and its samples go through `ssh`.
- Sorting (MON, Menu) is unchanged, an SSH device being watchable: this device, the pinned
  devices in pin order, then the other watchable devices, SSH devices among them, by name, then
  the other online devices, then the offline ones. Where two devices of the same group are
  sorted by name and their names are the same, the tailnet device comes first.
- When `tailscale` fails, the tailnet devices are forgotten as MON says, and the SSH devices stay
  listed and sampled.
- An SSH device that is removed, or that a change of `ssh-devices` drops, forgets its values,
  its error, and its rate baselines, and a sample of it still running is killed and its reply
  ignored, as for a device that leaves the list (MON, Sampling). Declared again, it starts with
  no values, and its first sample is due at once.

## Menu

- The **status line** (MON, Menu) shows when `tailscale` fails, except when `tailscale` is not
  found and at least one SSH device is declared: a user who watches only SSH devices may not use
  Tailscale at all. Not found means that `tailscale` was not on `PATH` when the extension was
  enabled, or that starting it failed because the executable no longer exists; it is never read
  from the text of an error. Every other failure still shows the status line.
- A device row shows, after the name, a **tag** in dim text, separated from the name by ` · `:
  `this device` on this device's row (`atlas · this device`), `ssh` on an SSH device's row
  (`forge · ssh`), and nothing on a tailnet device's row. Rows carry no pin button and no pin
  marker: pinning is in the details (see Pinning), the pinned devices come first in pin order,
  and their chips show in the top bar.
- An SSH device's row is otherwise a watchable device's row (MON, Menu), with these differences:
  - its dot is green after a successful sample, and grey before its first sample ends and while
    its last sample failed: there is no `Online` to read;
  - it is never `off` and never shows `last seen`.
- An SSH device's chip (MON, Top bar) follows MON's rules for a watchable device: its values,
  stale at 60 % opacity after a failure; with no values, `…` while its first sample runs and `—`
  after a failed one. It is never `off`.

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
  the device expanded, and its text switches at once. The keyboard focus stays on the pin action,
  even when pinning moves the device to another place in the list, and the list scrolls so that
  the focused action is visible.
- From the focused row of the expanded device, <kbd>Down</kbd> moves the focus to the first
  sensitive action of its line; <kbd>Left</kbd> and <kbd>Right</kbd> move between the sensitive
  actions, and do nothing on the first and on the last one: the key is not passed on, so the menu
  stays open and no other top bar menu opens; <kbd>Enter</kbd> or <kbd>Space</kbd> activates the
  focused one; <kbd>Up</kbd> goes back
  to the row, and <kbd>Down</kbd> from an action goes to the next row. An insensitive action
  never takes the focus: its text says why (`Open htop: no terminal found`, `Top bar full (5
  pinned)`), and a line with no sensitive action is skipped. Each action's accessible name is its
  text.

## Pinning

- MON's pin storage holds: pins are `(ID, name)` pairs in `pinned-devices`, at most 5, in pin
  order, each stored name refreshed when the list shows a new name for the ID. Pinning adds the
  device at the end; unpinning removes it. The top bar updates at once, and unpinned devices are
  no longer sampled once the menu closes.
- A device is pinned and unpinned from its action line, or with <kbd>P</kbd> on its focused row,
  for any device but this one. A device that is not watchable has no details, so no action line:
  the pointer and touch can no longer pin it (MON gave every row a pin button); <kbd>P</kbd> still
  pins or unpins it, and the **Pinned devices** preferences group unpins any pin.
- With 5 devices pinned, an unpinned device's pin action is insensitive and reads `Top bar full
  (5 pinned)`, and <kbd>P</kbd> does nothing on its row.
- An SSH device is pinned as any device, under its ID `ssh:<SSH name>` and its SSH name.
- A pin whose ID is `ssh:<name>` while no declared SSH device has that name is removed by the
  extension when it reads `ssh-devices` (at enable and on each change), whoever changed the key:
  no chip is left with `—` for a device the user removed. The preferences window only writes
  `ssh-devices`.

## Preferences

- A new group, **SSH devices**, before **Pinned devices**, with the description `Devices reached
  with ssh <name>, outside Tailscale. The path to each one comes from your ~/.ssh/config.`
- One row per SSH device, in the stored order, with its SSH name and a **Remove** button.
  **Remove** writes the list as it is read (valid names, each once, the first 10) without that
  name, so a stored name past the tenth never comes into view.
- Then an entry row, **Add a device**. <kbd>Enter</kbd> in it, or its apply button, submits the
  text, whether or not it changed since the last submission. Empty text (after trimming) is
  ignored. A valid name not already declared is added at the end, and the entry is cleared.
  Otherwise nothing is added, the entry keeps the text, and a line under it in the group says
  why: `Letters, digits, - and . only. Put a user or a port in ~/.ssh/config.` for an invalid
  name, `Already in the list.` for a duplicate. That line clears on the next edit of the text.
- Whenever 10 SSH devices are declared, when the window opens or after the tenth is added, the
  entry is insensitive and the line reads `At most 10 devices.`; removing one makes the entry
  sensitive again and clears the line.
- Adding a device does not test it: its first sample, as soon as the menu opens or the device is
  pinned, shows any error with MON's Errors table, whose texts already name the fix (`Unknown host
  key: connect once with ssh <name> in a terminal.`).
- GSettings key: `ssh-devices` (as), empty by default.

## Security and privacy

- An SSH name is passed to `ssh` only when it matches the pattern above: it cannot start with
  `-`, so it is never read as an option, and it holds no space, quote, or shell character. It is
  never placed in a shell string: it is an element of `ssh`'s argument array, as MON's Security
  and privacy requires.
- Hostswatch stores only the SSH names as the user typed them, an IPv4 address included when
  that is what they typed, never what `ssh` resolves them to: no user, key, port, or jump host.
- Hostswatch's own options still forbid forwarding and local commands on its sessions (MON,
  Sampling). What the user's `~/.ssh/config` sets for a name, such as a `ProxyJump`, a
  `ProxyCommand`, or a `Match exec`, runs as the user configured it: declaring the name is
  choosing it. MON's rule that the SSH destination and any proxy are the user's own
  `~/.ssh/config` covers it.

## Out of scope

Testing an SSH device when it is added, a user or port in the SSH name, IPv6 addresses written
in the SSH name (use a `~/.ssh/config` entry), reordering SSH devices (remove and add again),
renaming one, importing the `Host` entries of `~/.ssh/config`, SSH devices that run anything but
Linux, pinning a device that is not watchable with the pointer, and telling apart two SSH names
whose `~/.ssh/config` entries differ only by a `ProxyCommand` (they share one connection).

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
  only; activating the pin action by pointer, and by keyboard from the focused expanded row
  (<kbd>Down</kbd>, <kbd>Right</kbd>, <kbd>Enter</kbd>, with the focus asserted after each key,
  never set by `grab_key_focus()`), pins the device, keeps the menu open and the row expanded,
  switches the text to **Unpin from top bar**, and adds the chip, with the focus still on the
  action; pinning a device that the pin moves up the list keeps the focus on its pin action,
  scrolled into view; <kbd>Enter</kbd> again unpins; <kbd>Left</kbd> on **Open htop** and <kbd>Right</kbd> on
  the pin action leave the focus in place and the menu open;
  with 5 pinned, a sixth device's action reads `Top bar full (5 pinned)`, is insensitive, and
  <kbd>Down</kbd> from its row lands on **Open htop**; with no terminal and 5 pinned, <kbd>Down</kbd>
  skips the line;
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
  headless shell, that <kbd>Down</kbd> from the focused expanded row, past the details, which are
  one non-focusable item, reaches the first button and
  that <kbd>Left</kbd>/<kbd>Right</kbd> move between them (`St.Widget.navigate_focus`). It passes
  when `global.stage.get_key_focus()` is the expected button after each key. If the menu's key
  handling swallows <kbd>Left</kbd>/<kbd>Right</kbd>, or passes them to the panel at the ends of
  the line, handle them on the buttons themselves and stop the event; if <kbd>Down</kbd> from the
  row does not reach the first button, the expanded row handles <kbd>Down</kbd> and focuses its
  first sensitive action.
- Pinning reorders the list with `moveMenuItem()`: check that the focused pin button keeps the key
  focus through it, and give it back the focus after the render when it does not. `St.ScrollView`
  does not scroll to a focused child by itself: scroll the list to the focused action, as the
  Shell's `ensureActorVisibleInScrollView()` does.
- Pressing a button must not reach the item or the device row: the pin action must not collapse
  the row, and **Open htop** keeps MON2's close-then-spawn order.
- The details are one non-focusable item: <kbd>Down</kbd> from the row goes past them only if
  the action line's buttons are the next focusable actors; an insensitive button sets
  `can_focus: false` as well as `reactive: false`.

### SSH-P2: SSH devices

**Scope**: SSH devices, The device list, Menu (status line, the `ssh` tag, an SSH device's row
and chip), Pinning (the SSH device rules), Preferences, Security and privacy.

**Acceptance**
- `node --test`: SSH name checks (valid, uppercase kept, `Lab` and `lab` two devices, leading `-` or `.`, `user@host`,
  `host:22`, spaces, 253 characters and 254), stored-value normalization (duplicates, invalid
  entries, more than 10), the list with SSH devices (sorting, a tailnet device and an SSH device
  of the same name both listed, the tailnet one first, a name equal to this device's, `tailscale` failing), the status line
  rule, and the removal of a pin with its device.
- `node --test` also covers the removal of a `ssh:` pin whose name is no longer declared, and a
  pin of a tailnet device left as it is when an SSH device of the same name is declared.
- Headless GNOME Shell 49 and 51 with the fakes:
  - with `HOSTSWATCH_COMMAND_PATH` holding the fake `ssh` only, so `tailscale` is not found, and
    two SSH devices declared: no status line, both rows read `<name> · ssh` with values from
    `scripts/fake-collect`; with no SSH device declared, the status line shows;
  - a tailnet device and an SSH device with the same name show two rows, the second tagged `ssh`,
    and pinning one leaves the other unpinned;
  - adding a name from the preferences, by <kbd>Enter</kbd> and by the apply button, shows its
    row in the menu at once; an invalid name and a duplicate show their error; with a duplicate
    shown, removing that name by writing `ssh-devices` from Eval, then <kbd>Enter</kbd> again on
    the unchanged text, adds it (the `entry-activated` path); with 10 declared, the entry is
    insensitive;
  - pinning an SSH device from its action line adds its chip; removing it in the preferences, and
    removing it by writing `ssh-devices` from Eval, removes the chip; removing it while its sample
    runs leaves no child process, and declaring it again shows `…`, then fresh values, with no
    rate before its second sample;
  - a failing SSH device's row shows a grey dot and its error; **Open htop** on an SSH device whose
    name holds a dot passes that name to the fake terminal's `ssh` argument;
  - a 253-character SSH name ellipsizes in the menu row, the menu is at most 480 px wide, and the
    row's ` · ssh` tag and values are visible inside it.
  Screenshots of the menu with SSH devices, a pinned SSH device's chip, and the **SSH devices**
  group with an error; no `JS ERROR` or `JS WARNING`.
- `make check` and `npm run lint` pass; CI is green.
- The PR adds `scripts/ssh-check.sh <SSH name>`, for a real run the agent cannot set up: it
  validates the name as the extension does, and in one `ssh` session with the stream's own `ssh`
  options (imported from the pure module that holds them, never copied) and no connection
  sharing (`-o ControlMaster=no -o ControlPath=none`), reads `free -b` on the device, then runs
  `COLLECT_SCRIPT` once. It prints the memory used from `src/parse.js` and `src/metrics.js`
  beside `MemTotal − MemAvailable` from `free -b`, and exits non-zero when `ssh` fails, when
  either reading is missing or does not parse, or when the two differ by more than 1 percentage
  point. It prints nothing of what `ssh` resolves the name to. With the fakes, a check covers its
  three outcomes: a pass, a gap beyond 1 point, and a failing `ssh`; `scripts/fake-collect`
  answers `free -b` from the same fixture as its sample. SSH-P2 gets a `hold` on #31 when it is
  approved; the owner runs the script on a machine outside the device's tailnet, then posts
  `release`.
- README: SSH devices are described, and `scripts/screenshots.sh` regenerates the images that
  change.

**Technical notes**
- `src/devices.js` gains the SSH name check, the normalization of `ssh-devices`, and the merge
  into `deviceList()`; keep it pure. `isSshTarget()` stays as it is for tailnet names.
- `SSH_OPTIONS` moves from `src/extension.js` to a pure module, so `scripts/ssh-check.sh` runs
  it with `node` beside `COLLECT_SCRIPT` from `src/parse.js`; the script runs `COLLECT_SCRIPT`
  once, not `STREAM_SCRIPT`'s loop.
- `scripts/fake-collect` already answers per SSH target: give it fictional SSH names
  (`example.org` host names, no real machine).
- `HOSTSWATCH_COMMAND_PATH`, read at enable, replaces `PATH` for finding `ssh` and `tailscale`,
  as `HOSTSWATCH_TERMINAL_PATH` does for terminals (MON2): the headless scripts point it at a
  directory of fakes, so the host's own `tailscale` is never found. Removing the fake
  `tailscale` from the inherited `PATH` would expose the host's.
- "Not found" for the status line is `CommandRunner.find('tailscale')` returning nothing at
  enable, or a start that fails with `GLib.SpawnError.NOENT` (AGENTS.md); compare that, never the
  reason's text.
- The **Add a device** entry is an `Adw.EntryRow` with `show-apply-button`. It emits `apply` on
  <kbd>Enter</kbd> only while its apply button shows, which it hides once applied, and
  `entry-activated` otherwise: submit on both signals, so <kbd>Enter</kbd> always submits. The
  error is a label under it in the group, as the Terminal group shows its reason.
- The sampler forgets a device only on the list's forget path (`src/extension.js`, after a
  device list): an SSH device's removal must take that path, not only `setTargets()`, or a quick
  re-add reuses its old values and baselines.
