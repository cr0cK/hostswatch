// Parses the output of the collection script (see COLLECT_SCRIPT) into a sample. Pure: no GNOME
// import, so node --test covers it.

/**
 * The collection script, run as `sh -c <script>` on this device and through `exec sh -c` over
 * SSH on the others. It holds no single quote, so the SSH wrapper can quote it as a whole.
 */
export const COLLECT_SCRIPT = [
    'export LC_ALL=C',
    'for f in uptime stat meminfo loadavg pressure/memory diskstats net/dev; do',
    '  echo "@@$f"; cat /proc/$f 2>/dev/null',
    'done',
    'echo @@boot_id; cat /proc/sys/kernel/random/boot_id 2>/dev/null',
    'echo @@df; timeout 3 df -klPT -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null',
    'echo @@end',
].join('\n');

const WHOLE_DISK = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;
const VIRTUAL_INTERFACE = /^(lo$|veth|docker|br-|virbr|cni|flannel|tailscale)/;
const MAX_FILESYSTEMS = 6;
const CPU_FIELDS = ['user', 'nice', 'system', 'idle', 'iowait', 'irq', 'softirq', 'steal'];

function splitSections(text) {
    const sections = new Map();
    let current = null;
    for (const line of text.split('\n')) {
        if (line.startsWith('@@')) {
            current = line.slice(2).trim();
            sections.set(current, []);
        } else if (current !== null) {
            sections.get(current).push(line);
        }
    }
    return sections;
}

function finite(value) {
    return Number.isFinite(value) ? value : null;
}

function parseUptime(lines) {
    const token = (lines[0] ?? '').trim().split(/\s+/)[0];
    return token ? finite(Number(token)) : null;
}

function parseStat(lines) {
    let cpu = null;
    let cpuCount = 0;
    for (const line of lines) {
        const fields = line.trim().split(/\s+/);
        if (fields[0] === 'cpu') {
            const values = fields.slice(1, 1 + CPU_FIELDS.length).map(Number);
            if (values.length >= 4 && values.every(Number.isFinite)) {
                cpu = {};
                CPU_FIELDS.forEach((name, i) => (cpu[name] = values[i] ?? 0));
            }
        } else if (/^cpu\d+$/.test(fields[0])) {
            cpuCount++;
        }
    }
    return {cpu, cpuCount: cpuCount || null};
}

function parseMeminfo(lines) {
    const values = {};
    for (const line of lines) {
        const match = /^(\w+):\s+(\d+)(?:\s+kB)?\s*$/.exec(line.trim());
        if (match)
            values[match[1]] = Number(match[2]) * 1024;
    }
    if (!(values.MemTotal > 0) || !Number.isFinite(values.MemAvailable))
        return null;
    return {
        total: values.MemTotal,
        available: Math.min(values.MemAvailable, values.MemTotal),
        swapTotal: values.SwapTotal ?? 0,
        swapFree: values.SwapFree ?? 0,
    };
}

function parseLoad(lines) {
    const fields = (lines[0] ?? '').trim().split(/\s+/).slice(0, 3).map(Number);
    return fields.length === 3 && fields.every(Number.isFinite) ? fields : null;
}

function parsePressure(lines) {
    const result = {};
    for (const line of lines) {
        const match = /^(some|full)\s.*\bavg10=([\d.]+)/.exec(line.trim());
        if (match)
            result[match[1]] = Number(match[2]);
    }
    return Number.isFinite(result.some) ? {some: result.some, full: result.full ?? null} : null;
}

function parseDiskstats(lines) {
    const disks = {};
    for (const line of lines) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 10 || !WHOLE_DISK.test(fields[2]))
            continue;
        const read = Number(fields[5]);
        const written = Number(fields[9]);
        if (Number.isFinite(read) && Number.isFinite(written))
            disks[fields[2]] = {read: read * 512, written: written * 512};
    }
    return Object.keys(disks).length ? disks : null;
}

function parseNetDev(lines) {
    const interfaces = {};
    for (const line of lines) {
        const match = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
        if (!match || VIRTUAL_INTERFACE.test(match[1]))
            continue;
        const fields = match[2].trim().split(/\s+/).map(Number);
        if (fields.length >= 9 && Number.isFinite(fields[0]) && Number.isFinite(fields[8]))
            interfaces[match[1]] = {rx: fields[0], tx: fields[8]};
    }
    return Object.keys(interfaces).length ? interfaces : null;
}

function parseDf(lines) {
    // df -klPT: Filesystem, Type, 1024-blocks, Used, Available, Capacity, Mounted on.
    const byDevice = new Map();
    for (const line of lines) {
        // A mount point can hold spaces, even several in a row: everything after the sixth field.
        const match = /^(\S+)\s+(\S+)\s+(\d+)\s+(\d+)\s+\d+\s+\S+\s+(.+)$/.exec(line.trim());
        if (!match || match[2] === 'fuse' || match[2].startsWith('fuse.'))
            continue;
        const fields = [match[1]];
        const size = Number(match[3]);
        const used = Number(match[4]);
        const mount = match[5];
        if (!Number.isFinite(size) || !Number.isFinite(used) || !mount.startsWith('/'))
            continue;
        const known = byDevice.get(fields[0]);
        if (!known || mount.length < known.mount.length ||
            (mount.length === known.mount.length && mount < known.mount))
            byDevice.set(fields[0], {mount, size: size * 1024, used: used * 1024});
    }
    if (!byDevice.size)
        return null;
    return [...byDevice.values()]
        .sort((a, b) => (a.mount < b.mount ? -1 : a.mount > b.mount ? 1 : 0))
        .slice(0, MAX_FILESYSTEMS);
}

/**
 * Parses the script's output. Returns null when the output is not a sample: no `@@end` marker,
 * or no `meminfo` with MemTotal and MemAvailable. Every other part is null when its section is
 * empty or unparsable.
 */
export function parseSample(text) {
    if (typeof text !== 'string')
        return null;
    const sections = splitSections(text);
    if (!sections.has('end'))
        return null;
    const memory = parseMeminfo(sections.get('meminfo') ?? []);
    if (!memory)
        return null;
    const {cpu, cpuCount} = parseStat(sections.get('stat') ?? []);
    return {
        uptime: parseUptime(sections.get('uptime') ?? []),
        bootId: (sections.get('boot_id') ?? [])[0]?.trim() || null,
        memory,
        cpu,
        cpuCount,
        load: parseLoad(sections.get('loadavg') ?? []),
        pressure: parsePressure(sections.get('pressure/memory') ?? []),
        disks: parseDiskstats(sections.get('diskstats') ?? []),
        network: parseNetDev(sections.get('net/dev') ?? []),
        filesystems: parseDf(sections.get('df') ?? []),
    };
}
