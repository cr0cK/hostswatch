import assert from 'node:assert/strict';
import {test} from 'node:test';

import {InFlight} from '../src/inflight.js';

test('a key whose call has not settled starts no other call', async () => {
    const inflight = new InFlight();
    let release;
    let calls = 0;
    const start = () => {
        calls++;
        return new Promise(r => (release = r));
    };
    const first = inflight.run('/mnt/hung', start);
    assert.ok(first);
    assert.equal(inflight.run('/mnt/hung', start), null);
    assert.equal(inflight.run('/mnt/hung', start), null);
    assert.equal(calls, 1, 'one blocked call at most, however many samples ask');
    assert.ok(inflight.run('/', () => Promise.resolve('ok')), 'other keys go on');
    release('done');
    assert.equal(await first, 'done');
    assert.ok(inflight.run('/mnt/hung', start), 'once settled, the key starts again');
    assert.equal(calls, 2);
});

test('a rejected call frees its key too', async () => {
    const inflight = new InFlight();
    await assert.rejects(inflight.run('k', () => Promise.reject(new Error('x'))));
    assert.ok(inflight.run('k', () => Promise.resolve()));
});
