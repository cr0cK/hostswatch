import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {addSshDevice, MAX_SSH_DEVICES, normalizePins, normalizeSshDevices} from './devices.js';
import {automaticTerminal, chooseTerminal, terminalHint} from './terminal.js';
import {terminalEnvironment} from './terminal-env.js';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

/** A spin row bound to an integer key, with its range. */
function spinRow(settings, key, title, subtitle, lower, upper) {
    const row = new Adw.SpinRow({
        title,
        subtitle,
        adjustment: new Gtk.Adjustment({lower, upper, step_increment: 1, page_increment: 5}),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

/**
 * Keeps a critical threshold above its warning: the critical spin's lower bound is the warning
 * plus one, and a critical at or below the warning is raised to it.
 */
function pairThresholds(settings, warningKey, criticalRow, criticalKey) {
    const sync = () => {
        const floor = settings.get_int(warningKey) + 1;
        criticalRow.adjustment.lower = floor;
        if (settings.get_int(criticalKey) < floor)
            settings.set_int(criticalKey, floor);
    };
    const id = settings.connect(`changed::${warningKey}`, sync);
    criticalRow.connect('destroy', () => settings.disconnect(id));
    sync();
}

/**
 * The pinned devices, one row each with an Unpin button, rebuilt whenever the pins change, from
 * the menu or from here.
 */
function pinnedGroup(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Pinned devices',
        description: 'The top bar shows them after this device, in this order.',
    });
    let rows = [];
    const build = () => {
        rows.forEach(row => group.remove(row));
        const pins = normalizePins(settings.get_value('pinned-devices').deepUnpack());
        rows = pins.map(([id, name]) => {
            const row = new Adw.ActionRow({title: name, use_markup: false});
            const unpin = new Gtk.Button({label: 'Unpin', valign: Gtk.Align.CENTER});
            unpin.connect('clicked', () => {
                const current = normalizePins(settings.get_value('pinned-devices').deepUnpack());
                settings.set_value('pinned-devices',
                    new GLib.Variant('a(ss)', current.filter(([pinned]) => pinned !== id)));
            });
            row.add_suffix(unpin);
            return row;
        });
        if (!rows.length)
            rows = [new Adw.ActionRow({title: 'No device pinned. Pin one from the menu.'})];
        rows.forEach(row => group.add(row));
    };
    const id = settings.connect('changed::pinned-devices', build);
    group.connect('destroy', () => settings.disconnect(id));
    build();
    return group;
}

// The line under the entry of the SSH devices group, by what stops a name.
const SSH_ENTRY_MESSAGES = {
    invalid: 'Letters, digits, - and . only. Put a user or a port in ~/.ssh/config.',
    duplicate: 'Already in the list.',
    full: `At most ${MAX_SSH_DEVICES} devices.`,
};

/**
 * The SSH devices: one row each with a Remove button, the entry that adds one, and the line that
 * says why a name was not added. The group only writes `ssh-devices`: the extension reacts to it.
 * It is rebuilt whenever the key changes, from here or elsewhere.
 */
function sshGroup(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'SSH devices',
        // The description is markup: the angle brackets of the text are escaped.
        description: GLib.markup_escape_text(
            'Devices reached with ssh <name>, outside Tailscale. The path to each one comes from your ~/.ssh/config.',
            -1),
    });
    // One list holding the device rows, the entry, and the line, so the device rows come and go
    // before the entry, which stays where it is and keeps the focus.
    const list = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE});
    list.add_css_class('boxed-list');
    group.add(list);
    const entry = new Adw.EntryRow({title: 'Add a device', show_apply_button: true});
    // A row of the list, so the line sits in its card under the entry.
    const message = new Adw.ActionRow({title_lines: 0, use_markup: false, visible: false});
    message.add_css_class('error');
    list.append(entry);
    list.append(message);
    let rows = [];
    // Why the last submission added nothing; cleared by the next edit of the text.
    let notice = null;
    const names = () => normalizeSshDevices(settings.get_strv('ssh-devices'));
    // The entry and the line, which follow the number of devices and the last submission.
    const refresh = () => {
        const full = names().length >= MAX_SSH_DEVICES;
        // A full list says so, and clears the line of the last submission.
        if (full)
            notice = null;
        entry.sensitive = !full;
        const text = full ? SSH_ENTRY_MESSAGES.full : notice && SSH_ENTRY_MESSAGES[notice];
        message.visible = !!text;
        message.title = text || '';
    };
    const build = () => {
        rows.forEach(row => list.remove(row));
        rows = names().map((name, index) => {
            const row = new Adw.ActionRow({title: name, use_markup: false});
            const remove = new Gtk.Button({label: 'Remove', valign: Gtk.Align.CENTER});
            remove.connect('clicked', () => settings.set_strv('ssh-devices', names().filter(n => n !== name)));
            row.add_suffix(remove);
            list.insert(row, index);
            return row;
        });
        refresh();
    };
    // <Enter> emits `apply` while the apply button shows, and `entry-activated` otherwise.
    const submit = () => {
        const result = addSshDevice(settings.get_strv('ssh-devices'), entry.text);
        if (result.ignored)
            return;
        notice = result.error ?? null;
        // A key that cannot be written keeps the text, so nothing the user typed is lost.
        if (result.names && settings.set_strv('ssh-devices', result.names))
            entry.text = '';
        refresh();
    };
    entry.connect('apply', submit);
    entry.connect('entry-activated', submit);
    entry.connect('changed', () => {
        if (notice === null)
            return;
        notice = null;
        refresh();
    });
    const id = settings.connect('changed::ssh-devices', build);
    group.connect('destroy', () => settings.disconnect(id));
    build();
    return group;
}

/**
 * The Terminal command entry: its placeholder names the terminal the empty field means, and the
 * line under it says what runs, or why the command counts as no terminal. The choice comes from
 * this process's own environment, which is the Shell's: both start from the session's.
 */
function terminalGroup(settings) {
    const group = new Adw.PreferencesGroup({title: 'Terminal'});
    const row = new Adw.ActionRow({title: 'Terminal command', use_markup: false, subtitle_lines: 0});
    const entry = new Gtk.Entry({valign: Gtk.Align.CENTER, width_chars: 24, hexpand: true});
    row.add_suffix(entry);
    row.activatable_widget = entry;
    group.add(row);
    const environment = terminalEnvironment();
    const refresh = () => {
        const command = settings.get_string('terminal-command');
        const hint = terminalHint(chooseTerminal(command, environment), automaticTerminal(environment));
        entry.placeholder_text = hint.placeholder;
        row.subtitle = hint.description;
        // Only a command that is set can be wrong: an empty field is the automatic choice.
        if (hint.invalid && command !== '')
            entry.add_css_class('error');
        else
            entry.remove_css_class('error');
    };
    settings.bind('terminal-command', entry, 'text', Gio.SettingsBindFlags.DEFAULT);
    const id = settings.connect('changed::terminal-command', refresh);
    group.connect('destroy', () => settings.disconnect(id));
    refresh();
    return group;
}

export default class HostswatchPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        const topBar = new Adw.PreferencesGroup({title: 'Top bar'});
        const showThis = new Adw.SwitchRow({
            title: 'Show this device',
            subtitle: 'A chip for this device, before the pinned ones.',
        });
        settings.bind('show-this-device', showThis, 'active', Gio.SettingsBindFlags.DEFAULT);
        topBar.add(showThis);
        page.add(topBar);

        const sampling = new Adw.PreferencesGroup({title: 'Sampling'});
        sampling.add(spinRow(settings, 'refresh-interval', 'Refresh interval',
            'Seconds between two samples of a device.', 2, 60));
        page.add(sampling);

        const thresholds = new Adw.PreferencesGroup({
            title: 'Thresholds',
            description: 'A device turns amber at a warning and red at a critical value.',
        });
        thresholds.add(spinRow(settings, 'memory-warning', 'Memory warning', 'Memory used, in percent.', 50, 99));
        const memoryCritical = spinRow(settings, 'memory-critical', 'Memory critical',
            'Memory used, in percent.', 51, 100);
        thresholds.add(memoryCritical);
        thresholds.add(spinRow(settings, 'pressure-warning', 'Pressure warning',
            'Memory pressure over the last 10 seconds, in percent.', 1, 99));
        const pressureCritical = spinRow(settings, 'pressure-critical', 'Pressure critical',
            'Memory pressure over the last 10 seconds, in percent.', 2, 100);
        thresholds.add(pressureCritical);
        pairThresholds(settings, 'memory-warning', memoryCritical, 'memory-critical');
        pairThresholds(settings, 'pressure-warning', pressureCritical, 'pressure-critical');
        page.add(thresholds);

        page.add(terminalGroup(settings));

        page.add(sshGroup(settings));

        page.add(pinnedGroup(settings));

        const about = new Adw.PreferencesGroup({title: 'About'});
        about.add(new Adw.ActionRow({
            title: 'Version',
            subtitle: this.metadata['version-name'] ?? 'unknown',
            subtitle_selectable: true,
        }));
        const repository = new Adw.ActionRow({
            title: 'Repository',
            subtitle: this.metadata.url,
            activatable: true,
        });
        repository.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
        repository.connect('activated', () => Gtk.show_uri(window, this.metadata.url, 0));
        about.add(repository);
        page.add(about);

        window.add(page);
    }
}
