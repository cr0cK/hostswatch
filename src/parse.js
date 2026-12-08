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
    'echo @@df; timeout -k 1 3 df -klPT -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null',
    'echo @@ps; p=$(timeout -k 1 2 ps -eo rss=,pid=,comm= 2>/dev/null) && { printf "%s\\n" "$p" | grep -qv "^ *[0-9][0-9]*  *[0-9][0-9]*  *[^ ]"; [ $? -eq 1 ]; } && printf "%s\\n" "$p" | sort -rn | head -n 3 | tr -c "[:print:]\\n" "?"',
    'echo @@end',
].join('\n');

/**
 * The script run over SSH: the collection script in a loop, with a pause of `$1` seconds after
 * each run. Each run ends with its `@@end` line, so the output is a stream of samples, read as
 * they come over one long-lived connection. It starts with an empty line, so a login banner
 * without a final newline cannot join the first `@@uptime` marker. It holds no single quote either.
 */
export const STREAM_SCRIPT = `echo\nwhile :; do\n${COLLECT_SCRIPT}\nsleep "$1" || exit\ndone`;

// Filesystem types `df -l` leaves out, with the ones the collection script excludes (`-x`), FUSE,
// and the pseudo filesystems whose size is zero: the local reader never asks their size.
const NOT_LOCAL_TYPES = new Set([
    'tmpfs', 'devtmpfs', 'squashfs', 'overlay', 'efivarfs',
    'autofs', 'proc', 'subfs', 'debugfs', 'devpts', 'fusectl', 'mqueue', 'rpc_pipefs', 'sysfs',
    'devfs', 'kernfs', 'ignore', 'none',
    'acfs', 'afs', 'coda', 'auristorfs', 'fhgfs', 'gpfs', 'ibrix', 'ocfs2', 'vxfs',
    'nfs', 'nfs4', 'cifs', 'smbfs', 'smb3',
    'cgroup', 'cgroup2', 'securityfs', 'pstore', 'bpf', 'tracefs', 'configfs', 'binfmt_misc',
    'selinuxfs', 'hugetlbfs', 'ramfs', 'nsfs',
]);
const DF_HEADER = 'Filesystem Type 1024-blocks Used Available Capacity Mounted on';

const WHOLE_DISK = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;
const VIRTUAL_INTERFACE = /^(lo$|veth|docker|br-|virbr|cni|flannel|tailscale)/;
const MAX_FILESYSTEMS = 6;
export const MAX_PROCESSES = 3;
// A process line: the resident size in KiB, the process ID, and the command name, which can
// hold spaces. `ps` pads its columns, so any run of spaces separates the fields.
const PROCESS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S.*)$/;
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
 * The `ps` section: the top processes as {rss (bytes), pid, name}, in the section's order, or
 * null when it is empty or any line does not read: a partial list could name the wrong process
 * first.
 */
function parseProcesses(lines) {
    const processes = [];
    for (const line of lines) {
        const match = PROCESS_LINE.exec(line);
        if (!match)
            return null;
        processes.push({rss: Number(match[1]) * 1024, pid: Number(match[2]), name: match[3]});
    }
    return processes.length ? processes.slice(0, MAX_PROCESSES) : null;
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
        processes: parseProcesses(sections.get('ps') ?? []),
    };
}

// /proc/self/mounts writes a space, a tab, a newline, and a backslash as octal escapes.
function unescapeMount(text) {
    return text.replace(/\\([0-7]{3})/g, (_match, octal) => String.fromCharCode(parseInt(octal, 8)));
}

/**
 * The filesystems whose size the local reader asks, from /proc/self/mounts: the local ones of
 * `df -l`, less the types the collection script excludes and FUSE, so a hung network or FUSE
 * mount is never touched. One per device, at its shortest mount point, as parseSample keeps it.
 */
export function localFilesystems(mounts) {
    const byDevice = new Map();
    for (const line of (mounts ?? '').split('\n')) {
        const fields = line.split(' ');
        if (fields.length < 3)
            continue;
        const [device, mount] = fields.slice(0, 2).map(unescapeMount);
        const type = fields[2];
        const remote = device.includes(':') || device.startsWith('//') || device === '-hosts';
        if (remote || NOT_LOCAL_TYPES.has(type) || type === 'fuse' || type.startsWith('fuse.') ||
            !mount.startsWith('/'))
            continue;
        const known = byDevice.get(device);
        if (!known || mount.length < known.mount.length ||
            (mount.length === known.mount.length && mount < known.mount))
            byDevice.set(device, {device, type, mount});
    }
    return [...byDevice.values()];
}

/**
 * The `df -klPT` section for filesystems with their size and used bytes, as the collection
 * script prints it; df leaves out a filesystem of size zero, and so does this.
 */
export function dfSection(filesystems) {
    const rows = filesystems
        .filter(f => f && f.size > 0)
        .map(({device, type, mount, size, used}) => {
            const sizeK = Math.floor(size / 1024);
            const usedK = Math.floor(used / 1024);
            const percent = Math.ceil(usedK * 100 / Math.max(1, sizeK));
            // A newline in a name would cut the row: df shows it as `?`, and so does this.
            const [shownDevice, shownMount] = [device, mount].map(text => text.replace(/\n/g, '?'));
            return `${shownDevice} ${type} ${sizeK} ${usedK} ${Math.max(0, sizeK - usedK)} ${percent}% ${shownMount}`;
        });
    return [DF_HEADER, ...rows].join('\n');
}

const NAME_PREFIX = Array.from('Name:\t', c => c.charCodeAt(0));
const RSS_PREFIX = Array.from('VmRSS:', c => c.charCodeAt(0));

function startsWith(bytes, start, prefix) {
    return prefix.every((byte, i) => bytes[start + i] === byte);
}

/** The largest `ps` lines first: by size, then by the line itself, as `sort -rn` in the C locale. */
function beforeLine(a, b) {
    return a.rss !== b.rss ? b.rss - a.rss : (a.line < b.line ? 1 : a.line > b.line ? -1 : 0);
}

/**
 * The three largest processes of this device, kept while the `status` files of /proc come in,
 * as the lines of the script's `ps` section: `<rss in KiB> <pid> <name>`. Each file costs a few
 * comparisons, and a line is built only for a process that makes the list.
 */
export class TopProcesses {
    constructor() {
        this._top = [];
    }

    /** Adds a process from the bytes of its `status` file; false when it has no VmRSS or Name. */
    add(pid, bytes) {
        // The kernel writes the Name line first, `\n` and `\\` escaped, to the end of its line.
        // Only the two lines that count are read, byte by byte: no string is built for the rest.
        let name;
        let rss;
        for (let start = 0; start < bytes.length && (name === undefined || rss === undefined);) {
            let end = bytes.indexOf(0x0a, start);
            if (end < 0)
                end = bytes.length;
            if (name === undefined && startsWith(bytes, start, NAME_PREFIX)) {
                // Whatever is not printable ASCII (the bytes of a UTF-8 name too) becomes `?`,
                // as `tr` does for `ps`.
                name = '';
                for (let i = start + NAME_PREFIX.length; i < end; i++)
                    name += bytes[i] >= 0x20 && bytes[i] <= 0x7e ? String.fromCharCode(bytes[i]) : '?';
            } else if (rss === undefined && startsWith(bytes, start, RSS_PREFIX)) {
                let value = 0;
                let digits = 0;
                let i = start + RSS_PREFIX.length;
                while (i < end && (bytes[i] === 0x20 || bytes[i] === 0x09))
                    i++;
                for (; i < end && bytes[i] >= 0x30 && bytes[i] <= 0x39; i++, digits++)
                    value = value * 10 + bytes[i] - 0x30;
                if (digits)
                    rss = value;
            }
            start = end + 1;
        }
        if (name === undefined || rss === undefined)
            return false;
        const entry = {rss, line: null};
        const top = this._top;
        const last = top[MAX_PROCESSES - 1];
        if (last && entry.rss < last.rss)
            return true;
        entry.line = `${rss} ${pid} ${name}`;
        top.push(entry);
        top.sort(beforeLine);
        top.length = Math.min(top.length, MAX_PROCESSES);
        return true;
    }

    /** The section's lines, largest first. */
    lines() {
        return this._top.map(entry => entry.line);
    }
}

/**
 * The text the collection script prints, from its sections in order: [name, text] pairs. The
 * local reader builds it, so this device's sample goes through parseSample like the others.
 */
export function sampleText(sections) {
    const lines = [];
    for (const [name, text] of sections) {
        lines.push(`@@${name}`);
        if (text)
            lines.push(text.endsWith('\n') ? text.slice(0, -1) : text);
    }
    lines.push('@@end');
    return `${lines.join('\n')}\n`;
}
