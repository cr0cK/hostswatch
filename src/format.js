// Text formatting of sizes, rates, percents, and relative times. Pure.

const BINARY_UNITS = [['TiB', 1024 ** 4], ['GiB', 1024 ** 3], ['MiB', 1024 ** 2]];
const RATE_UNITS = [['GB/s', 1e9], ['MB/s', 1e6], ['kB/s', 1e3]];

function decimals(value) {
    return value < 100 ? value.toFixed(1) : String(Math.round(value));
}

/**
 * The binary unit a size is shown in: GiB, MiB under 1 GiB, TiB from 1024 GiB. Sizes shown side
 * by side (used of total) take the unit of the larger one, so they read alike.
 */
export function sizeUnit(bytes) {
    for (const [unit, factor] of BINARY_UNITS) {
        if (bytes >= factor)
            return [unit, factor];
    }
    return BINARY_UNITS[BINARY_UNITS.length - 1];
}

/** A size in bytes, such as `41.2 GiB`, or a bare number in the unit given by sizeUnit. */
export function formatSize(bytes, unit = sizeUnit(bytes)) {
    return `${decimals(bytes / unit[1])} ${unit[0]}`;
}

function bare(bytes, unit) {
    return decimals(bytes / unit[1]);
}

/** `41.2 / 62.0 GiB`, the used and total in the total's unit. */
export function formatUsedSlash(used, total) {
    const unit = sizeUnit(total);
    return `${bare(used, unit)} / ${formatSize(total, unit)}`;
}

/** `41.2 of 62.0 GiB`, the used and total in the total's unit. */
export function formatUsedOf(used, total) {
    const unit = sizeUnit(total);
    return `${bare(used, unit)} of ${formatSize(total, unit)}`;
}

/** A rate in bytes per second, decimal: `B/s`, `kB/s`, `MB/s`, `GB/s`; `…` when unknown. */
export function formatRate(bytesPerSecond) {
    if (!Number.isFinite(bytesPerSecond))
        return '…';
    for (const [unit, factor] of RATE_UNITS) {
        if (bytesPerSecond >= factor) {
            const value = bytesPerSecond / factor;
            return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
        }
    }
    return `${bytesPerSecond < 10 ? bytesPerSecond.toFixed(1) : Math.round(bytesPerSecond)} B/s`;
}

/** A percent without decimals, such as `66%`; `…` when unknown. */
export function formatPercent(value) {
    return Number.isFinite(value) ? `${Math.round(value)}%` : '…';
}

/** A pressure percent with one decimal, such as `0.4%`. */
export function formatPressure(value) {
    return Number.isFinite(value) ? `${value.toFixed(1)}%` : 'n/a';
}

/**
 * A relative time from a number of seconds: `now` under 60, then `N min`, `N h`, `N d`, floored;
 * `unknown` when negative or missing.
 */
export function relativeTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0)
        return 'unknown';
    if (seconds < 60)
        return 'now';
    if (seconds < 3600)
        return `${Math.floor(seconds / 60)} min`;
    if (seconds < 86400)
        return `${Math.floor(seconds / 3600)} h`;
    return `${Math.floor(seconds / 86400)} d`;
}

/**
 * Pango markup of a details value with its numbers in bold, so they stand out from the words and
 * units around them.
 */
export function boldNumbers(text) {
    const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return escaped.replace(/\d+(?:\.\d+)?%?/g, '<b>$&</b>');
}
