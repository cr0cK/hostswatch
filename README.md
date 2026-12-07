# Hostswatch

A GNOME Shell extension that keeps the memory of your machines in sight from the top bar. It
reads CPU, memory, disk, and network from `/proc` on this device and, over SSH, on the Linux
devices of your [Tailscale](https://tailscale.com) network, with nothing to install on them. A
device's chip turns amber, then red, before memory pressure takes it down.

![The top bar chip at a normal, warning, and critical level](docs/screenshots/top-bar.png)

Requires GNOME Shell 49, 50, or 51 on Linux. For other devices: the `tailscale` CLI, and an SSH
login by key to each device, by its short name (MagicDNS on, so `ssh nas` works).

## What it shows

- **Top bar**: a chip per device: a vertical memory gauge, the device name, and the memory used
  percent. It turns amber at the memory warning threshold (80 % by default) or when memory
  pressure reaches 10 %, and becomes a red pill at the critical threshold (90 %) or 40 % pressure.
  Pin up to five devices with the pin that shows when you hover a row in the menu; the chips
  that do not fit the top bar fold into a `+N` chip, which turns red when one of them is
  critical.
- **Menu**: every device of the tailnet, this device first, then the pinned ones. Click a chip to
  open the menu on its device; click a row to see its details.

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

## Preferences

Show this device in the top bar, the refresh interval (5 s by default), the four thresholds, and
the pinned devices.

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

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The product contract is in [docs/specs/](docs/specs/).

## License

MIT
