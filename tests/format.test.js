import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
    boldNumbers,
    formatPercent, formatPressure, formatRate, formatSize, formatUsedOf, formatUsedSlash, relativeTime,
} from '../src/format.js';

const GIB = 1024 ** 3;

test('sizes are binary, one decimal under 100', () => {
    assert.equal(formatSize(41.2 * GIB), '41.2 GiB');
    assert.equal(formatSize(99.94 * GIB), '99.9 GiB');
    assert.equal(formatSize(100 * GIB), '100 GiB');
    assert.equal(formatSize(952.4 * GIB), '952 GiB');
    assert.equal(formatSize(512 * 1024 ** 2), '512 MiB');
    assert.equal(formatSize(1024 * GIB), '1.0 TiB');
    assert.equal(formatSize(12), '0.0 MiB');
});

test('used and total share the total unit', () => {
    assert.equal(formatUsedSlash(41.2 * GIB, 62 * GIB), '41.2 / 62.0 GiB');
    assert.equal(formatUsedOf(0.5 * GIB, 62 * GIB), '0.5 of 62.0 GiB');
    assert.equal(formatUsedOf(412 * GIB, 952 * GIB), '412 of 952 GiB');
});

test('rates are decimal, one decimal under 10', () => {
    assert.equal(formatRate(0), '0.0 B/s');
    assert.equal(formatRate(1.5), '1.5 B/s');
    assert.equal(formatRate(9.94), '9.9 B/s');
    assert.equal(formatRate(10), '10 B/s');
    assert.equal(formatRate(999), '999 B/s');
    assert.equal(formatRate(1000), '1.0 kB/s');
    assert.equal(formatRate(9_950), '9.9 kB/s');
    assert.equal(formatRate(10_000), '10 kB/s');
    assert.equal(formatRate(300_000), '300 kB/s');
    assert.equal(formatRate(1_200_000), '1.2 MB/s');
    assert.equal(formatRate(2.5e9), '2.5 GB/s');
    assert.equal(formatRate(null), '…');
});

test('percents', () => {
    assert.equal(formatPercent(65.6), '66%');
    assert.equal(formatPercent(null), '…');
    assert.equal(formatPressure(0), '0.0%');
    assert.equal(formatPressure(12.34), '12.3%');
    assert.equal(formatPressure(null), 'n/a');
});

test('relative times at every boundary', () => {
    assert.equal(relativeTime(0), 'now');
    assert.equal(relativeTime(59), 'now');
    assert.equal(relativeTime(60), '1 min');
    assert.equal(relativeTime(3599), '59 min');
    assert.equal(relativeTime(3600), '1 h');
    assert.equal(relativeTime(86399), '23 h');
    assert.equal(relativeTime(86400), '1 d');
    assert.equal(relativeTime(-1), 'unknown');
    assert.equal(relativeTime(null), 'unknown');
});

test('boldNumbers bolds each number with its percent sign and escapes markup', () => {
    assert.equal(boldNumbers('41.2 of 62.0 GiB · 66%'), '<b>41.2</b> of <b>62.0</b> GiB · <b>66%</b>');
    assert.equal(boldNumbers('3% · load 1.10 0.91 · 32 CPUs'),
        '<b>3%</b> · load <b>1.10</b> <b>0.91</b> · <b>32</b> CPUs');
    assert.equal(boldNumbers('↓ 0.0 B/s read'), '↓ <b>0.0</b> B/s read');
    assert.equal(boldNumbers('n/a'), 'n/a');
    assert.equal(boldNumbers('a < b & c'), 'a &lt; b &amp; c');
});
