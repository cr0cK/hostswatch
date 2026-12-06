import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {normalizePins} from './devices.js';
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
