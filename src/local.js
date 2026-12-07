// Reads this device's sample inside the Shell, without starting a process: the /proc files of
// the collection script with asynchronous reads, and the filesystem sizes with asynchronous
// statfs calls, which Gio runs off the main thread. The result is the text the script prints.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {InFlight} from './inflight.js';
import {dfSection, localFilesystems, sampleText} from './parse.js';

// The sections of the collection script, in its order, with the file each one reads.
const SECTIONS = [
    ...['uptime', 'stat', 'meminfo', 'loadavg', 'pressure/memory', 'diskstats', 'net/dev']
        .map(name => [name, `/proc/${name}`]),
    ['boot_id', '/proc/sys/kernel/random/boot_id'],
];
const MOUNTS = '/proc/self/mounts';
// Like the script's `timeout 3 df`: sizes that take longer leave the filesystems out.
const DF_LIMIT_MS = 3000;
// The time limit cannot stop a statfs blocked in a Gio worker thread, by a hung mount: a mount
// whose statfs is still pending is left out of the next samples, so it holds one worker at most.
// Kept by the module, so a disable and enable of the extension does not start a second one.
const STATFS = new InFlight();

/** A file's text, or '' when it cannot be read, as `cat 2>/dev/null` gives. */
function readText(path, cancellable) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file, asyncResult) => {
            try {
                const [, contents] = file.load_contents_finish(asyncResult);
                resolve(new TextDecoder().decode(contents));
            } catch {
                resolve('');
            }
        });
    });
}

/** A filesystem with its size and used bytes, or null when statfs fails. */
function withSize(filesystem, cancellable) {
    return new Promise(resolve => {
        Gio.File.new_for_path(filesystem.mount).query_filesystem_info_async(
            'filesystem::size,filesystem::used', GLib.PRIORITY_DEFAULT, cancellable, (file, asyncResult) => {
                try {
                    const info = file.query_filesystem_info_finish(asyncResult);
                    resolve({
                        ...filesystem,
                        size: info.get_attribute_uint64('filesystem::size'),
                        used: info.get_attribute_uint64('filesystem::used'),
                    });
                } catch {
                    resolve(null);
                }
            });
    });
}

/**
 * Reads this device's samples, one at a time per caller. start() mirrors CommandRunner.start():
 * it returns {result, kill()}, result resolving with {text} or {timedOut: true} at the time
 * limit; a killed read never settles. destroy() kills every read and removes its timers.
 */
export class LocalReader {
    constructor() {
        this._reads = new Set();
    }

    start(timeoutSeconds) {
        const read = {cancellable: new Gio.Cancellable(), timers: new Set()};
        this._reads.add(read);
        const result = new Promise(resolve => {
            const finish = reply => {
                if (this._end(read))
                    resolve(reply);
            };
            this._after(read, timeoutSeconds * 1000, () => finish({timedOut: true}));
            this._read(read).then(text => finish({text}));
        });
        return {result, kill: () => this._end(read)};
    }

    async _read(read) {
        const {cancellable} = read;
        const [texts, mounts] = await Promise.all([
            Promise.all(SECTIONS.map(([, path]) => readText(path, cancellable))),
            readText(MOUNTS, cancellable),
        ]);
        const sizes = Promise.all(localFilesystems(mounts)
            .map(f => STATFS.run(f.mount, () => withSize(f, cancellable)))
            .filter(Boolean));
        const filesystems = await new Promise(resolve => {
            this._after(read, DF_LIMIT_MS, () => resolve([]));
            sizes.then(resolve);
        });
        const sections = SECTIONS.map(([name], i) => [name, texts[i]]);
        return sampleText([...sections, ['df', dfSection(filesystems)]]);
    }

    // Runs a callback after a delay, unless the read ends first.
    _after(read, milliseconds, callback) {
        if (!this._reads.has(read))
            return;
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
            read.timers.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        read.timers.add(id);
    }

    // Ends a read: cancels its I/O and removes its timers. False when it had ended already.
    _end(read) {
        if (!this._reads.delete(read))
            return false;
        read.cancellable.cancel();
        for (const id of read.timers)
            GLib.Source.remove(id);
        read.timers.clear();
        return true;
    }

    destroy() {
        for (const read of [...this._reads])
            this._end(read);
    }
}
