import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {parseSample} from '../src/parse.js';
import {MAX_RUNNING, RETRY_SECONDS, Sampler} from '../src/sampler.js';

const SAMPLE = parseSample(readFileSync(new URL('./fixtures/sample.txt', import.meta.url), 'utf8'));

/** A sampler on a fake clock, whose samples end when the test says so. */
function harness({interval = 5} = {}) {
    const h = {time: 0, timers: new Map(), nextTimer: 1, calls: [], pending: [], killed: [], interval};
    h.sampler = new Sampler({
        collect: id => {
            let resolve;
            const result = new Promise(r => (resolve = r));
            const call = {id, resolve};
            h.calls.push(id);
            h.pending.push(call);
            return {
                result,
                kill: () => {
                    h.killed.push(id);
                    h.pending = h.pending.filter(p => p !== call);
                    resolve({error: {short: 'killed', long: 'killed'}});
                },
            };
        },
        setTimer: (ms, callback) => {
            const id = h.nextTimer++;
            h.timers.set(id, {at: h.time + ms, callback});
            return id;
        },
        clearTimer: id => h.timers.delete(id),
        now: () => h.time,
        intervalSeconds: () => h.interval,
        onChange: () => {},
    });
    h.finish = async (id, reply = {sample: SAMPLE}) => {
        const call = h.pending.find(p => p.id === id);
        assert.ok(call, `no sample running for ${id}`);
        h.pending = h.pending.filter(p => p !== call);
        call.resolve(reply);
        await new Promise(r => setImmediate(r));
    };
    h.advance = async seconds => {
        h.time += seconds * 1000;
        for (const [id, timer] of [...h.timers]) {
            if (timer.at <= h.time) {
                h.timers.delete(id);
                timer.callback();
            }
        }
        await new Promise(r => setImmediate(r));
    };
    return h;
}

test('a new target is sampled at once, then one interval after each sample ends', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    assert.deepEqual(h.calls, ['local']);
    await h.advance(20);
    assert.equal(h.calls.length, 1, 'never two samples of one device at once');
    await h.finish('local');
    await h.advance(4.9);
    assert.equal(h.calls.length, 1);
    await h.advance(0.1);
    assert.equal(h.calls.length, 2);
});

test('a failed sample is retried after 30 seconds and keeps the last values, stale', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    await h.finish('local');
    assert.equal(h.sampler.state('local').stale, false);
    await h.advance(5);
    await h.finish('local', {error: {short: 'timeout', long: 'No answer in 10 s.'}});
    const state = h.sampler.state('local');
    assert.equal(state.stale, true);
    assert.equal(state.sample, SAMPLE);
    assert.equal(state.error.short, 'timeout');
    await h.advance(RETRY_SECONDS - 1);
    assert.equal(h.calls.length, 2);
    await h.advance(1);
    assert.equal(h.calls.length, 3);
});

test('a new interval applies to the next sample scheduled', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    await h.finish('local');
    h.interval = 2;
    await h.advance(5);
    assert.equal(h.calls.length, 2);
    await h.finish('local');
    await h.advance(2);
    assert.equal(h.calls.length, 3);
});

test('at most four samples run at once, the waiting ones in target order', async () => {
    const h = harness();
    h.sampler.setTargets(['a', 'b', 'c', 'd', 'e', 'f']);
    assert.equal(MAX_RUNNING, 4);
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd']);
    await h.finish('c');
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd', 'e']);
});

test('a device that stops being a target is killed and keeps its values', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    await h.finish('local');
    await h.advance(5);
    h.sampler.setTargets([]);
    assert.deepEqual(h.killed, ['local']);
    await new Promise(r => setImmediate(r));
    const state = h.sampler.state('local');
    assert.equal(state.sample, SAMPLE);
    assert.equal(state.error, null, 'a killed sample is not a failure');
    await h.advance(60);
    assert.equal(h.calls.length, 2);
});

test('opening the menu samples a device whose last sample is older than one interval', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    await h.finish('local');
    await h.advance(3);
    h.sampler.menuOpened();
    assert.equal(h.calls.length, 1, 'ended 3 s ago, under one interval');
    await h.advance(2);
    await h.finish('local');
    // Back from the failure wait.
    await h.advance(5);
    await h.finish('local', {error: {short: 'timeout', long: ''}});
    await h.advance(6);
    h.sampler.menuOpened();
    assert.equal(h.calls.length, 4, 'opening the menu cuts the 30-second wait short');
});

test('a reply after forget or destroy changes nothing', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    const call = h.pending[0];
    h.sampler.forget('local');
    call.resolve({sample: SAMPLE});
    await new Promise(r => setImmediate(r));
    assert.equal(h.sampler.state('local').sample, null);

    const other = harness();
    other.sampler.setTargets(['local']);
    other.sampler.destroy();
    assert.deepEqual(other.killed, ['local']);
    await new Promise(r => setImmediate(r));
    assert.equal(other.timers.size, 0);
    assert.equal(other.sampler.state('local').sample, null);
});

test('rates come from two consecutive successful samples', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    await h.finish('local');
    assert.equal(h.sampler.state('local').rates.cpu, null);
    await h.advance(5);
    const next = structuredClone(SAMPLE);
    next.uptime += 5;
    next.network.eth0.rx += 5000;
    await h.finish('local', {sample: next});
    assert.equal(h.sampler.state('local').rates.netRx, 1000);
});
