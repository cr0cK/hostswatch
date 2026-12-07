// Reads this device's top processes from /proc, off the Shell's main thread as far as Gio does:
// the listing and each file read are asynchronous. Pure: the listing, the reads, and the timer
// are injected, so node --test covers it.

import {TopProcesses} from './parse.js';

/** Like `timeout 2 ps`: past it, the reads still pending are cancelled and the section is n/a. */
export const PROCESS_LIMIT_MS = 2000;
export const MAX_CONCURRENT_READS = 16;

/**
 * The `ps` section of a sample of this device: read by readProcessLines when `enabled` (the menu
 * was open when the sample started), and null without reading anything when it was not.
 */
export function readProcessSection(enabled, io) {
    return enabled ? readProcessLines(io) : Promise.resolve(null);
}

/**
 * Reads the top processes: resolves with the lines of the script's `ps` section, '' when no
 * process had a VmRSS, or null when the listing failed or the deadline passed first.
 *
 * Injected:
 * - list(onNames, onEnd): starts the listing of /proc; calls onNames(names) with each batch, then
 *   onEnd(true), or onEnd(false) when it failed;
 * - read(pid, callback): reads /proc/<pid>/status; calls callback(bytes), or callback(null) when
 *   it cannot be read (the process ended);
 * - cancel(): cancels the listing and the reads pending;
 * - setTimer(milliseconds, callback) returns an id, clearTimer(id).
 */
export function readProcessLines({list, read, cancel, setTimer, clearTimer}) {
    return new Promise(resolve => {
        const top = new TopProcesses();
        const queue = [];
        let next = 0;
        let running = 0;
        let listing = true;
        let settled = false;
        const timer = setTimer(PROCESS_LIMIT_MS, () => settle(null));

        function settle(lines) {
            if (settled)
                return;
            settled = true;
            clearTimer(timer);
            if (lines === null)
                cancel();
            resolve(lines);
        }

        function pump() {
            while (!settled && running < MAX_CONCURRENT_READS && next < queue.length) {
                const pid = queue[next++];
                running++;
                read(pid, bytes => {
                    if (settled)
                        return;
                    running--;
                    if (bytes)
                        top.add(pid, bytes);
                    pump();
                });
            }
            if (!settled && !listing && running === 0 && next >= queue.length)
                settle(top.lines().join('\n'));
        }

        list(names => {
            if (settled)
                return;
            // Only the directories of processes: numbers, without a leading zero.
            queue.push(...names.filter(name => /^[1-9]\d*$/.test(name)));
            pump();
        }, ok => {
            if (settled)
                return;
            listing = false;
            if (ok)
                pump();
            else
                settle(null);
        });
    });
}
