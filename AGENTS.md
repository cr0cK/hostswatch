# AGENTS.md

Guidance for AI agents working on Hostswatch, a GNOME Shell 49 to 51 extension that shows the
memory, CPU, disk, and network of this device and of the Linux devices of a Tailscale network.
Read CONTRIBUTING.md for the human workflow and `docs/specs/MON.md` for the product contract; this
file holds what the code does not tell you.

## Layout

Everything that ships lives in `src/`; `make check` packs it into the extension zip and picks up
new `src/*.js` and `src/*.svg` files on its own.

| Path | Role |
|---|---|
| `src/extension.js` | Panel button, chips, menu, details; renders the sampler's state |
| `src/prefs.js` | Adwaita preferences window; every change applies at once |
| `src/sampler.js` | When each device is sampled, its last values and rates (pure; command, timers, clock injected) |
| `src/runner.js` | `Gio.Subprocess` runner: argument arrays, a time limit that settles at once, kill on destroy; `stream()` for the long-lived SSH streams |
| `src/stream.js` | The other devices' streams: `STREAM_SCRIPT` in a loop over one SSH process, split into `@@end` blocks (pure) |
| `src/local.js` | This device's sample read inside the Shell, from `/proc` and asynchronous `statfs`, with no process |
| `src/inflight.js` | Calls that can block for good, kept to one at a time per key (pure) |
| `src/parse.js` | The collection script and the parser of its output (pure) |
| `src/metrics.js` | Memory and swap used, rates between two samples (pure) |
| `src/levels.js` | The memory level from memory used and pressure (pure) |
| `src/format.js` | Sizes, rates, percents, relative times (pure) |
| `src/errors.js` | The error text table (pure) |
| `src/views.js` | A chip's view as plain values, so a render touches an actor only when it changed (pure) |
| `src/terminal.js` | Open htop: the fixed `HOLD_SCRIPT` and `HTOP_SCRIPT`, the terminal choice, the program's argument array (pure; search path, executable test, and shell-line parser injected) |
| `src/terminal-env.js` | The host side of that choice (`HOSTSWATCH_TERMINAL_PATH`, `GLib.shell_parse_argv`), shared by the extension and its preferences |
| `src/devices.js` | The device list from `tailscale status --json` and the declared SSH devices, names, SSH targets and SSH names, menu order, pins, the status line rule (pure) |
| `src/ssh.js` | The `ssh` options of every sample, shared with `scripts/ssh-check.js` (pure) |
| `src/stylesheet-dark.css`, `src/stylesheet-light.css` | Chip and menu colours; the Shell loads the one for its style, so each is complete |
| `src/schemas/` | GSettings schema; settings live under `org.gnome.shell.extensions.hostswatch` |
| `tests/` | `node --test` suites for the pure modules; `tests/fixtures/` holds fictional `/proc` output |
| `docs/specs/` | Product contracts and their delivery process; `docs/specs/README.md` holds the project settings |
| `scripts/fake-collect` | Stand-in for `sh` and `ssh`, answering synthetic samples per target (see its header) |
| `scripts/fake-terminal` | Stand-in for a terminal, linked under the terminals' names in `HOSTSWATCH_TERMINAL_PATH`; records its call (see its header) |
| `scripts/fake-tailscale` | Stand-in for `tailscale status --json`, from `tests/fixtures/status.json` |
| `scripts/ssh-check.sh` | Checks one SSH device for real (`free -b` against the collection script, in one `ssh` session); `tests/ssh-check.test.js` runs it against the fake. Never run it against a machine without the owner |
| `scripts/verify.sh` | Headless GNOME Shell scenarios against the fake; prints PASS or FAIL per check |
| `scripts/screenshots.sh` | Regenerates `docs/screenshots/` from the fake |
| `scripts/sandbox.sh` | Windowed, isolated GNOME Shell running the checkout; `--fake` uses the fake |
| `scripts/lib/headless.sh` | Shared headless shell helpers (boot, Eval, pointer, screenshots, fake control) |

The pure modules import nothing from `gi://`, so `node --test` covers them. Keep new logic there
when it can live without GNOME APIs.

## Commands

```sh
npm ci && pre-commit install --install-hooks   # once
npm run lint                                   # ESLint
make check                                     # schema, parse, unit tests, zip in dist/
scripts/verify.sh 2>/dev/null                  # headless shell scenarios (about 3 minutes)
scripts/sandbox.sh --fake                      # try it in a windowed GNOME Shell
```

`npm run lint` and `make check` must pass before you declare work done, and a user-visible
change also passes `scripts/verify.sh` with its screenshots looked at, on GNOME Shell 49 and 51.

## Verify UI changes in a real GNOME Shell

Unit tests do not prove the menu works. `scripts/verify.sh` runs the extension in a headless GNOME
Shell on a private D-Bus session, with `HOSTSWATCH_LOCAL_COMMAND` pointing at
`scripts/fake-collect`, `ssh` and `tailscale` on `PATH` replaced by the fakes, and
`HOSTSWATCH_LOCAL_NAME` set to a fictional name, so nothing reads or shows a real machine, and writes screenshots to `dist/verify-shots/`. Extend it with a scenario for
every user-visible behavior you add, and look at the screenshots. The recipe, if you need your own:

- Launch `gnome-shell --headless --wayland --no-x11 --wayland-display=<short-name>
  --virtual-monitor 1280x1200` inside `dbus-run-session`, with `XDG_DATA_HOME`, `XDG_CONFIG_HOME`
  and `XDG_CACHE_HOME` pointing at a scratch directory and `GSETTINGS_BACKEND=keyfile`. Seed
  `org.gnome.shell enabled-extensions` in that keyfile, and never touch the user's dconf.
- The Wayland socket path must stay under 108 bytes, so keep the display name short and leave
  `XDG_RUNTIME_DIR` at its usual `/run/user/<uid>`.
- `org.gnome.Shell.Eval` and `org.gnome.Shell.Screenshot` need unsafe mode. Enable it with a
  throwaway helper extension in the scratch directory whose `enable()` sets
  `global.context.unsafe_mode = true`. Never ship that helper.
- Eval has `Main`, `Gio`, `GLib`, and `global`, but not `St` or `Clutter`: use `imports.gi.St`.
- Reach the extension from Eval with
  `Main.extensionManager.lookup('hostswatch@cr0ck.github.io').stateObj`.
- Environment variables the extension reads at enable (`HOSTSWATCH_TIMEOUT_SECONDS`) are set from
  Eval with `GLib.setenv`, then the extension is disabled and enabled again.
- Look for a leftover sample process among the shell's own children (`pgrep -P <shell pid>`): a
  plain `pgrep -f` also matches the checking shell and processes left by an earlier run.
- GNOME Shell caches extension modules. After editing code, restart the headless shell (the script
  packs and boots a new one each run); disabling and re-enabling keeps running the old code.
- `Clutter.get_default_backend()` is gone from Shell 51: the virtual pointer comes from
  `global.stage.context.get_backend().get_default_seat()` (`pointer_create`).
- `HOSTSWATCH_COMMAND_PATH`, read at enable, replaces `PATH` for finding `ssh` and `tailscale`:
  `headless.sh` exports it as the directory of the fakes, so the host's own `tailscale` is never
  found, and a scenario points it at a directory holding `ssh` only (`GLib.setenv`, then
  `ext_reload`) to run without Tailscale.
- `HOSTSWATCH_TERMINAL_PATH` replaces `PATH` for the automatic terminal choice, in the Shell and in
  the preferences window alike: `headless.sh` exports it before the session starts, set to a
  directory of fake terminals (`terminals_set` changes them), so no terminal of the host is seen.
- Keys come from the virtual keyboard of `key_press`; the first event of a new virtual device is
  lost, so `keyboard_create` sends one that does nothing.
- Look at the screenshots, and grep the shell log for `JS ERROR` and `JS WARNING`.

`scripts/sandbox.sh` uses the mutter devkit instead. Do not pass `--virtual-monitor` there: the
devkit shows its own monitor, and the panel would land on an invisible one.

## GJS, St, and Clutter pitfalls

- `Gio.Cancellable.connect(callback)` is `g_cancellable_connect`, not a signal connect.
- `GSettings.delay()` is permanent: the object stays in delay-apply mode after `apply()`, and
  later writes through it are never saved. Never call `delay()` on the extension's settings.
- The Shell theme has no `dim-label` class (it is GTK only). Dim text with `opacity`.
- `St.Label` ellipsizes by default, which silently disables `line_wrap`. Use `wrapLabel()`.
- A `PopupBaseMenuItem` with `reactive: false` renders as insensitive (greyed). For a static
  block, use `{activate: false, hover: false, can_focus: false}`.
- The menu closes on the `activate` signal of any item. A row that must leave it open (a device row)
  overrides `activate()` and never emits the signal.
- A subclass of a Shell item needs `GObject.registerClass`.
- A missing executable is `GLib.SpawnError.NOENT`, not a `Gio.IOErrorEnum`.
- A row's `activate()` can be called on an insensitive row (Eval does, a stray keypress could):
  keep-open rows ignore it unless `reactive`.
- Setting `St.Label.text` to `undefined` (a model without the field) makes the whole extension
  fail to load, with only a `Gjs-CRITICAL ... uncatchable exception` in the log and no `JS ERROR`:
  give every fallback model all its fields.
- Colors come from the stylesheets, not inline styles: the Shell loads the first of
  `stylesheet-<dark|light>.css` and `stylesheet.css`, so each variant is complete, and a color
  that must follow the style is a class. St has no `opacity` in CSS: dimming is the `opacity`
  property.
- The menu is built once in `_buildMenu()` from persistent items; renders update them in place
  and rebuild a part only when its content changed (the disk lines). Do not go back to
  `menu.removeAll()`: the expanded device must survive a render.
- A gauge's fill is a child of its track in a `Clutter.BinLayout`: the layout honours the
  child's `x_align` and `y_align` only when it expands on that axis, so the fill sets
  `x_expand` and `y_expand`, and its length follows the track's allocation.
- Never name a JavaScript field of an actor like a GObject property: `line.size = label` throws
  `not a subclass of GObject_Boxed`, since `size` is `Clutter.Actor:size`.
- A menu rule of the stylesheet that matches a gauge class shared with the top bar also recolours
  the chip: scope menu rules to `.hostswatch-mini-gauge` and `.hostswatch-details-gauge`.
- `global.create_app_launch_context(...).get_environment()` holds no activation token: the id of
  `get_startup_notify_id(null, [])` is the token, and a launch of an application sets it as
  `XDG_ACTIVATION_TOKEN` and `DESKTOP_STARTUP_ID` in the child, so a `Gio.SubprocessLauncher` sets
  them itself.
- `PopupMenu.open()` and `close()` take a parameters object from Shell 51 and a boolean before:
  call them without arguments.

## Sampling

- Every command is an argument array through `CommandRunner.start(argv, timeoutSeconds)` or
  `CommandRunner.stream()`. The only shell strings are the fixed `COLLECT_SCRIPT`, its loop
  `STREAM_SCRIPT`, and their SSH wrapper, whose one argument is the refresh interval.
- In steady state sampling starts no process: this device is read by `src/local.js`, and each
  other device's samples are the blocks of its stream, reopened after a failure, an interval or
  name change, and killed when the device stops being sampled.
- A sample's time limit settles its result at once and cancels its reads: a child the command
  left behind can hold the pipes open past the process's exit.
- The sampler owns scheduling: one sample per device, four in all, the next one an interval after
  the previous ended, 30 s after a failure. Every reply checks its sequence: a reply after a kill,
  a forget, or a destroy changes nothing.

## Versions, releases, and docs

- The UUID is `hostswatch@cr0ck.github.io`. Never change it casually: changing it makes users
  reinstall.
- release-please owns `CHANGELOG.md`, `package.json` `version`, and `src/metadata.json`
  `version-name`. Do not edit them by hand. `metadata.json` must not get an integer `version`:
  extensions.gnome.org sets it.
- The repository is public: never put session links, local paths, or real machine names, user
  names, addresses, or tailnet names in commits, PR texts, docs, screenshots, or test fixtures.
  Fixtures use `example.org`, `tail1234.ts.net`, `100.64.x.y`, and fictional device names.
- Commits and PR titles use Conventional Commits. PRs are squash-merged, so the PR title is the
  commit release-please reads.
- release-please runs as a GitHub App (`RELEASE_APP_CLIENT_ID` variable,
  `RELEASE_APP_PRIVATE_KEY` secret); its job is skipped until the variable is set.
- A user-visible change updates README.md in the same PR. When it changes the top bar, the menu,
  or the preferences window, run `scripts/screenshots.sh`, look at the new images, and commit
  them.
