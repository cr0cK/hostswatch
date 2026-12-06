import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {COLLECT_SCRIPT, parseSample} from '../src/parse.js';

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
