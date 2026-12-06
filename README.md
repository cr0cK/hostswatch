# Hostswatch

A GNOME Shell extension that keeps the memory of your machines in sight from the top bar. It
reads CPU, memory, disk, and network from `/proc` on this device, and turns a device's chip amber,
then red, before memory pressure takes it down.

![The top bar chip at a normal, warning, and critical level](docs/screenshots/top-bar.png)

Requires GNOME Shell 49, 50, or 51 on Linux.

## What it shows

- **Top bar**: a chip per device: a vertical memory gauge, the device name, and the memory used
  percent. It turns amber at the memory warning threshold (80 % by default) or when memory
  pressure reaches 10 %, and becomes a red pill at the critical threshold (90 %) or 40 % pressure.
- **Menu**: click the chip to see the device's details.

| Line | Value |
|---|---|
| Memory | used of total, with a gauge |
| Swap | used of total |
| Pressure | memory pressure (`/proc/pressure/memory`, `some` and `full`, last 10 s), the signal that comes before an out-of-memory kill |
| CPU | usage, load average, CPU count |
| Disk | used of total per filesystem, read and write rates |
| Network | receive and transmit rates |

![The menu with this device's details](docs/screenshots/menu.png)

When a sample fails, the chip keeps its last values, dimmed, and the menu says why and when they
were last updated.

## Preferences

Show this device in the top bar, the refresh interval (5 s by default), and the four thresholds.

![The preferences window](docs/screenshots/preferences.png)

## Install from source

~~~sh
git clone https://github.com/cr0cK/hostswatch.git
cd hostswatch
make install
~~~

Then log out and back in (Wayland), and enable it with `gnome-extensions enable
hostswatch@cr0ck.github.io`.

## Privacy

Hostswatch only reads: it runs `sh -c` with a fixed script that reads `/proc` and runs `df`, and
stores nothing but its preferences.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The product contract is in [docs/specs/](docs/specs/).

## License

MIT
