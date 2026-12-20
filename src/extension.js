import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {
    deviceList, hasSshDestination, isSshTarget, MAX_PINS, normalizePins, normalizeSshDevices, pinDevice,
    pruneSshPins, readStatus, renamePins, statusLine, unpinDevice,
} from './devices.js';
import {sampleError} from './errors.js';
import {
    boldNumbers, formatPercent, formatPressure, formatRate, formatUsedOf, formatUsedSlash, relativeTime,
} from './format.js';
import {memoryLevel} from './levels.js';
import {LocalReader} from './local.js';
import {memoryUsed, swapUsed} from './metrics.js';
import {COLLECT_SCRIPT, parseSample, STREAM_SCRIPT} from './parse.js';
import {CommandRunner} from './runner.js';
import {Sampler} from './sampler.js';
import {SSH_OPTIONS} from './ssh.js';
import {Streams} from './stream.js';
import {chooseTerminal, failedToOpen, openItemView, programArgv} from './terminal.js';
import {terminalEnvironment} from './terminal-env.js';
import {
    chipView, pinActionView, processRows, rowOnline, rowTag, sameView, scrollDelta, STALE_OPACITY,
} from './views.js';

// Pixels kept free between the chips and the clock, and between two chips.
const CHIP_MARGIN = 12;
const CHIP_SPACING = 6;
const SAMPLE_TIMEOUT_SECONDS = 10;
const STATUS_TIMEOUT_SECONDS = 10;
const STATUS_INTERVAL_SECONDS = 30;
const LIST_HEIGHT = 480;
const DIM_OPACITY = 170;
const LEVEL_CLASSES = ['normal', 'warning', 'critical'].map(level => `hostswatch-level-${level}`);

/**
 * A sample from the script's output, or the error of output that is not one. `skipped` marks a
 * sample of this device that read no process, since the menu was closed when it started.
 */
function toSample(text, name, remote, skipped = false) {
    const sample = parseSample(text);
    if (sample && skipped)
        sample.processesSkipped = true;
    return sample ? {sample} : {error: sampleError({exitCode: 0}, name, remote)};
}

/** A label that wraps instead of ellipsizing, which would silently disable `line_wrap`. */
function wrapLabel(text, params = {}) {
    const label = new St.Label({text, x_expand: true, ...params});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    return label;
}

// The setters below leave an actor alone when it already shows the value: a render that
// changes nothing then costs no relayout and no restyle.

function setBoldNumbers(label, text) {
    if (label.text === text)
        return;
    label.text = text; // notifies the accessible name, which set_markup() alone does not
    label.clutter_text.set_markup(boldNumbers(text));
}

/** Adds or removes a style class, only when the actor does not have it as asked already. */
function setStyleClass(actor, name, on) {
    if (actor.has_style_class_name(name) === on)
        return;
    if (on)
        actor.add_style_class_name(name);
    else
        actor.remove_style_class_name(name);
}

function setLevelClass(actor, level) {
    for (const name of LEVEL_CLASSES)
        setStyleClass(actor, name, name === `hostswatch-level-${level}`);
}

/**
 * A gauge: a track filled to a percent, from the bottom when vertical, from the left otherwise.
 * Its size comes from the stylesheet, so it follows the Shell's scale; the fill follows the
 * track's allocated size.
 */
class Gauge {
    constructor(styleClass, vertical) {
        this._vertical = vertical;
        this._percent = 0;
        this._level = null;
        this._length = null;
        this.actor = new St.Widget({
            style_class: `hostswatch-gauge ${styleClass}`,
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._fill = new St.Widget({
            style_class: 'hostswatch-gauge-fill',
            x_align: vertical ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.START,
            y_align: vertical ? Clutter.ActorAlign.END : Clutter.ActorAlign.FILL,
            // The bin layout aligns a child within the whole track only when it expands.
            x_expand: true,
            y_expand: true,
        });
        this.actor.add_child(this._fill);
        this.actor.connect('notify::allocation', () => this._sync());
    }

    set(percent, level) {
        percent = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
        if (percent === this._percent && level === this._level)
            return;
        this._percent = percent;
        this._level = level;
        setLevelClass(this.actor, level);
        this._sync();
    }

    _sync() {
        const box = this.actor.get_allocation_box();
        const size = this._vertical ? box.get_height() : box.get_width();
        const length = Math.round(size * this._percent / 100);
        // A change of percent that moves no pixel leaves the fill alone.
        if (length === this._length)
            return;
        this._length = length;
        if (this._vertical)
            this._fill.height = length;
        else
            this._fill.width = length;
        this._fill.visible = length > 0;
    }
}

/**
 * A row that runs its action and leaves the menu open. The menu closes on the `activate` signal
 * of any of its items, so this row calls its handler directly and never emits it.
 */
const KeepOpenMenuItem = GObject.registerClass(
    class KeepOpenMenuItem extends PopupMenu.PopupBaseMenuItem {
        onActivate(handler) {
            this._handler = handler;
        }

        activate(event) {
            if (this.reactive)
                this._handler?.(event);
        }
    });

/** A chip of the top bar: a vertical memory gauge, the device name, and the memory percent. */
class Chip {
    constructor() {
        this.actor = new St.BoxLayout({style_class: 'hostswatch-chip', y_align: Clutter.ActorAlign.CENTER});
        this.gauge = new Gauge('hostswatch-chip-gauge', true);
        this.name = new St.Label({style_class: 'hostswatch-chip-name', y_align: Clutter.ActorAlign.CENTER});
        this.value = new St.Label({style_class: 'hostswatch-chip-value', y_align: Clutter.ActorAlign.CENTER});
        this.actor.add_child(this.gauge.actor);
        this.actor.add_child(this.name);
        this.actor.add_child(this.value);
        // What the chip shows, as chipView() gives it; null before the first render.
        this.view = null;
    }
}

/** The expanded details of a device: label and value lines, then the error and the update time. */
class Details {
    constructor() {
        this.item = new PopupMenu.PopupBaseMenuItem({
            activate: false, hover: false, can_focus: false, style_class: 'hostswatch-details',
        });
        this.box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this.item.add_child(this.box);
        this.sampling = new St.Label({text: 'Sampling…', opacity: DIM_OPACITY});
        this.box.add_child(this.sampling);
        this.values = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this.box.add_child(this.values);
        this.gauge = new Gauge('hostswatch-details-gauge', false);
        this.gauge.actor.x_expand = true;
        this.values.add_child(this.gauge.actor);
        this.memory = this._line('Memory');
        this.swap = this._line('Swap');
        this.pressure = this._line('Pressure');
        // A grid like the disks', so the PIDs and sizes line up whatever the names.
        this.processes = new St.Widget({
            style_class: 'hostswatch-processes', x_expand: true,
            layout_manager: new Clutter.GridLayout({column_spacing: 8}),
        });
        this.values.add_child(this.processes);
        this.processLines = [];
        this.cpu = this._line('CPU');
        // A grid, so the gauges and sizes of the disk lines line up whatever the mount names.
        this.disks = new St.Widget({
            style_class: 'hostswatch-disks', x_expand: true,
            layout_manager: new Clutter.GridLayout({column_spacing: 8}),
        });
        this.values.add_child(this.disks);
        this.diskLines = [];
        this.diskKey = null;
        this.io = this._line('I/O');
        this.network = this._line('Network');
        this.error = wrapLabel('', {style_class: 'hostswatch-error'});
        this.box.add_child(this.error);
        this.updated = new St.Label({text: '', opacity: DIM_OPACITY});
        this.box.add_child(this.updated);
    }

    _line(caption, parent = this.values) {
        const line = new St.BoxLayout({style_class: 'hostswatch-line', x_expand: true});
        line.caption = new St.Label({text: caption, style_class: 'hostswatch-caption'});
        line.text = new St.Label({text: '', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        line.add_child(line.caption);
        line.add_child(line.text);
        parent.add_child(line);
        return line;
    }

    /**
     * One line per process, or one line holding a message (a string), rebuilt only when their
     * number changes. A name is a label's text, never markup.
     */
    setProcesses(rows) {
        const count = typeof rows === 'string' ? 1 : rows.length;
        if (count !== this.processLines.length) {
            this.processes.destroy_all_children();
            this.processLines = [];
            const grid = this.processes.layout_manager;
            for (let i = 0; i < count; i++) {
                const line = {
                    caption: new St.Label({text: i === 0 ? 'Processes' : '', style_class: 'hostswatch-caption'}),
                    name: new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER}),
                    pid: new St.Label({
                        opacity: DIM_OPACITY, style_class: 'hostswatch-size',
                        x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER,
                    }),
                    size: new St.Label({
                        style_class: 'hostswatch-size',
                        x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER,
                    }),
                };
                [line.caption, line.name, line.pid, line.size]
                    .forEach((actor, column) => grid.attach(actor, column, i, 1, 1));
                this.processLines.push(line);
            }
        }
        const list = typeof rows === 'string' ? [{name: rows, pid: '', size: ''}] : rows;
        list.forEach(({name, pid, size}, i) => {
            const line = this.processLines[i];
            if (line.name.text !== name)
                line.name.text = name;
            if (line.pid.text !== pid)
                line.pid.text = pid;
            setBoldNumbers(line.size, size);
        });
    }

    /** One line per filesystem, rebuilt only when the mount points change. */
    setDisks(filesystems) {
        const key = (filesystems ?? []).map(f => f.mount).join('\n');
        if (key !== this.diskKey) {
            this.disks.destroy_all_children();
            this.diskLines = [];
            const list = filesystems?.length ? filesystems : [null];
            const grid = this.disks.layout_manager;
            list.forEach((_filesystem, i) => {
                const line = {
                    caption: new St.Label({text: i === 0 ? 'Disk' : '', style_class: 'hostswatch-caption'}),
                    text: new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER}),
                    gauge: new Gauge('hostswatch-mini-gauge', false),
                    sizeLabel: new St.Label({
                        style_class: 'hostswatch-size',
                        x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER,
                    }),
                };
                [line.caption, line.text, line.gauge.actor, line.sizeLabel]
                    .forEach((actor, column) => grid.attach(actor, column, i, 1, 1));
                this.diskLines.push(line);
            });
            this.diskKey = key;
        }
        if (!filesystems?.length) {
            const [line] = this.diskLines;
            line.text.text = 'n/a';
            line.gauge.actor.visible = false;
            line.sizeLabel.text = '';
            return;
        }
        filesystems.forEach((filesystem, i) => {
            const line = this.diskLines[i];
            line.text.text = filesystem.mount;
            line.gauge.actor.visible = true;
            line.gauge.set(filesystem.used / filesystem.size * 100, 'normal');
            setBoldNumbers(line.sizeLabel, formatUsedOf(filesystem.used, filesystem.size));
        });
    }
}

export default class HostswatchExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._runner = new CommandRunner();
        this._local = new LocalReader();
        this._streams = new Streams({
            setTimer: (milliseconds, callback) => this._setTimer(milliseconds, callback),
            clearTimer: id => GLib.Source.remove(id),
            // The wall clock: the monotonic one stops while the machine is suspended.
            now: () => GLib.get_real_time() / 1000,
        });
        // HOSTSWATCH_LOCAL_NAME replaces the host name in the headless runs, so their
        // screenshots never show a real machine.
        const hostName = GLib.getenv('HOSTSWATCH_LOCAL_NAME') || GLib.get_host_name() || 'localhost';
        this._localName = hostName.split('.')[0].toLowerCase();
        // This device is read from /proc in the Shell itself. HOSTSWATCH_LOCAL_COMMAND replaces
        // that with a command run as `sh -c <script>` would be: the headless runs answer from a
        // fake that way.
        this._localCommand = GLib.getenv('HOSTSWATCH_LOCAL_COMMAND') || null;
        // The watches of the terminals this extension spawns: a disable cancels them, which never
        // kills a terminal, and an exit after a disable notifies nothing.
        this._terminalWatches = new Gio.Cancellable();
        this._terminalEnvironment = terminalEnvironment();
        this._terminal = this._chooseTerminal();
        this._ssh = CommandRunner.find('ssh');
        this._tailscale = CommandRunner.find('tailscale');
        this._controlOptions = this._controlMaster();
        this._status = {reason: null, peers: []};
        this._statusReading = null;
        this._statusTimer = 0;
        this._list = null;
        this._known = null;
        this._inDevicesChanged = false;
        this._expanded = null;
        this._menuOpen = false;
        this._renderId = 0;
        this._scrollId = 0;
        this._scrollIfMoved = null;
        this._scrollTarget = null;
        this._scrollToFocus = false;
        this._sampler = new Sampler({
            collect: id => this._collect(id),
            setTimer: (milliseconds, callback) => this._setTimer(milliseconds, callback),
            clearTimer: id => GLib.Source.remove(id),
            now: () => GLib.get_monotonic_time() / 1000,
            intervalSeconds: () => this._settings.get_int('refresh-interval'),
            menuOpen: () => this._menuOpen,
            onChange: () => this._queueRender(),
            // A device no longer sampled closes its stream.
            release: id => this._streams?.close(id),
        });

        this._buildIndicator();
        this._buildMenu();
        this._settingsId = this._settings.connect('changed', (_settings, key) => {
            if (key === 'terminal-command')
                this._terminal = this._chooseTerminal();
            // The SSH devices are part of the list: a change of them takes the list's path.
            if (key === 'ssh-devices') {
                this._devicesChanged();
                return;
            }
            if (this._inDevicesChanged)
                return;
            this._updateTargets();
            this._render();
        });
        this._devicesChanged();
        this._readStatus();
    }

    disable() {
        this._terminalWatches?.cancel();
        this._terminalWatches = null;
        for (const [object, id] of this._panelSignals ?? [])
            object.disconnect(id);
        this._panelSignals = null;
        if (this._fitId)
            GLib.Source.remove(this._fitId);
        this._fitId = 0;
        if (this._statusTimer)
            GLib.Source.remove(this._statusTimer);
        this._statusTimer = 0;
        this._statusReading = null;
        if (this._settingsId)
            this._settings.disconnect(this._settingsId);
        this._settingsId = 0;
        if (this._renderId)
            GLib.Source.remove(this._renderId);
        this._renderId = 0;
        if (this._scrollId)
            global.stage.disconnect(this._scrollId);
        this._scrollId = 0;
        this._scrollIfMoved = null;
        this._scrollTarget = null;
        // Destroying the sampler turns every reply still in flight into a no-op, and the runner
        // kills the processes themselves.
        this._sampler?.destroy();
        this._sampler = null;
        this._streams?.destroy();
        this._streams = null;
        this._local?.destroy();
        this._local = null;
        this._runner?.destroy();
        this._runner = null;
        // The list is in the menu's actors but not among its items: destroy it by hand.
        this._list?.destroy();
        this._list = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._chips = null;
        this._entries = null;
        this._settings = null;
    }

    /** The terminal Open htop runs in, from the setting and this process's environment. */
    _chooseTerminal() {
        return chooseTerminal(this._settings.get_string('terminal-command'), this._terminalEnvironment);
    }

    _setTimer(milliseconds, callback) {
        return GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
            callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * The options that share one SSH connection per device, in a directory of the runtime
     * directory; none when it cannot be created, and each sample then logs in anew.
     */
    _controlMaster() {
        const directory = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'hostswatch']);
        if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
            return [];
        return ['-o', 'ControlMaster=auto', '-o', `ControlPath=${directory}/%C`, '-o', 'ControlPersist=120'];
    }

    _pins() {
        return normalizePins(this._settings.get_value('pinned-devices').deepUnpack());
    }

    _setPins(pins) {
        this._settings.set_value('pinned-devices', new GLib.Variant('a(ss)', pins));
    }

    /** The SSH names the user declared, as the setting is read. */
    _sshNames() {
        return normalizeSshDevices(this._settings.get_strv('ssh-devices'));
    }

    /** The devices, in menu order. */
    _devices() {
        return deviceList(this._status, this._localName, this._pins(), this._sshNames());
    }

    /**
     * The devices that get a chip, in top bar order: this device when shown, then the pins. A pin
     * not in the list keeps its stored name, and has no values.
     */
    _chipDevices() {
        const devices = this._devices();
        const chips = this._settings.get_boolean('show-this-device') ? [devices[0]] : [];
        for (const [id, name] of this._pins()) {
            chips.push(devices.find(d => d.id === id) ?? {
                id, name, local: false, online: false, watchable: false, pinned: true, absent: true,
            });
        }
        return chips;
    }

    /** Reads the device list, every 30 seconds and when the menu opens, one read at a time. */
    _readStatus() {
        if (!this._runner || this._statusReading)
            return;
        if (this._statusTimer)
            GLib.Source.remove(this._statusTimer);
        this._statusTimer = 0;
        const handle = this._tailscale
            ? this._runner.start([this._tailscale, 'status', '--json'], STATUS_TIMEOUT_SECONDS)
            : {result: Promise.resolve({missing: true})};
        this._statusReading = handle;
        handle.result.then(reply => {
            if (this._statusReading !== handle)
                return;
            this._statusReading = null;
            const status = readStatus(reply);
            this._status = status.reason
                ? {reason: status.reason, missing: status.missing === true, peers: []}
                : {reason: null, ...status};
            this._statusTimer = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, STATUS_INTERVAL_SECONDS, () => {
                    this._statusTimer = 0;
                    this._readStatus();
                    return GLib.SOURCE_REMOVE;
                });
            this._devicesChanged();
        });
    }

    /**
     * After a new device list, or a change of the SSH devices: drops the pins of SSH devices no
     * longer declared, refreshes the stored pin names, forgets the devices gone, and samples.
     */
    _devicesChanged() {
        const devices = this._devices();
        const pins = this._pins();
        const renamed = renamePins(pruneSshPins(pins, this._sshNames()), devices);
        if (renamed !== pins) {
            // The change of the setting would update the targets before the forgetting below: the
            // update at the end of this method covers it.
            this._inDevicesChanged = true;
            try {
                this._setPins(renamed);
            } finally {
                this._inDevicesChanged = false;
            }
        }
        // A device that stops being watchable, changes its name (another SSH target), or leaves
        // the list forgets its values; a sample still running against the old name is killed.
        // The sampler forgets them with the new targets, in one step: a renamed device waiting
        // for a slot that a departed one frees starts once, under its new name.
        const watchable = new Map(this._devices().filter(d => d.watchable).map(d => [d.id, d.name]));
        const forgotten = [...this._known ?? []]
            .filter(([id, name]) => watchable.get(id) !== name)
            .map(([id]) => id);
        this._known = watchable;
        this._updateTargets(forgotten);
        this._render();
    }

    _updateTargets(forgotten = []) {
        const onChips = new Set(this._chipDevices().map(device => device.id));
        const targets = this._devices()
            .filter(device => device.watchable && (this._menuOpen || onChips.has(device.id)))
            .map(device => device.id);
        this._sampler.setTargets(targets, forgotten);
    }

    /** Starts a sample of a device: {result, kill()}, as the sampler expects it. */
    _collect(id) {
        const device = this._devices().find(d => d.id === id);
        if (device && !device.local)
            return this._collectRemote(device);
        const name = device?.name ?? id;
        if (!this._localCommand) {
            // This device's processes are read only when the details can show them: it is decided
            // when the sample starts.
            const processes = this._menuOpen;
            const handle = this._local.start(this._runner.timeLimit(SAMPLE_TIMEOUT_SECONDS), processes);
            const result = handle.result.then(reply => (reply.timedOut
                ? {error: sampleError(reply, name)} : toSample(reply.text, name, false, !processes)));
            return {result, kill: handle.kill};
        }
        const handle = this._runner.start([this._localCommand, '-c', COLLECT_SCRIPT], SAMPLE_TIMEOUT_SECONDS);
        const result = handle.result.then(reply => {
            if (reply.missing)
                reply = {...reply, missing: false, spawnError: `${this._localCommand} not found`};
            if (!reply.timedOut && !reply.killed && reply.exitCode === 0)
                return toSample(reply.stdout, name, false);
            return {error: sampleError(reply, name, false)};
        });
        return {result, kill: handle.kill};
    }

    /**
     * The next sample of another device, from its stream: one SSH connection that runs the
     * script in a loop, opened at the first sample and again after a failure, an interval
     * change, or a name change.
     */
    _collectRemote(device) {
        // The interval is an integer of the schema's range, so the fixed wrapper stays fixed.
        const interval = this._settings.get_int('refresh-interval');
        const argv = [
            this._ssh, ...SSH_OPTIONS, ...this._controlOptions, device.name,
            `exec sh -c '${STREAM_SCRIPT}' hostswatch ${interval}`,
        ];
        // A block kept longer than two intervals is stale: the next one is due by then.
        const handle = this._streams.next(device.id, argv.join('\n'),
            this._runner.timeLimit(SAMPLE_TIMEOUT_SECONDS) * 1000, 2 * interval * 1000,
            (onText, onEnd) => this._runner.stream(argv, onText, onEnd));
        const result = handle.result.then(reply => {
            if (reply.text !== undefined) {
                const sample = toSample(reply.text, device.name, true);
                // A failed sample closes its stream, so the retry opens a new one (MON, Sampling).
                if (sample.error)
                    handle.kill();
                return sample;
            }
            const failure = reply.timedOut ? reply : reply.end;
            // A dead shared connection (after a suspend, a network change) would fail the retry too.
            if (this._controlOptions.length && (failure.timedOut || failure.exitCode === 255))
                this._runner?.start([this._ssh, ...this._controlOptions, '-O', 'exit', device.name], 5);
            return {error: sampleError(failure, device.name, true)};
        });
        return {result, kill: handle.kill};
    }

    _thresholds() {
        return {
            memoryWarning: this._settings.get_int('memory-warning'),
            memoryCritical: this._settings.get_int('memory-critical'),
            pressureWarning: this._settings.get_int('pressure-warning'),
            pressureCritical: this._settings.get_int('pressure-critical'),
        };
    }

    /** What the UI shows of a device: its state, memory, and level. */
    _view(device) {
        const state = this._sampler.state(device.id);
        const memory = state.sample ? memoryUsed(state.sample) : null;
        const level = memory
            ? memoryLevel(memory.percent, state.sample.pressure?.some ?? null, this._thresholds())
            : null;
        return {state, memory, level};
    }

    _buildIndicator() {
        this._indicator = new PanelMenu.Button(0.0, 'Hostswatch', false);
        const box = new St.BoxLayout({style_class: 'hostswatch-panel'});
        this._chipBox = new St.BoxLayout({style_class: 'hostswatch-chips'});
        this._icon = new St.Icon({
            gicon: Gio.FileIcon.new(Gio.File.new_for_path(`${this.path}/hostswatch-symbolic.svg`)),
            style_class: 'system-status-icon',
        });
        // The chips that do not fit the top bar fold into this one, colored by their worst level.
        this._more = new St.BoxLayout({style_class: 'hostswatch-chip hostswatch-more', y_align: Clutter.ActorAlign.CENTER});
        this._moreLabel = new St.Label({style_class: 'hostswatch-chip-value', y_align: Clutter.ActorAlign.CENTER});
        this._more.add_child(this._moreLabel);
        box.add_child(this._chipBox);
        box.add_child(this._more);
        box.add_child(this._icon);
        this._indicator.add_child(box);
        this._chips = new Map();
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
        // The room left for the chips changes with the screen, the clock, and the other indicators.
        this._panelSignals = [
            [Main.panel, Main.panel.connect('notify::width', () => this._queueFit())],
            [Main.panel._centerBox, Main.panel._centerBox.connect('notify::width', () => this._queueFit())],
            [Main.panel._rightBox, Main.panel._rightBox.connect('child-added', () => this._queueFit())],
            [Main.panel._rightBox, Main.panel._rightBox.connect('child-removed', () => this._queueFit())],
            // An indicator that grows or hides changes the room too; the fit is idempotent, so the
            // width change it causes itself settles at once.
            [Main.panel._rightBox, Main.panel._rightBox.connect('notify::width', () => this._queueFit())],
        ];
        this._indicator.menu.connect('open-state-changed', (_menu, open) => {
            if (!this._sampler)
                return;
            this._menuOpen = open;
            if (open && this._openedByPointer()) {
                const chosen = this._chipUnderPointer();
                if (chosen)
                    this._expanded = chosen;
            }
            if (open) {
                this._readStatus();
                // A terminal may have been installed since the last choice.
                this._terminal = this._chooseTerminal();
            }
            this._updateTargets();
            if (open)
                this._sampler.menuOpened();
            this._render();
        });
    }

    /** Whether the event that opens the menu is a pointer button: a key or a touch opens it as left. */
    _openedByPointer() {
        const type = Clutter.get_current_event()?.type();
        return type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE;
    }

    /** The device of the chip under the pointer, read when the menu opens. */
    _chipUnderPointer() {
        const [x, y] = global.get_pointer();
        for (const [id, chip] of this._chips) {
            if (!chip.actor.visible)
                continue;
            const [cx, cy] = chip.actor.get_transformed_position();
            const [width, height] = chip.actor.get_transformed_size();
            if (x >= cx && x < cx + width && y >= cy && y < cy + height)
                return this._devices().some(d => d.id === id) ? id : null;
        }
        return null;
    }

    _buildMenu() {
        const menu = this._indicator.menu;
        menu.box.add_style_class_name('hostswatch-menu');
        this._statusItem = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false});
        this._statusLabel = wrapLabel('', {style_class: 'hostswatch-status'});
        this._statusItem.add_child(this._statusLabel);
        menu.addMenuItem(this._statusItem);
        this._listSection = new PopupMenu.PopupMenuSection();
        this._list = new PopupMenu.PopupMenuSection();
        this._scroll = new St.ScrollView({
            style: `max-height: ${LIST_HEIGHT}px;`,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this._scroll.add_child(this._list.actor);
        this._listSection.actor.add_child(this._scroll);
        menu.addMenuItem(this._listSection);
        this._entries = new Map();

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._preferencesItem = new PopupMenu.PopupMenuItem('Preferences');
        this._preferencesItem.connect('activate', () => this.openPreferences());
        menu.addMenuItem(this._preferencesItem);
    }

    _entry(device) {
        let entry = this._entries.get(device.id);
        if (entry)
            return entry;
        const row = new KeepOpenMenuItem({style_class: 'hostswatch-row'});
        row.dot = new St.Widget({style_class: 'hostswatch-dot', y_align: Clutter.ActorAlign.CENTER});
        row.nameLabel = new St.Label({style_class: 'hostswatch-name', y_align: Clutter.ActorAlign.CENTER});
        row.tagLabel = new St.Label({
            opacity: DIM_OPACITY, style_class: 'hostswatch-tag', y_align: Clutter.ActorAlign.CENTER,
        });
        // The name alone shrinks in a narrow row: it ellipsizes its end, while the tag and the value
        // keep their natural width (a label that never ellipsizes asks for it as its minimum).
        row.nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        row.tagLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        // St.ScrollView does not follow the focus: a row reached by Up or Down shows.
        row.connect('key-focus-in', () => this._queueScrollToFocus());
        // The Shell's focus moves from row to row and never into one, so the keyboard pins with P
        // on the focused row; the pointer and the keyboard pin from the action line.
        row.connect('key-press-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            if (symbol === Clutter.KEY_Down) {
                // Past the details, to the first sensitive action of the expanded device.
                const entry = this._entries.get(device.id);
                const action = entry.actions.visible
                    && [entry.open, entry.pin].find(button => button.visible && button.can_focus);
                if (!action)
                    return Clutter.EVENT_PROPAGATE;
                action.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            if (![Clutter.KEY_p, Clutter.KEY_P].includes(symbol) || !this._canPin(row.device))
                return Clutter.EVENT_PROPAGATE;
            this._togglePin(device.id);
            return Clutter.EVENT_STOP;
        });
        row.spacer = new St.Widget({x_expand: true});
        row.gauge = new Gauge('hostswatch-mini-gauge', false);
        row.valueLabel = new St.Label({style_class: 'hostswatch-row-value', y_align: Clutter.ActorAlign.CENTER});
        row.valueLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        const children = [row.dot, row.nameLabel, row.tagLabel, row.spacer, row.gauge.actor, row.valueLabel];
        for (const child of children)
            row.add_child(child);
        row.onActivate(() => {
            // Only a watchable device has details to show.
            if (!row.device.watchable)
                return;
            this._expanded = this._expanded === device.id ? null : device.id;
            this._render();
        });
        const details = new Details();
        // Under the details, indented like them: Open htop, then the pin action. The item is not
        // focusable, so the focus goes to its buttons. A button never emits the item's `activate`,
        // so the menu stays open; Open htop closes it itself, the list's section not being linked
        // to the menu.
        const actions = new PopupMenu.PopupBaseMenuItem({
            activate: false, hover: false, can_focus: false, style_class: 'hostswatch-actions',
        });
        const box = new St.BoxLayout({x_expand: true});
        actions.add_child(box);
        const open = this._actionButton(actions);
        open.connect('clicked', () => this._openHtop(open.device));
        const pin = this._actionButton(actions, 'view-pin-symbolic');
        pin.connect('clicked', () => this._togglePin(pin.device?.id));
        box.add_child(open);
        box.add_child(pin);
        this._list.addMenuItem(row);
        this._list.addMenuItem(details.item);
        this._list.addMenuItem(actions);
        entry = {row, details, actions, open, pin};
        this._entries.set(device.id, entry);
        return entry;
    }

    /**
     * A button of the action line. Left and Right move between the sensitive ones and stop at the
     * ends, and the event goes no further, so no other top bar menu opens. Down leaves the line
     * for the next row.
     */
    _actionButton(item, iconName = null) {
        const button = new St.Button({style_class: 'hostswatch-action', can_focus: true, reactive: true});
        const box = new St.BoxLayout({y_align: Clutter.ActorAlign.CENTER});
        if (iconName)
            box.add_child(new St.Icon({icon_name: iconName, style_class: 'popup-menu-icon hostswatch-action-icon'}));
        button.caption = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(button.caption);
        button.set_child(box);
        // St.ScrollView does not follow the focus: a key that lands on an action shows it.
        button.connect('key-focus-in', () => this._queueScrollToFocus());
        button.connect('key-press-event', (_actor, event) => {
            const symbol = event.get_key_symbol();
            if (symbol === Clutter.KEY_Down) {
                this._indicator.menu.actor.navigate_focus(item, St.DirectionType.TAB_FORWARD, false);
                return Clutter.EVENT_STOP;
            }
            if (symbol !== Clutter.KEY_Left && symbol !== Clutter.KEY_Right)
                return Clutter.EVENT_PROPAGATE;
            const direction = symbol === Clutter.KEY_Left ? St.DirectionType.LEFT : St.DirectionType.RIGHT;
            button.get_parent().navigate_focus(button, direction, false);
            return Clutter.EVENT_STOP;
        });
        return button;
    }

    _queueRender() {
        if (this._renderId)
            return;
        this._renderId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._renderId = 0;
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _render() {
        if (!this._sampler)
            return;
        this._renderChips();
        this._renderMenu();
    }

    /** Renders the chips, and fits them again in the top bar when one of them changed. */
    _renderChips() {
        const devices = this._chipDevices();
        const wanted = new Set(devices.map(d => d.id));
        let changed = false;
        for (const [id, chip] of this._chips) {
            if (!wanted.has(id)) {
                chip.actor.destroy();
                this._chips.delete(id);
                changed = true;
            }
        }
        devices.forEach((device, index) => {
            let chip = this._chips.get(device.id);
            if (!chip) {
                chip = new Chip();
                this._chips.set(device.id, chip);
                this._chipBox.add_child(chip.actor);
            }
            if (this._chipBox.get_child_at_index(index) !== chip.actor) {
                this._chipBox.set_child_at_index(chip.actor, index);
                changed = true;
            }
            changed = this._renderChip(chip, device) || changed;
        });
        this._chipBox.visible = devices.length > 0;
        this._icon.visible = devices.length === 0;
        if (changed)
            this._fitChips();
    }

    _queueFit() {
        if (this._fitId)
            return;
        this._fitId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._fitId = 0;
            this._fitChips();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Shows the chips that fit in the right half of the top bar, in order, and folds the rest into
     * the `+N` chip. The first chip always shows.
     */
    _fitChips() {
        // At Shell exit the stage tears down without disable(): a fit queued by that teardown can
        // run after the panel box is gone, with the indicator still set.
        const box = this._indicator?.get_child_at_index(0);
        if (!box)
            return;
        const panel = Main.panel;
        const others = panel._rightBox.get_children()
            .filter(child => child !== this._indicator.container)
            .reduce((sum, child) => sum + (child.visible ? child.width : 0), 0);
        const padding = this._indicator.width - box.width;
        let room = (panel.width - panel._centerBox.width) / 2 - others - Math.max(0, padding) - CHIP_MARGIN;
        const devices = this._chipDevices();
        const chips = devices.map(device => this._chips.get(device.id)).filter(Boolean);
        const widths = chips.map(chip => chip.actor.get_preferred_width(-1)[1] + CHIP_SPACING);
        const fits = widths.reduce((sum, width) => sum + width, 0) <= room;
        let shown = fits ? chips.length : 0;
        if (!fits) {
            this._moreLabel.text = `+${chips.length}`;
            room -= this._more.get_preferred_width(-1)[1] + CHIP_SPACING;
            for (const width of widths) {
                if (shown > 0 && width > room)
                    break;
                room -= width;
                shown++;
            }
        }
        chips.forEach((chip, index) => (chip.actor.visible = index < shown));
        const hidden = devices.slice(shown);
        this._more.visible = hidden.length > 0;
        this._moreLabel.text = `+${hidden.length}`;
        const levels = hidden.map(device => (device.watchable ? this._view(device).level : null));
        setLevelClass(this._more, ['critical', 'warning'].find(level => levels.includes(level)) ?? null);
    }

    /** Renders a chip; false when it already showed the same. */
    _renderChip(chip, device) {
        const view = chipView(device, device.watchable ? this._view(device) : undefined);
        if (sameView(chip.view, view))
            return false;
        chip.view = view;
        chip.name.text = view.name;
        setLevelClass(chip.actor, view.level);
        chip.gauge.set(view.percent, view.level);
        chip.value.text = view.value;
        chip.actor.opacity = view.opacity;
        return true;
    }

    _renderMenu() {
        const sshCount = this._sshNames().length;
        // The menu is 480 px wide at most once SSH devices are declared, as their names may be long.
        setStyleClass(this._indicator.menu.box, 'hostswatch-capped', sshCount > 0);
        const statusText = statusLine(this._status, sshCount);
        this._statusItem.visible = statusText !== null;
        this._statusLabel.text = statusText ?? '';
        const devices = this._devices();
        const listed = new Set(devices.map(d => d.id));
        // A device that leaves the list while its row or action has the focus takes it along.
        const focusedBefore = global.stage.get_key_focus();
        const focusTopBefore = this._listOffset(focusedBefore);
        const viewHeightBefore = this._scroll.get_transformed_size()[1];
        let focusLost = false;
        for (const [id, entry] of this._entries) {
            if (!listed.has(id)) {
                focusLost ||= [entry.row, entry.open, entry.pin].includes(focusedBefore);
                entry.row.destroy();
                entry.details.item.destroy();
                entry.actions.destroy();
                this._entries.delete(id);
            }
        }
        if (this._expanded && !listed.has(this._expanded))
            this._expanded = null;
        // Moving an item re-adds its actor, which drops the key focus it held: give it back.
        const focused = global.stage.get_key_focus();
        const owner = [...this._entries.values()].find(e => [e.row, e.open, e.pin].includes(focused));
        devices.forEach((device, index) => {
            const entry = this._entry(device);
            const {row, details, actions} = entry;
            [row, details.item, actions].forEach((item, offset) => {
                if (this._list.box.get_child_at_index(index * 3 + offset) !== item)
                    this._list.moveMenuItem(item, index * 3 + offset);
            });
            this._renderRow(row, device);
            this._renderDetails(details, device);
            this._renderActions(entry, device, details.item.visible);
        });
        // An action that went away or became insensitive hands the focus to its row.
        if (owner && this._indicator.menu.isOpen) {
            const usable = focused.mapped && focused.reactive && focused.can_focus;
            const target = usable ? focused : owner.row;
            if (target !== global.stage.get_key_focus()) {
                target.grab_key_focus();
                this._queueScrollToFocus();
            }
        }
        if (focusLost && this._indicator.menu.isOpen) {
            this._entries.get(devices[0]?.id)?.row.grab_key_focus();
            this._queueScrollToFocus();
        }
        if (this._scrollToFocus) {
            this._scrollToFocus = false;
            this._queueScrollToFocus();
        } else if (focusTopBefore !== null && this._indicator.menu.isOpen) {
            // Content above the focus changed height (a first sample, a pin): follow the focus,
            // but leave a list the pointer scrolled alone while the focus stays where it was and
            // the viewport keeps its height (the status row above it appearing shrinks it).
            this._queueScrollToFocus({
                actor: focusedBefore, top: focusTopBefore, viewHeight: viewHeightBefore,
            });
        }
    }

    /** The top of an actor of the list, relative to the list's content, or null when it is not in it. */
    _listOffset(actor) {
        if (!actor || !this._list?.actor.contains(actor))
            return null;
        return actor.get_transformed_position()[1] - this._list.actor.get_transformed_position()[1];
    }

    /**
     * Scrolls the list to the focused action once the move has been laid out: St.ScrollView does
     * not follow the focus by itself.
     */
    _queueScrollToFocus(movedFrom = null) {
        // A request that scrolls whatever happens wins over one that waits for a move.
        if (this._scrollId) {
            if (movedFrom === null) {
                // The latest focus move wins, except a hover's: a pointer over a row moves the
                // key focus in the frame of a keyboard move and must not take the scroll.
                const focus = global.stage.get_key_focus();
                if (!focus?.hover || this._scrollIfMoved !== null)
                    this._scrollTarget = focus;
                this._scrollIfMoved = null;
            }
            return;
        }
        this._scrollIfMoved = movedFrom;
        this._scrollTarget = global.stage.get_key_focus();
        // After the next update, so the layout of the move is done when the positions are read.
        this._scrollId = global.stage.connect('after-update', () => {
            global.stage.disconnect(this._scrollId);
            this._scrollId = 0;
            const ifMoved = this._scrollIfMoved;
            this._scrollIfMoved = null;
            const target = this._scrollTarget;
            this._scrollTarget = null;
            const focused = ifMoved ? global.stage.get_key_focus() : target;
            if (focused && this._list?.actor.contains(focused)
                && (!ifMoved || (focused === ifMoved.actor
                    && (this._listOffset(focused) !== ifMoved.top
                        || this._scroll.get_transformed_size()[1] !== ifMoved.viewHeight))))
                this._scrollTo(focused);
        });
        this._list.actor.queue_relayout();
    }

    /** Scrolls the list so that an actor of it shows whole, as the Shell does for its own menus. */
    _scrollTo(actor) {
        const [, viewTop] = this._scroll.get_transformed_position();
        const [, viewHeight] = this._scroll.get_transformed_size();
        const [, top] = actor.get_transformed_position();
        const [, height] = actor.get_transformed_size();
        const delta = scrollDelta(viewTop, viewHeight, top, height);
        if (delta !== 0)
            this._scroll.vadjustment.value += delta;
    }

    /** Whether a device can be pinned or unpinned now: not this device, and room while it is not pinned. */
    _canPin(device) {
        return pinActionView(device, this._pins().length, MAX_PINS)?.sensitive ?? false;
    }

    _togglePin(id) {
        const device = this._devices().find(d => d.id === id);
        if (!device || !this._canPin(device))
            return;
        const pins = this._pins();
        this._scrollToFocus = true;
        this._setPins(device.pinned ? unpinDevice(pins, id) : pinDevice(pins, id, device.name));
    }

    _renderRow(row, device) {
        const {state, memory, level} = this._view(device);
        row.dot.style_class = `hostswatch-dot ${rowOnline(device, state) ? 'hostswatch-online' : 'hostswatch-offline'}`;
        row.nameLabel.text = device.name;
        const tag = rowTag(device);
        if (row.tagLabel.text !== tag)
            row.tagLabel.text = tag;
        row.device = device;
        setStyleClass(row.valueLabel, 'hostswatch-row-error', device.watchable && state.error !== null);
        row.valueLabel.opacity = device.watchable && (state.error || memory) ? 255 : DIM_OPACITY;
        if (!device.watchable) {
            row.gauge.actor.visible = false;
            if (!device.online) {
                row.valueLabel.text = device.lastSeen === null ? 'last seen unknown'
                    : `last seen ${relativeTime((Date.now() - device.lastSeen) / 1000)}`;
            } else {
                row.valueLabel.text = device.shared ? 'shared device'
                    : isSshTarget(device.name) ? device.os || 'unknown OS' : 'no SSH name';
            }
        } else if (state.error) {
            row.gauge.actor.visible = false;
            row.valueLabel.text = state.error.short;
        } else if (memory) {
            row.gauge.actor.visible = true;
            row.gauge.set(memory.percent, level);
            row.valueLabel.text = formatUsedSlash(memory.used, memory.total);
        } else {
            row.gauge.actor.visible = false;
            row.valueLabel.text = '…';
        }
        setStyleClass(row, 'hostswatch-expanded', this._expanded === device.id);
    }

    _renderDetails(details, device) {
        const expanded = this._expanded === device.id && device.watchable;
        details.item.visible = expanded;
        if (!expanded)
            return;
        const {state, memory, level} = this._view(device);
        const sample = state.sample;
        details.sampling.visible = !sample && !state.error;
        details.values.visible = sample !== null;
        details.values.opacity = state.stale ? STALE_OPACITY : 255;
        if (sample) {
            details.gauge.set(memory.percent, level);
            setBoldNumbers(details.memory.text,
                `${formatUsedOf(memory.used, memory.total)} · ${formatPercent(memory.percent)}`);
            setLevelClass(details.memory.text, level);
            const swap = swapUsed(sample);
            details.swap.visible = swap !== null;
            if (swap)
                setBoldNumbers(details.swap.text, formatUsedOf(swap.used, swap.total));
            setBoldNumbers(details.pressure.text, sample.pressure
                ? `${formatPressure(sample.pressure.some)} some · ${formatPressure(sample.pressure.full)} full`
                : 'n/a');
            details.setProcesses(processRows(sample));
            setBoldNumbers(details.cpu.text, this._cpuText(sample, state.rates));
            details.setDisks(sample.filesystems);
            setBoldNumbers(details.io.text, sample.disks
                ? `↓ ${formatRate(state.rates?.diskRead)} read · ↑ ${formatRate(state.rates?.diskWrite)} write`
                : 'n/a');
            setBoldNumbers(details.network.text, sample.network
                ? `↓ ${formatRate(state.rates?.netRx)} · ↑ ${formatRate(state.rates?.netTx)}`
                : 'n/a');
        }
        details.error.visible = state.error !== null;
        details.error.text = state.error?.long ?? '';
        details.updated.visible = state.stale;
        if (state.stale) {
            const age = (GLib.get_monotonic_time() / 1000 - state.updatedAt) / 1000;
            const when = relativeTime(age);
            details.updated.text = when === 'now' ? 'Updated just now' : `Updated ${when} ago`;
        }
    }

    /** The action line shows exactly when the details do, whatever the last sample did. */
    _renderActions({actions, open, pin}, device, shown) {
        actions.visible = shown;
        open.device = device;
        const openView = openItemView(this._terminal);
        this._renderAction(open, openView.label, openView.sensitive);
        const pinView = pinActionView(device, this._pins().length, MAX_PINS);
        pin.device = device;
        pin.visible = pinView !== null;
        if (pinView)
            this._renderAction(pin, pinView.label, pinView.sensitive);
    }

    /** An action's text and sensitivity; an insensitive one is no longer focusable either. */
    _renderAction(button, text, sensitive) {
        if (button.caption.text !== text) {
            button.caption.text = text;
            button.accessible_name = text;
        }
        if (button.reactive !== sensitive) {
            button.reactive = sensitive;
            button.can_focus = sensitive;
            setStyleClass(button, 'hostswatch-action-off', !sensitive);
        }
    }

    /**
     * Opens the terminal on a device, once the menu has closed so that it is gone before the
     * window opens. The list's section is not linked to the menu, so this closes it itself.
     */
    _openHtop(device) {
        // The item of a device without details is hidden, but never trust that: no name that is not
        // a valid SSH target (tailnet) or SSH name (SSH device) reaches ssh.
        if (!this._terminal.argv || !device?.watchable || !hasSshDestination(device))
            return;
        const argv = [...this._terminal.argv, ...programArgv(device)];
        // The time of the activation gives the terminal's window the focus.
        const timestamp = global.get_current_time();
        const watches = this._terminalWatches;
        const menu = this._indicator.menu;
        if (!menu.isOpen) {
            this._spawnTerminal(argv, timestamp, watches);
            return;
        }
        const id = menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                return;
            menu.disconnect(id);
            // A disable before the menu closed opens nothing.
            if (!watches.is_cancelled())
                this._spawnTerminal(argv, timestamp, watches);
        });
        menu.close();
    }

    /**
     * Spawns a terminal in the home directory, with the environment and the activation token of a
     * Shell launch so that its window can take the focus, and watches its exit without blocking.
     * Never killed: it stays open on disable. One that cannot start, or fails within a few seconds
     * of its start (a launcher that found no terminal), is notified; a later exit is the window
     * closing.
     */
    _spawnTerminal(argv, timestamp, watches) {
        const title = 'Hostswatch: could not open a terminal';
        let terminal;
        const context = global.create_app_launch_context(timestamp, -1);
        // The context's environment holds no token: what it hands out as the startup notification
        // ID is the activation token, which a launch of an application sets in the child's
        // environment as XDG_ACTIVATION_TOKEN, and as DESKTOP_STARTUP_ID for older toolkits.
        const startupId = context.get_startup_notify_id(null, []);
        try {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.set_cwd(GLib.get_home_dir());
            launcher.set_environ(context.get_environment());
            if (startupId) {
                launcher.setenv('XDG_ACTIVATION_TOKEN', startupId, true);
                launcher.setenv('DESKTOP_STARTUP_ID', startupId, true);
            }
            terminal = launcher.spawnv(argv);
        } catch (error) {
            if (startupId)
                context.launch_failed(startupId);
            Main.notifyError(title, error.message);
            return;
        }
        const started = GLib.get_monotonic_time();
        terminal.wait_check_async(watches, (_terminal, result) => {
            try {
                terminal.wait_check_finish(result);
            } catch (error) {
                // Cancelled by a disable: the terminal keeps running, unwatched.
                if (watches.is_cancelled())
                    return;
                if (failedToOpen((GLib.get_monotonic_time() - started) / 1000))
                    Main.notifyError(title, error.message);
            }
        });
    }

    _cpuText(sample, rates) {
        const parts = [sample.cpu ? formatPercent(rates?.cpu) : 'n/a'];
        if (sample.load)
            parts.push(`load ${sample.load.map(value => value.toFixed(2)).join(' ')}`);
        if (sample.cpuCount)
            parts.push(`${sample.cpuCount} CPUs`);
        return parts.join(' · ');
    }
}
