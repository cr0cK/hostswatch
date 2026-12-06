// What a chip of the top bar shows, as plain values, so a render touches the chip's actors only
// when one of them changed. Pure.

import {formatPercent} from './format.js';

export const NAME_MAX_CHARS = 12;
export const STALE_OPACITY = 153;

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
