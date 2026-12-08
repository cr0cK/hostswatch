import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {
    COLLECT_SCRIPT, dfSection, localFilesystems, parseSample, sampleText, STREAM_SCRIPT, TopProcesses,
} from '../src/parse.js';

const FIXTURE = readFileSync(new URL('./fixtures/sample.txt', import.meta.url), 'utf8');
const KIB = 1024;

function replaceSection(text, name, body) {
    const lines = text.split('\n');
    const start = lines.indexOf(`@@${name}`);
    let end = start + 1;
    while (end < lines.length && !lines[end].startsWith('@@'))
        end++;
    lines.splice(start + 1, end - start - 1, ...body);
    return lines.join('\n');
}

test('the collection script holds no single quote', () => {
    assert.ok(!COLLECT_SCRIPT.includes("'"));
    assert.match(COLLECT_SCRIPT, /echo @@end$/);
});

test('parses every section of a sample', () => {
    const sample = parseSample(FIXTURE);
    assert.equal(sample.uptime, 86400);
    assert.equal(sample.bootId, '00000000-0000-4000-8000-000000000001');
    assert.deepEqual(sample.memory, {
        total: 33554432 * KIB, available: 16777216 * KIB,
        swapTotal: 8388608 * KIB, swapFree: 6291456 * KIB,
    });
    assert.equal(sample.cpu.user, 1000);
    assert.equal(sample.cpu.idle, 8000);
    assert.equal(sample.cpuCount, 4);
    assert.deepEqual(sample.load, [2.1, 1.85, 1.5]);
    assert.deepEqual(sample.pressure, {some: 12.5, full: 4.25});
    assert.deepEqual(sample.disks, {nvme0n1: {read: 20000 * 512, written: 10000 * 512}});
    assert.deepEqual(sample.network, {eth0: {rx: 100000, tx: 20000}});
});

test('keeps one filesystem per device at its shortest mount point, without FUSE', () => {
    const mounts = parseSample(FIXTURE).filesystems.map(f => f.mount);
    assert.deepEqual(mounts, ['/', '/boot', '/mnt/My Disk']);
    const root = parseSample(FIXTURE).filesystems[0];
    assert.equal(root.size, 998244352 * KIB);
    assert.equal(root.used, 432013312 * KIB);
});

test('keeps at most 6 filesystems, sorted by mount point', () => {
    const rows = ['Filesystem Type 1024-blocks Used Available Capacity Mounted on'];
    for (const n of [9, 3, 7, 1, 5, 2, 8, 4])
        rows.push(`/dev/sd${'abcdefghi'[n - 1]}1 ext4 1000 10 990 1% /data${n}`);
    const sample = parseSample(replaceSection(FIXTURE, 'df', rows));
    assert.deepEqual(sample.filesystems.map(f => f.mount),
        ['/data1', '/data2', '/data3', '/data4', '/data5', '/data7']);
});

test('fails without the end marker or without usable meminfo', () => {
    assert.equal(parseSample(FIXTURE.replace('@@end', '')), null);
    assert.equal(parseSample(replaceSection(FIXTURE, 'meminfo', ['MemTotal: 1000 kB'])), null);
    assert.equal(parseSample(replaceSection(FIXTURE, 'meminfo', [])), null);
    assert.equal(parseSample('not a sample'), null);
    assert.equal(parseSample(undefined), null);
});

test('reads missing optional sections as null', () => {
    let text = FIXTURE;
    for (const name of ['pressure/memory', 'loadavg', 'diskstats', 'net/dev', 'df', 'stat', 'boot_id'])
        text = replaceSection(text, name, []);
    const sample = parseSample(text);
    assert.equal(sample.pressure, null);
    assert.equal(sample.load, null);
    assert.equal(sample.disks, null);
    assert.equal(sample.network, null);
    assert.equal(sample.filesystems, null);
    assert.equal(sample.cpu, null);
    assert.equal(sample.cpuCount, null);
    assert.equal(sample.bootId, null);
});

test('an uptime that is not a number is null', () => {
    assert.equal(parseSample(replaceSection(FIXTURE, 'uptime', ['1oops 2'])).uptime, null);
    assert.equal(parseSample(replaceSection(FIXTURE, 'uptime', [])).uptime, null);
});

test('keeps repeated spaces in a mount point', () => {
    const rows = ['Filesystem Type 1024-blocks Used Available Capacity Mounted on',
        '/dev/sdb1 ext4 1000 10 990 1% /mnt/My  Disk'];
    assert.deepEqual(parseSample(replaceSection(FIXTURE, 'df', rows)).filesystems.map(f => f.mount), ['/mnt/My  Disk']);
});

test('a pressure file with only a some line has no full value', () => {
    const text = replaceSection(FIXTURE, 'pressure/memory', ['some avg10=1.00 avg60=0 avg300=0 total=1']);
    assert.deepEqual(parseSample(text).pressure, {some: 1, full: null});
});

test('caps MemAvailable at MemTotal', () => {
    const text = replaceSection(FIXTURE, 'meminfo', ['MemTotal: 1000 kB', 'MemAvailable: 2000 kB']);
    assert.equal(parseSample(text).memory.available, 1000 * KIB);
});

test('the stream script loops on the collection script, pausing $1 seconds, with no single quote', () => {
    assert.ok(!STREAM_SCRIPT.includes("'"));
    assert.ok(STREAM_SCRIPT.startsWith('echo\nwhile :; do\n'));
    assert.ok(STREAM_SCRIPT.includes(COLLECT_SCRIPT));
    assert.match(STREAM_SCRIPT, /sleep "\$1" \|\| exit\ndone$/);
});

/** The fixture's sections, as [name, text] pairs, without @@end. */
function sections(text) {
    const out = [];
    for (const line of text.split('\n')) {
        if (line.startsWith('@@'))
            out.push([line.slice(2), '']);
        else if (out.length)
            out[out.length - 1][1] += `${line}\n`;
    }
    return out.filter(([name]) => name !== 'end');
}

test('the text built from sections parses as the script output does', () => {
    assert.deepEqual(parseSample(sampleText(sections(FIXTURE))), parseSample(FIXTURE));
    assert.equal(sampleText([['uptime', '1.00 2.00'], ['boot_id', '']]), '@@uptime\n1.00 2.00\n@@boot_id\n@@end\n');
});

const MOUNTS = [
    '/dev/nvme0n1p3 / btrfs rw,relatime 0 0',
    'proc /proc proc rw 0 0',
    'tmpfs /tmp tmpfs rw 0 0',
    'cgroup2 /sys/fs/cgroup cgroup2 rw 0 0',
    '/dev/nvme0n1p3 /home btrfs rw 0 0',
    '/dev/nvme0n1p2 /boot ext4 rw 0 0',
    '/dev/nvme0n1p1 /boot/efi vfat rw 0 0',
    'portal /run/user/1000/doc fuse.portal rw 0 0',
    'server:/export /mnt/nfs nfs4 rw 0 0',
    '//server/share /mnt/smb cifs rw 0 0',
    '/dev/sdb1 /mnt/My\\040Disk ext4 rw 0 0',
    '/dev/loop0 /snap/core squashfs ro 0 0',
    '',
].join('\n');

test('the local filesystems are those of df -l, one per device at its shortest mount', () => {
    assert.deepEqual(localFilesystems(MOUNTS), [
        {device: '/dev/nvme0n1p3', type: 'btrfs', mount: '/'},
        {device: '/dev/nvme0n1p2', type: 'ext4', mount: '/boot'},
        {device: '/dev/nvme0n1p1', type: 'vfat', mount: '/boot/efi'},
        {device: '/dev/sdb1', type: 'ext4', mount: '/mnt/My Disk'},
    ]);
    assert.deepEqual(localFilesystems(''), []);
});

test('the df section of the local filesystems parses like df output', () => {
    const GIB = 1024 ** 3;
    const text = dfSection([
        {device: '/dev/nvme0n1p3', type: 'btrfs', mount: '/', size: 952 * GIB, used: 412 * GIB},
        {device: '/dev/sdb1', type: 'ext4', mount: '/mnt/My Disk', size: 10 * GIB, used: 5 * GIB},
        {device: 'none', type: 'zero', mount: '/zero', size: 0, used: 0},
        null,
    ]);
    const sample = parseSample(sampleText([['meminfo', 'MemTotal: 1 kB\nMemAvailable: 1 kB\n'], ['df', text]]));
    assert.deepEqual(sample.filesystems, [
        {mount: '/', size: 952 * GIB, used: 412 * GIB},
        {mount: '/mnt/My Disk', size: 10 * GIB, used: 5 * GIB},
    ]);
    assert.equal(parseSample(sampleText([['meminfo', 'MemTotal: 1 kB\nMemAvailable: 1 kB'], ['df', dfSection([])]]))
        .filesystems, null);
});

test('a newline in a mount name shows as ? and keeps the rest of the name, as df does', () => {
    const text = dfSection([{device: '/dev/sdb1', type: 'ext4', mount: '/mnt/Media\nArchive', size: 2048, used: 1024}]);
    const sample = parseSample(sampleText([['meminfo', 'MemTotal: 1 kB\nMemAvailable: 1 kB\n'], ['df', text]]));
    assert.deepEqual(sample.filesystems, [{mount: '/mnt/Media?Archive', size: 2048, used: 1024}]);
});

test('the collection script ends with a ps section bounded by timeout, under the C locale', () => {
    assert.match(COLLECT_SCRIPT, /^export LC_ALL=C$/m);
    assert.match(COLLECT_SCRIPT, /echo @@ps; p=\$\(timeout -k 1 2 ps -eo rss=,pid=,comm= 2>\/dev\/null\) && \{ printf "%s\\n" "\$p" \| grep -qv "\^ \*\[0-9\]\[0-9\]\* {2}\*\[0-9\]\[0-9\]\* {2}\*\[\^ \]"; \[ \$\? -eq 1 \]; \} && /);
    assert.match(COLLECT_SCRIPT, /echo @@df; timeout -k 1 3 df -klPT /);
    assert.ok(COLLECT_SCRIPT.indexOf('@@df') < COLLECT_SCRIPT.indexOf('@@ps'));
    assert.ok(COLLECT_SCRIPT.indexOf('@@ps') < COLLECT_SCRIPT.indexOf('@@end'));
    assert.ok(STREAM_SCRIPT.includes(COLLECT_SCRIPT));
});

test('a ps section of 3 lines reads as 3 processes, in order, with their size in bytes', () => {
    const {processes} = parseSample(FIXTURE);
    assert.deepEqual(processes, [
        {rss: 4403200 * KIB, pid: 4021, name: 'firefox'},
        {rss: 2411520 * KIB, pid: 4388, name: 'Web Content'},
        {rss: 913408 * KIB, pid: 1873, name: 'gnome-shell'},
    ]);
});

test('a process name keeps its spaces and a leading column padding is ignored', () => {
    const text = replaceSection(FIXTURE, 'ps', ['      12 3 a  b c', '1 2 x']);
    assert.deepEqual(parseSample(text).processes, [
        {rss: 12 * KIB, pid: 3, name: 'a  b c'},
        {rss: 1 * KIB, pid: 2, name: 'x'},
    ]);
});

test('a ps line that does not read makes the whole section n/a', () => {
    for (const bad of ['12.3m 10 x', '100 abc x', '100 10', 'nonsense', '', '100 10 ']) {
        const text = replaceSection(FIXTURE, 'ps', ['500 1 first', bad]);
        const sample = parseSample(text);
        assert.equal(sample.processes, null, `line ${JSON.stringify(bad)}`);
        assert.equal(sample.memory.total, 33554432 * KIB, 'the sample itself still reads');
    }
});

test('an empty or missing ps section reads as n/a, and never fails the sample', () => {
    assert.equal(parseSample(replaceSection(FIXTURE, 'ps', [])).processes, null);
    const missing = FIXTURE.replace(/@@ps\n(?:.*\n)*?(?=@@end)/, '');
    assert.ok(!missing.includes('@@ps'));
    const sample = parseSample(missing);
    assert.equal(sample.processes, null);
    assert.ok(sample.memory);
});

test('a section with more than 3 lines keeps the first 3', () => {
    const lines = ['9 1 a', '8 2 b', '7 3 c', '6 4 d'];
    assert.equal(parseSample(replaceSection(FIXTURE, 'ps', lines)).processes.length, 3);
});

const status = (name, rss, extra = '') => new TextEncoder().encode(
    `Name:\t${name}\nUmask:\t0022\nState:\tS (sleeping)\nPid:\t1\n${rss === null ? '' : `VmRSS:\t${rss} kB\n`}${extra}Threads:\t1\n`);

test('the lines built from status files are the three largest, in the order of the script', () => {
    const top = new TopProcesses();
    top.add(10, status('small', 100));
    top.add(11, status('big', 9000));
    top.add(12, status('mid', 500));
    top.add(13, status('tiny', 5));
    top.add(14, status('second', 7000));
    assert.deepEqual(top.lines(), ['9000 11 big', '7000 14 second', '500 12 mid']);
});

test('equal sizes order as sort -rn does: by the whole line, descending', () => {
    const top = new TopProcesses();
    top.add(5, status('a', 10));
    top.add(40, status('b', 10));
    top.add(6, status('c', 10));
    top.add(7, status('d', 9));
    assert.deepEqual(top.lines(), ['10 6 c', '10 5 a', '10 40 b']);
});

test('fewer than 3 processes give fewer lines, and none give none', () => {
    const top = new TopProcesses();
    assert.deepEqual(top.lines(), []);
    top.add(1, status('only', 1));
    assert.deepEqual(top.lines(), ['1 1 only']);
});

test('a status without VmRSS (a kernel thread) or without a Name is left out', () => {
    const top = new TopProcesses();
    assert.equal(top.add(2, status('kthreadd', null)), false);
    assert.equal(top.add(3, new TextEncoder().encode('Pid:\t3\nVmRSS:\t10 kB\n')), false);
    assert.equal(top.add(4, new Uint8Array()), false);
    assert.deepEqual(top.lines(), []);
});

test('a name with spaces is kept, a byte above 127 turns into ?, and the kernel escapes stay as written', () => {
    const top = new TopProcesses();
    top.add(1, status('Web Content', 30));
    // `é` is 2 bytes in UTF-8, and a lone 0xff is invalid UTF-8.
    top.add(2, Uint8Array.from([...new TextEncoder().encode('Name:\tzeta'), 0xc3, 0xa9, 0xff, 0x0a,
        ...new TextEncoder().encode('VmRSS:\t20 kB\n')]));
    top.add(3, status('a\\nb', 10));
    top.add(4, status('c\\\\d', 9));
    assert.deepEqual(top.lines(), ['30 1 Web Content', '20 2 zeta???', '10 3 a\\nb']);
    const more = new TopProcesses();
    more.add(4, status('c\\\\d', 9));
    assert.deepEqual(more.lines(), ['9 4 c\\\\d']);
});

test('control characters in a name turn into ?, so a line never splits', () => {
    const top = new TopProcesses();
    top.add(1, Uint8Array.from([...new TextEncoder().encode('Name:\ta'), 0x0d, 0x09, 0x01, 0x7f, 0x0a,
        ...new TextEncoder().encode('VmRSS:\t5 kB\n')]));
    assert.deepEqual(top.lines(), ['5 1 a????']);
});

test('lines built from status files read back through the section parser', () => {
    const top = new TopProcesses();
    top.add(21, status('Web Content', 4096));
    top.add(22, status('x', 8192));
    const text = replaceSection(FIXTURE, 'ps', top.lines());
    assert.deepEqual(parseSample(text).processes, [
        {rss: 8192 * KIB, pid: 22, name: 'x'},
        {rss: 4096 * KIB, pid: 21, name: 'Web Content'},
    ]);
});
