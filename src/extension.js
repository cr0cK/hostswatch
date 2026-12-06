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

import {sampleError} from './errors.js';
import {
    formatPercent, formatPressure, formatRate, formatUsedOf, formatUsedSlash, relativeTime,
} from './format.js';
import {memoryLevel} from './levels.js';
import {memoryUsed, swapUsed} from './metrics.js';
import {COLLECT_SCRIPT, parseSample} from './parse.js';
import {CommandRunner} from './runner.js';
import {Sampler} from './sampler.js';

const LOCAL_ID = 'local';
const SAMPLE_TIMEOUT_SECONDS = 10;
const LIST_HEIGHT = 480;
const NAME_MAX_CHARS = 12;
const STALE_OPACITY = 153;
const DIM_OPACITY = 170;
const LEVEL_CLASSES = ['normal', 'warning', 'critical'].map(level => `hostswatch-level-${level}`);

/** A label that wraps instead of ellipsizing, which would silently disable `line_wrap`. */
function wrapLabel(text, params = {}) {
    const label = new St.Label({text, x_expand: true, ...params});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    label.clutter_text.line_wrap = true;
    label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    return label;
}

function setLevelClass(actor, level) {
    for (const name of LEVEL_CLASSES)
        actor.remove_style_class_name(name);
    if (level)
        actor.add_style_class_name(`hostswatch-level-${level}`);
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
        this._percent = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
        setLevelClass(this.actor, level);
        this._sync();
    }

    _sync() {
        const box = this.actor.get_allocation_box();
        const size = this._vertical ? box.get_height() : box.get_width();
        const length = Math.round(size * this._percent / 100);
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
        this.cpu = this._line('CPU');
        this.disks = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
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

    /** One line per filesystem, rebuilt only when the mount points change. */
    setDisks(filesystems) {
        const key = (filesystems ?? []).map(f => f.mount).join('\n');
        if (key !== this.diskKey) {
            this.disks.destroy_all_children();
            this.diskLines = [];
            const list = filesystems?.length ? filesystems : [null];
            list.forEach((_filesystem, i) => {
                const line = this._line(i === 0 ? 'Disk' : '', this.disks);
                line.gauge = new Gauge('hostswatch-mini-gauge', false);
                line.sizeLabel = new St.Label({style_class: 'hostswatch-size', y_align: Clutter.ActorAlign.CENTER});
                line.add_child(line.gauge.actor);
                line.add_child(line.sizeLabel);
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
            line.sizeLabel.text = formatUsedOf(filesystem.used, filesystem.size);
        });
    }
}

export default class HostswatchExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._runner = new CommandRunner();
        // HOSTSWATCH_LOCAL_NAME replaces the host name in the headless runs, so their
        // screenshots never show a real machine.
        const hostName = GLib.getenv('HOSTSWATCH_LOCAL_NAME') || GLib.get_host_name() || 'localhost';
        this._localName = hostName.split('.')[0].toLowerCase();
        this._localCommand = GLib.getenv('HOSTSWATCH_LOCAL_COMMAND') || CommandRunner.find('sh');
        this._expanded = null;
        this._menuOpen = false;
        this._renderId = 0;
        this._sampler = new Sampler({
            collect: id => this._collect(id),
            setTimer: (milliseconds, callback) => GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, milliseconds, () => {
                    callback();
                    return GLib.SOURCE_REMOVE;
                }),
            clearTimer: id => GLib.Source.remove(id),
            now: () => GLib.get_monotonic_time() / 1000,
            intervalSeconds: () => this._settings.get_int('refresh-interval'),
            onChange: () => this._queueRender(),
        });

        this._buildIndicator();
        this._buildMenu();
        this._settingsId = this._settings.connect('changed', () => {
            this._updateTargets();
            this._render();
        });
        this._updateTargets();
        this._render();
    }

    disable() {
        if (this._settingsId)
            this._settings.disconnect(this._settingsId);
        this._settingsId = 0;
        if (this._renderId)
            GLib.Source.remove(this._renderId);
        this._renderId = 0;
        // Destroying the sampler turns every reply still in flight into a no-op, and the runner
        // kills the processes themselves.
        this._sampler?.destroy();
        this._sampler = null;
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

    /** The devices, in menu order. P1 watches this device only. */
    _devices() {
        return [{id: LOCAL_ID, name: this._localName, local: true, online: true, watchable: true}];
    }

    /** The devices that get a chip, in top bar order. */
    _chipDevices() {
        return this._settings.get_boolean('show-this-device') ? this._devices().filter(d => d.local) : [];
    }

    _updateTargets() {
        const onChips = new Set(this._chipDevices().map(device => device.id));
        const targets = this._devices()
            .filter(device => device.watchable && (this._menuOpen || onChips.has(device.id)))
            .map(device => device.id);
        this._sampler.setTargets(targets);
    }

    _collect(id) {
        const device = this._devices().find(d => d.id === id);
        const handle = this._runner.start([this._localCommand, '-c', COLLECT_SCRIPT], SAMPLE_TIMEOUT_SECONDS);
        const result = handle.result.then(reply => {
            if (reply.missing)
                reply = {...reply, missing: false, spawnError: 'sh not found'};
            if (!reply.timedOut && !reply.killed && reply.exitCode === 0) {
                const sample = parseSample(reply.stdout);
                if (sample)
                    return {sample};
            }
            return {error: sampleError(reply, device?.name ?? id)};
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
        box.add_child(this._chipBox);
        box.add_child(this._icon);
        this._indicator.add_child(box);
        this._chips = new Map();
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
        this._indicator.menu.connect('open-state-changed', (_menu, open) => {
            if (!this._sampler)
                return;
            this._menuOpen = open;
            if (open && this._openedByPointer()) {
                const chosen = this._chipUnderPointer();
                if (chosen)
                    this._expanded = chosen;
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
        row.thisLabel = new St.Label({
            text: 'this device', opacity: DIM_OPACITY, style_class: 'hostswatch-this',
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.spacer = new St.Widget({x_expand: true});
        row.gauge = new Gauge('hostswatch-mini-gauge', false);
        row.valueLabel = new St.Label({style_class: 'hostswatch-row-value', y_align: Clutter.ActorAlign.CENTER});
        const children = [row.dot, row.nameLabel, row.thisLabel, row.spacer, row.gauge.actor, row.valueLabel];
        for (const child of children)
            row.add_child(child);
        row.onActivate(() => {
            this._expanded = this._expanded === device.id ? null : device.id;
            this._render();
        });
        const details = new Details();
        this._list.addMenuItem(row);
        this._list.addMenuItem(details.item);
        entry = {row, details};
        this._entries.set(device.id, entry);
        return entry;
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

    _renderChips() {
        const devices = this._chipDevices();
        const wanted = new Set(devices.map(d => d.id));
        for (const [id, chip] of this._chips) {
            if (!wanted.has(id)) {
                chip.actor.destroy();
                this._chips.delete(id);
            }
        }
        devices.forEach((device, index) => {
            let chip = this._chips.get(device.id);
            if (!chip) {
                chip = new Chip();
                this._chips.set(device.id, chip);
                this._chipBox.add_child(chip.actor);
            }
            this._chipBox.set_child_at_index(chip.actor, index);
            this._renderChip(chip, device);
        });
        this._chipBox.visible = devices.length > 0;
        this._icon.visible = devices.length === 0;
    }

    _renderChip(chip, device) {
        const {state, memory, level} = this._view(device);
        const name = device.name.length > NAME_MAX_CHARS
            ? `${device.name.slice(0, NAME_MAX_CHARS - 1)}…` : device.name;
        chip.name.text = name;
        setLevelClass(chip.actor, level);
        if (memory) {
            chip.gauge.set(memory.percent, level);
            chip.value.text = formatPercent(memory.percent);
        } else {
            chip.gauge.set(0, null);
            chip.value.text = state.error ? '—' : '…';
        }
        chip.actor.opacity = state.stale ? STALE_OPACITY : 255;
    }

    _renderMenu() {
        const devices = this._devices();
        devices.forEach((device, index) => {
            const {row, details} = this._entry(device);
            this._list.moveMenuItem(row, index * 2);
            this._list.moveMenuItem(details.item, index * 2 + 1);
            this._renderRow(row, device);
            this._renderDetails(details, device);
        });
    }

    _renderRow(row, device) {
        const {state, memory, level} = this._view(device);
        row.dot.style_class = `hostswatch-dot ${device.online ? 'hostswatch-online' : 'hostswatch-offline'}`;
        row.nameLabel.text = device.name;
        row.thisLabel.visible = device.local;
        row.valueLabel.remove_style_class_name('hostswatch-row-error');
        row.valueLabel.opacity = 255;
        if (state.error) {
            row.gauge.actor.visible = false;
            row.valueLabel.text = state.error.short;
            row.valueLabel.add_style_class_name('hostswatch-row-error');
        } else if (memory) {
            row.gauge.actor.visible = true;
            row.gauge.set(memory.percent, level);
            row.valueLabel.text = formatUsedSlash(memory.used, memory.total);
        } else {
            row.gauge.actor.visible = false;
            row.valueLabel.text = '…';
        }
        if (this._expanded === device.id)
            row.add_style_class_name('hostswatch-expanded');
        else
            row.remove_style_class_name('hostswatch-expanded');
    }

    _renderDetails(details, device) {
        const expanded = this._expanded === device.id;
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
            details.memory.text.text = `${formatUsedOf(memory.used, memory.total)} · ${formatPercent(memory.percent)}`;
            setLevelClass(details.memory.text, level);
            const swap = swapUsed(sample);
            details.swap.visible = swap !== null;
            if (swap)
                details.swap.text.text = formatUsedOf(swap.used, swap.total);
            details.pressure.text.text = sample.pressure
                ? `${formatPressure(sample.pressure.some)} some · ${formatPressure(sample.pressure.full)} full`
                : 'n/a';
            details.cpu.text.text = this._cpuText(sample, state.rates);
            details.setDisks(sample.filesystems);
            details.io.text.text = sample.disks
                ? `↓ ${formatRate(state.rates?.diskRead)} read · ↑ ${formatRate(state.rates?.diskWrite)} write`
                : 'n/a';
            details.network.text.text = sample.network
                ? `↓ ${formatRate(state.rates?.netRx)} · ↑ ${formatRate(state.rates?.netTx)}`
                : 'n/a';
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

    _cpuText(sample, rates) {
        const parts = [sample.cpu ? formatPercent(rates?.cpu) : 'n/a'];
        if (sample.load)
            parts.push(`load ${sample.load.map(value => value.toFixed(2)).join(' ')}`);
        if (sample.cpuCount)
            parts.push(`${sample.cpuCount} CPUs`);
        return parts.join(' · ');
    }
}
