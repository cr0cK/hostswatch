// The memory level of a device: normal, warning, or critical. Pure.

export const LEVELS = ['normal', 'warning', 'critical'];

function levelOf(value, warning, critical) {
    if (!Number.isFinite(value))
        return 'normal';
    if (value >= critical)
        return 'critical';
    return value >= warning ? 'warning' : 'normal';
}

/**
 * The higher of the memory used level and the pressure level. `memoryPercent` is the memory used
 * percent; `pressureSome` the `some avg10` of the memory pressure, or null when unknown.
 * `thresholds` holds memoryWarning, memoryCritical, pressureWarning, and pressureCritical.
 * Returns null when there is no memory value.
 */
export function memoryLevel(memoryPercent, pressureSome, thresholds) {
    if (!Number.isFinite(memoryPercent))
        return null;
    const memory = levelOf(memoryPercent, thresholds.memoryWarning, thresholds.memoryCritical);
    const pressure = levelOf(pressureSome, thresholds.pressureWarning, thresholds.pressureCritical);
    return LEVELS[Math.max(LEVELS.indexOf(memory), LEVELS.indexOf(pressure))];
}
