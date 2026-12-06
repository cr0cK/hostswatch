import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {computeRates, memoryUsed, swapUsed} from '../src/metrics.js';
import {parseSample} from '../src/parse.js';

const FIXTURE = readFileSync(new URL('./fixtures/sample.txt', import.meta.url), 'utf8');

function later(sample, changes) {
    return structuredClone({...sample, ...changes});
}

test('memory used is total minus available', () => {
    const sample = parseSample(FIXTURE);
    const memory = memoryUsed(sample);
    assert.equal(memory.used, 16777216 * 1024);
    assert.equal(memory.percent, 50);
});

test('swap is null without swap', () => {
    const sample = parseSample(FIXTURE);
    assert.deepEqual(swapUsed(sample), {used: 2 * 1024 ** 3, total: 8 * 1024 ** 3});
    sample.memory.swapTotal = 0;
    assert.equal(swapUsed(sample), null);
});

test('one sample gives no rate', () => {
    const rates = computeRates(null, parseSample(FIXTURE));
    assert.deepEqual(rates, {cpu: null, diskRead: null, diskWrite: null, netRx: null, netTx: null});
});

test('two samples give every rate over the device uptime', () => {
    const first = parseSample(FIXTURE);
    const second = later(first, {
        uptime: first.uptime + 10,
        cpu: {...first.cpu, user: first.cpu.user + 300, idle: first.cpu.idle + 700},
        disks: {
            nvme0n1: {read: first.disks.nvme0n1.read + 10000, written: first.disks.nvme0n1.written + 5000},
        },
        network: {eth0: {rx: first.network.eth0.rx + 20000, tx: first.network.eth0.tx + 1000}},
    });
    const rates = computeRates(first, second);
    assert.ok(Math.abs(rates.cpu - 30) < 1e-9);
    assert.equal(rates.diskRead, 1000);
    assert.equal(rates.diskWrite, 500);
    assert.equal(rates.netRx, 2000);
    assert.equal(rates.netTx, 100);
});

test('no rate over a gap longer than two minutes', () => {
    const first = parseSample(FIXTURE);
    assert.equal(computeRates(first, later(first, {uptime: first.uptime + 121})).netRx, null);
    assert.equal(computeRates(first, later(first, {uptime: first.uptime + 120})).netRx, 0);
});

test('a sample without uptime gives no rate', () => {
    const first = parseSample(FIXTURE);
    const later2 = later(first, {uptime: first.uptime + 10});
    assert.equal(computeRates({...first, uptime: null}, later2).netRx, null);
    assert.equal(computeRates(first, {...later2, uptime: null}).cpu, null);
});

test('a reboot or a clock that did not move resets every rate', () => {
    const first = parseSample(FIXTURE);
    const rebooted = later(first, {uptime: first.uptime + 10, bootId: 'another'});
    assert.equal(computeRates(first, rebooted).netRx, null);
    assert.equal(computeRates(first, later(first, {})).cpu, null);
    assert.equal(computeRates(first, later(first, {uptime: first.uptime - 5})).diskRead, null);
});

test('a counter that went down leaves its disk or interface out of the sum', () => {
    const first = parseSample(FIXTURE);
    first.network.wlan0 = {rx: 500, tx: 500};
    const second = later(first, {
        uptime: first.uptime + 1,
        network: {eth0: {rx: 10, tx: 10}, wlan0: {rx: 1500, tx: 700}, new0: {rx: 1e9, tx: 1e9}},
    });
    const rates = computeRates(first, second);
    assert.equal(rates.netRx, 1000);
    assert.equal(rates.netTx, 200);
});

test('only disks present in both samples count; none gives no rate', () => {
    const first = parseSample(FIXTURE);
    const second = later(first, {uptime: first.uptime + 1, disks: {sdz: {read: 1e9, written: 1e9}}});
    assert.equal(computeRates(first, second).diskRead, null);
});

test('a CPU field that went down counts as zero; a total that did not grow gives no usage', () => {
    const first = parseSample(FIXTURE);
    first.cpu.iowait = 50;
    const second = later(first, {uptime: first.uptime + 1});
    second.cpu = {...first.cpu, iowait: 0, user: first.cpu.user + 100};
    assert.equal(computeRates(first, second).cpu, 100);
    const flat = later(first, {uptime: first.uptime + 1});
    assert.equal(computeRates(first, flat).cpu, null);
});
