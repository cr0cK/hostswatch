# Hostswatch

A GNOME Shell extension that keeps the memory of your machines in sight from the top bar. It
reads CPU, memory, disk, and network from `/proc` on this device and, over SSH, on the Linux
devices of your [Tailscale](https://tailscale.com) network and on any machine you reach with
`ssh`, with nothing to install on them. A device's chip turns amber, then red, before memory pressure takes it down.

![The top bar chip at a normal, warning, and critical level](docs/screenshots/top-bar.png)

Requires GNOME Shell 49, 50, or 51 on Linux. For other devices: an SSH login by key to each one,
and either the `tailscale` CLI, which lists the devices of your tailnet by their short name
(MagicDNS on, so `ssh nas` works), or the devices declared in the preferences (see
[SSH devices](#ssh-devices)). Hostswatch works without Tailscale at all.

## What it shows

- **Top bar**: a chip per device: a vertical memory gauge, the device name, and the memory used
  percent. It turns amber at the memory warning threshold (80 % by default) or when memory
  pressure reaches 10 %, and becomes a red pill at the critical threshold (90 %) or 40 % pressure.
  Pin up to five devices with **Pin to top bar**, in the action line under a device's details
  (or <kbd>P</kbd> on a focused row); the chips
  that do not fit the top bar fold into a `+N` chip, which turns red when one of them is
  critical.
- **Menu**: every device of the tailnet, this device first (tagged `this device`), then the pinned
  ones, and the [SSH devices](#ssh-devices) you declared (tagged `ssh`). Click a chip to open the menu on its device; click a row to see its details, with the
  action line under them: <kbd>Down</kbd> from the row, then <kbd>Left</kbd> and <kbd>Right</kbd>
  reach its actions from the keyboard. When <kbd>Up</kbd> or <kbd>Down</kbd> moves the focus to
  another row, the list scrolls as needed to bring it into view.

| Line | Value |
|---|---|
| Memory | used of total, with a gauge |
| Swap | used of total |
| Pressure | memory pressure (`/proc/pressure/memory`, `some` and `full`, last 10 s), the signal that comes before an out-of-memory kill |
| Processes | the three processes that hold the most memory: name, PID, resident size, and its percent of the device's memory |
| CPU | usage, load average, CPU count |
| Disk | used of total per filesystem, read and write rates |
| Network | receive and transmit rates |

![The menu with this device's details](docs/screenshots/menu.png)

A process is a line of its own, as `htop` lists it: a browser's processes are not summed, and
the percents can add up to more than the memory used, since processes share pages. Other
devices answer through `ps`; this device reads `/proc` only while the menu is open, so its
Processes line reads `…` until a sample that started with the menu open has ended. Names are
shown as plain text and kept in memory only.

When a sample fails, the chip keeps its last values, dimmed, and the menu says why and when they
were last updated.

## Opening htop

**Open htop**, in the action line under a device's details, closes the menu and opens `htop` on that device in a
terminal, sorted by memory: when a chip turns red, the culprit is one click away. For another
device it runs `ssh -t <name>` and asks for what the login needs (a new host key, a password); an
`ssh` that fails keeps the window open on its error until you press Enter. Without `htop` on the
device, it runs `top` sorted by memory. Hostswatch itself never sends a signal.

To kill a process in `htop`: select it, press <kbd>F9</kbd> or <kbd>k</kbd>, check the signal
(`15 SIGTERM`) and that no other process is tagged, then press <kbd>Enter</kbd>.

The terminal is the first of `xdg-terminal-exec`, `ptyxis`, `gnome-terminal`, and `kgx` found on
`PATH`, or the **Terminal command** of the preferences, such as `kitty --`, `alacritty -e`, or
`wezterm start --`: the program to run is appended to it. The command is split like a shell
command line, so quotes work. With no terminal, the button reads `Open htop: no terminal found`;
a terminal that cannot start, or exits with an error within 5 seconds, shows a notification.
Only `ptyxis` has been tried with the real program; the other terminals follow the same
convention, and `htop` is the program you opened: it may save its own settings on the device.

## Preferences

Show this device in the top bar, the refresh interval (5 s by default), the four thresholds, the
terminal that Open htop runs in, the SSH devices, and the pinned devices.

![The preferences window](docs/screenshots/preferences.png)

## Install

Download the zip of the [latest release](https://github.com/cr0cK/hostswatch/releases/latest)
and install it:

~~~sh
curl -fsSLo /tmp/hostswatch.zip https://github.com/cr0cK/hostswatch/releases/latest/download/hostswatch@cr0ck.github.io.shell-extension.zip
gnome-extensions install --force /tmp/hostswatch.zip
~~~

The same commands update an existing install. For a specific version, replace `latest/download`
with `download/vX.Y.Z`. To install from a checkout instead, run `make install` from the
repository root.

Then log out and back in (Wayland), and enable it with `gnome-extensions enable
hostswatch@cr0ck.github.io`.

## SSH devices

A machine that Tailscale does not list, or that the tailnet cannot reach at the moment but your
own SSH setup can (over the local network, through a jump host), is declared in the preferences,
in **SSH devices**, by the name you give `ssh`: an alias of your `~/.ssh/config` or a host name,
such as `forge` or `nas.home.example.org`. Letters, digits, `-`, and `.` only; the case is kept,
and at most 10 devices. A user, a port, a key, or a jump host goes in a `~/.ssh/config` entry,
whose `Host` is then the name: Hostswatch stores only the names you typed.

![The SSH devices group of the preferences, with a name it did not accept](docs/screenshots/preferences-ssh.png)

An SSH device is sampled, pinned, and shown like a tailnet device, and its row is tagged `ssh`
(`forge · ssh`). Its dot is green after a successful sample, and grey before its first one and
while the last one failed: Hostswatch has no other source for whether it is up. A device that is
in the tailnet and also declared shows two rows. Adding a device does not test it: its first
sample shows any error in the menu, and `host key` says to connect once with `ssh <name>` in a
terminal. Without the `tailscale` CLI, the menu shows no Tailscale status line as long as an SSH
device is declared.

![The menu with SSH devices](docs/screenshots/menu-ssh.png)

To check a device for real before you rely on it, run `scripts/ssh-check.sh <name>` from a
checkout: in one `ssh` session, with the options of a sample and no shared connection, it reads
the memory used from `free -b` and from the collection script, and fails when they differ by more
than one percentage point or `ssh` fails. It prints nothing of what `ssh` resolves the name to.

## SSH

Hostswatch logs in with `ssh <name>` in batch mode, so your `~/.ssh/config` applies; it never
answers a prompt, never accepts a new host key, and never forwards your agent. A device whose host
key is unknown shows `host key`: connect once with `ssh <name>` in a terminal. One connection per
device is shared between samples, and closes 2 minutes after the last one. Devices shared in from
another tailnet and VPN relays are never logged into.

## Privacy

Hostswatch only reads: it runs `sh -c` with a fixed script that reads `/proc` and runs `df` and
`ps`, over SSH, reads this device's `/proc` itself, calls `tailscale status`, and stores nothing
but its preferences. The process names it reads stay in memory: they are never written or logged.
Its one action is opening a terminal when you activate **Open htop**; what you do there is yours.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The product contract is in [docs/specs/](docs/specs/).

## License

MIT
