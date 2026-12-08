import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
    chipName, chipView, pinActionView, processName, processRows, rowOnline, rowTag, sameView, scrollDelta,
    STALE_OPACITY,
} from '../src/views.js';

const DEVICE = {name: 'nas', watchable: true, online: true};
const state = (fields = {}) => ({error: null, stale: false, ...fields});

test('a chip shows the memory percent, its level, and a gauge to the percent shown', () => {
    const view = chipView(DEVICE, {state: state(), memory: {percent: 41.6}, level: 'normal'});
    assert.deepEqual(view, {name: 'nas', value: '42%', level: 'normal', percent: 42, opacity: 255});
});

test('a chip without values reads … while sampling, — after a failure, dimmed when stale', () => {
    assert.equal(chipView(DEVICE, {state: state(), memory: null, level: null}).value, '…');
    assert.equal(chipView(DEVICE, {state: state({error: {short: 'x'}}), memory: null, level: null}).value, '—');
    const stale = chipView(DEVICE, {state: state({error: {short: 'x'}, stale: true}), memory: {percent: 10}, level: 'normal'});
    assert.equal(stale.value, '10%');
    assert.equal(stale.opacity, STALE_OPACITY);
});

test('a chip of a device that is not watchable reads off or —', () => {
    assert.deepEqual(chipView({name: 'nas', watchable: false, online: false}),
        {name: 'nas', value: 'off', level: null, percent: 0, opacity: 255});
    assert.equal(chipView({name: 'nas', watchable: false, online: true}).value, '—');
    assert.equal(chipView({name: 'gone', watchable: false, online: false, absent: true}).value, '—');
});

test('a long name is ellipsized to 12 characters', () => {
    assert.equal(chipName('build-server-01'), 'build-serve…');
    assert.equal(chipName('twelve-chars'), 'twelve-chars');
});

test('a sample that changes nothing shown gives the same view', () => {
    const view = memory => chipView(DEVICE, {state: state(), memory: {percent: memory}, level: 'normal'});
    assert.ok(sameView(view(41.6), view(42.4)), 'both read 42%');
    assert.ok(!sameView(view(41.6), view(42.6)));
    assert.ok(!sameView(null, view(1)));
    assert.ok(sameView(null, null));
});

const GIB = 1024 ** 3;
const processSample = (fields = {}) => ({
    memory: {total: 32 * GIB},
    processes: [
        {rss: 4.2 * GIB, pid: 4021, name: 'firefox'},
        {rss: 891 * 1024 ** 2, pid: 7, name: 'Web Content'},
        {rss: 3 * 1024 ** 2, pid: 12, name: '<b>x</b>'},
    ],
    ...fields,
});

test('the Processes line gives each process its size and its percent of MemTotal', () => {
    assert.deepEqual(processRows(processSample()), [
        {name: 'firefox', pid: '4021', size: '4.2 GiB · 13%'},
        {name: 'Web Content', pid: '7', size: '891 MiB · 3%'},
        {name: '<b>x</b>', pid: '12', size: '3.0 MiB · 0%'},
    ]);
});

test('the Processes line reads n/a when the section did not read, … when the menu was closed', () => {
    assert.equal(processRows(processSample({processes: null})), 'n/a');
    assert.equal(processRows(processSample({processes: null, processesSkipped: true})), '…');
});

test('a process name past 24 characters is ellipsized, and one of 24 is not', () => {
    assert.equal(processName('a'.repeat(24)), 'a'.repeat(24));
    assert.equal(processName('a'.repeat(25)), `${'a'.repeat(23)}…`);
    assert.equal(Array.from(processName('é'.repeat(30))).length, 24);
});

test('only this device\'s row carries a tag', () => {
    assert.equal(rowTag({local: true, name: 'atlas'}), ' · this device');
    assert.equal(rowTag({local: false, name: 'nas'}), '');
});

test('an SSH device\'s row carries the ssh tag', () => {
    assert.equal(rowTag({local: false, ssh: true, name: 'forge'}), ' · ssh');
});

test('an SSH device\'s dot is green only after a successful sample', () => {
    const ssh = {ssh: true, online: true};
    assert.equal(rowOnline(ssh, {sample: null, error: null}), false, 'before its first sample ends');
    assert.equal(rowOnline(ssh, {sample: {}, error: null}), true);
    assert.equal(rowOnline(ssh, {sample: {}, error: {short: 'timeout'}}), false, 'stale after a failure');
    assert.equal(rowOnline(ssh, {sample: null, error: {short: 'timeout'}}), false);
    assert.equal(rowOnline({ssh: false, online: true}, {sample: null, error: null}), true, 'a tailnet device reads Online');
    assert.equal(rowOnline({ssh: false, online: false}, {sample: {}, error: null}), false);
});

test('an SSH device\'s chip reads like a watchable one: stale after a failure, never off', () => {
    const ssh = {name: 'forge', watchable: true, ssh: true, online: true};
    assert.equal(chipView(ssh, {state: state({error: {short: 'timeout'}}), memory: null, level: null}).value, '—');
    assert.equal(chipView(ssh, {state: state(), memory: null, level: null}).value, '…');
    assert.equal(chipView(ssh, {state: state({stale: true, error: {}}), memory: {percent: 40}, level: 'normal'}).opacity,
        STALE_OPACITY);
});

test('the pin action reads Pin or Unpin, none for this device', () => {
    assert.equal(pinActionView({local: true}, 0, 5), null);
    assert.deepEqual(pinActionView({local: false, pinned: false}, 4, 5), {label: 'Pin to top bar', sensitive: true});
    assert.deepEqual(pinActionView({local: false, pinned: true}, 5, 5), {label: 'Unpin from top bar', sensitive: true});
});

test('with the top bar full, the pin action of an unpinned device is insensitive and says why', () => {
    assert.deepEqual(pinActionView({local: false, pinned: false}, 5, 5),
        {label: 'Top bar full (5 pinned)', sensitive: false});
});

test('the list scrolls only as far as an item needs to show whole', () => {
    assert.equal(scrollDelta(100, 400, 150, 30), 0, 'already inside');
    assert.equal(scrollDelta(100, 400, 50, 30), -50, 'above: align its top');
    assert.equal(scrollDelta(100, 400, 480, 40), 20, 'below: align its bottom');
    assert.equal(scrollDelta(100, 20, 150, 40), 50, 'taller than the view: align its top');
});
