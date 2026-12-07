// What a chip of the top bar shows, as plain values, so a render touches the chip's actors only
// when one of them changed. Pure.

import {formatPercent, formatSize} from './format.js';

export const NAME_MAX_CHARS = 12;
export const STALE_OPACITY = 153;
export const PROCESS_NAME_MAX_CHARS = 24;

/** A name of at most NAME_MAX_CHARS characters, ellipsized. */
export function chipName(name) {
    const characters = Array.from(name);
    return characters.length > NAME_MAX_CHARS
        ? `${characters.slice(0, NAME_MAX_CHARS - 1).join('')}…` : name;
}

/**
 * A chip's view: {name, value, level, percent, opacity}, from its device and what the UI shows
 * of it ({state, memory, level}, ignored for a device that is not watchable).
 */
export function chipView(device, {state, memory, level} = {}) {
    const name = chipName(device.name);
    if (!device.watchable)
        return {name, value: device.absent || device.online ? '—' : 'off', level: null, percent: 0, opacity: 255};
    return {
        name,
        value: memory ? formatPercent(memory.percent) : state.error ? '—' : '…',
        level,
        // The gauge to the percent shown: a finer change moves no pixel of a chip.
        percent: memory ? Math.round(memory.percent) : 0,
        opacity: state.stale ? STALE_OPACITY : 255,
    };
}

/** Whether two views show the same: every field equal. */
export function sameView(a, b) {
    if (!a || !b)
        return a === b;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.is(a[key], b[key]));
}

/** A process name of at most PROCESS_NAME_MAX_CHARS characters, ellipsized. */
export function processName(name) {
    const characters = Array.from(name);
    return characters.length > PROCESS_NAME_MAX_CHARS
        ? `${characters.slice(0, PROCESS_NAME_MAX_CHARS - 1).join('')}…` : name;
}

/**
 * What the Processes line of a sample shows: a message (`…` when the sample read none because the
 * menu was closed, `n/a` when its section did not read), or one row per process, {name, pid,
 * size}, the size and the percent of the sample's MemTotal in one text.
 */
export function processRows(sample) {
    if (sample.processesSkipped)
        return '…';
    if (!sample.processes)
        return 'n/a';
    return sample.processes.map(({name, pid, rss}) => ({
        name: processName(name),
        pid: String(pid),
        size: `${formatSize(rss)} · ${formatPercent(rss / sample.memory.total * 100)}`,
    }));
}
