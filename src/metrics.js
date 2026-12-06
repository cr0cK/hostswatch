// Rates between two samples of one device, and the derived values the UI shows. Pure.

/** The memory used, in bytes and percent, from a parsed sample. */
export function memoryUsed(sample) {
    const {total, available} = sample.memory;
    const used = total - available;
    return {used, total, percent: used / total * 100};
}

/** The swap used and total, or null when the device has no swap. */
export function swapUsed(sample) {
    const {swapTotal, swapFree} = sample.memory;
    if (!(swapTotal > 0))
        return null;
    return {used: Math.max(0, swapTotal - swapFree), total: swapTotal};
}

export const MAX_RATE_SECONDS = 120;

function sumDeltas(previous, current, keys, seconds) {
    if (!previous || !current)
        return null;
    const totals = Object.fromEntries(keys.map(key => [key, 0]));
    let any = false;
    for (const [name, now] of Object.entries(current)) {
        const before = previous[name];
        if (!before)
            continue;
        if (keys.some(key => now[key] < before[key]))
            continue;
        any = true;
        for (const key of keys)
            totals[key] += now[key] - before[key];
    }
    if (!any)
        return null;
    return Object.fromEntries(keys.map(key => [key, totals[key] / seconds]));
}

function cpuUsage(previous, current) {
    if (!previous || !current)
        return null;
    let total = 0;
    let idle = 0;
    for (const [name, now] of Object.entries(current)) {
        const delta = Math.max(0, now - (previous[name] ?? 0));
        total += delta;
        if (name === 'idle' || name === 'iowait')
            idle += delta;
    }
    if (!(total > 0))
        return null;
    return Math.min(100, Math.max(0, (1 - idle / total) * 100));
}

/**
 * The rates between two consecutive successful samples of a device: CPU usage in percent, disk
 * read and write and network receive and transmit in bytes per second. Every field is null when
 * it cannot be computed; all are null when the device rebooted (another boot id) or the elapsed
 * time is not above zero or over MAX_RATE_SECONDS, or when there is no previous sample.
 */
export function computeRates(previous, current) {
    const none = {cpu: null, diskRead: null, diskWrite: null, netRx: null, netTx: null};
    if (!previous || !current)
        return none;
    if (previous.bootId !== current.bootId)
        return none;
    if (!Number.isFinite(previous.uptime) || !Number.isFinite(current.uptime))
        return none;
    const seconds = current.uptime - previous.uptime;
    // Over a long gap (the menu stayed closed, the device slept) an average is not a current rate.
    if (!(seconds > 0) || seconds > MAX_RATE_SECONDS)
        return none;
    const disk = sumDeltas(previous.disks, current.disks, ['read', 'written'], seconds);
    const net = sumDeltas(previous.network, current.network, ['rx', 'tx'], seconds);
    return {
        cpu: cpuUsage(previous.cpu, current.cpu),
        diskRead: disk?.read ?? null,
        diskWrite: disk?.written ?? null,
        netRx: net?.rx ?? null,
        netTx: net?.tx ?? null,
    };
}
