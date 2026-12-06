import assert from 'node:assert/strict';
import {test} from 'node:test';

import {memoryLevel} from '../src/levels.js';

const T = {memoryWarning: 80, memoryCritical: 90, pressureWarning: 10, pressureCritical: 40};

test('memory boundaries', () => {
    assert.equal(memoryLevel(79.9, 0, T), 'normal');
    assert.equal(memoryLevel(80, 0, T), 'warning');
    assert.equal(memoryLevel(89.9, 0, T), 'warning');
    assert.equal(memoryLevel(90, 0, T), 'critical');
});

test('pressure boundaries', () => {
    assert.equal(memoryLevel(10, 9.9, T), 'normal');
    assert.equal(memoryLevel(10, 10, T), 'warning');
    assert.equal(memoryLevel(10, 40, T), 'critical');
});

test('the higher of both wins; unknown pressure counts as normal', () => {
    assert.equal(memoryLevel(85, 45, T), 'critical');
    assert.equal(memoryLevel(95, 0, T), 'critical');
    assert.equal(memoryLevel(85, null, T), 'warning');
});

test('no memory value, no level', () => {
    assert.equal(memoryLevel(null, 50, T), null);
    assert.equal(memoryLevel(Number.NaN, 0, T), null);
});
