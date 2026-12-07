import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {
    COLLECT_SCRIPT, dfSection, localFilesystems, parseSample, sampleText, STREAM_SCRIPT,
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
    assert.ok(STREAM_SCRIPT.startsWith('while :; do\n'));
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
