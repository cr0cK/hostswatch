import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {parseSample} from '../src/parse.js';
import {MAX_RUNNING, RETRY_SECONDS, Sampler} from '../src/sampler.js';

const SAMPLE = parseSample(readFileSync(new URL('./fixtures/sample.txt', import.meta.url), 'utf8'));

/** A sampler on a fake clock, whose samples end when the test says so. */
function harness({interval = 5} = {}) {
    let menuOpen = false;
    const h = {
        time: 0, timers: new Map(), nextTimer: 1, calls: [], pending: [], killed: [], released: [], interval,
    };
    h.sampler = new Sampler({
        collect: id => {
            let resolve;
            const result = new Promise(r => (resolve = r));
            const call = {id, resolve};
            h.calls.push(id);
            h.pending.push(call);
            return {
                result,
                // Like a process that finishes anyway: the test can still deliver its reply late.
                kill: () => {
                    h.killed.push(id);
                    h.pending = h.pending.filter(p => p !== call);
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
        release: id => h.released.push(id),
        menuOpen: () => menuOpen,
    });
    h.setMenu = open => (menuOpen = open);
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

test('the sample that waited longest starts first, so a retry never starves a waiting device', async () => {
    const h = harness();
    h.sampler.setTargets(['a', 'b', 'c', 'd', 'e', 'f']);
    await h.finish('a', {error: {short: 'x', long: 'x'}});
    assert.deepEqual(h.calls.slice(4), ['e']);
    await h.advance(RETRY_SECONDS);
    await h.finish('b');
    assert.deepEqual(h.calls.slice(4), ['e', 'f'], 'f waited longer than the retry of a');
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
    const late = other.pending[0];
    other.sampler.destroy();
    assert.deepEqual(other.killed, ['local']);
    late.resolve({sample: SAMPLE});
    await new Promise(r => setImmediate(r));
    assert.equal(other.timers.size, 0);
    assert.equal(other.sampler.state('local').sample, null);
});

test('a reply of a replaced sample changes neither state nor timers', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    const old = h.pending[0];
    h.sampler.setTargets([]);
    h.sampler.forget('local');
    h.sampler.setTargets(['local']);
    old.resolve({error: {short: 'old', long: 'old'}});
    await new Promise(r => setImmediate(r));
    assert.equal(h.sampler.state('local').error, null);
    assert.equal(h.timers.size, 0);
    assert.ok(h.sampler.state('local').sampling);
});

test('a device forgotten while still a target is sampled again at once', async () => {
    const h = harness();
    h.sampler.setTargets(['nas']);
    await h.finish('nas');
    h.sampler.forget('nas');
    assert.equal(h.calls.length, 2);
    assert.equal(h.sampler.state('nas').sample, null);
    h.sampler.setTargets(['nas']);
    assert.equal(h.calls.length, 2, 'no second start');
});

test('destroy removes a pending retry timer', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    await h.finish('local', {error: {short: 'x', long: 'x'}});
    assert.equal(h.timers.size, 1);
    h.sampler.destroy();
    assert.equal(h.timers.size, 0);
});

test('a device that becomes a target again waits for its next due time', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    await h.finish('local');
    h.sampler.setTargets([]);
    await h.advance(1);
    h.sampler.setTargets(['local']);
    assert.equal(h.calls.length, 1, 'not sampled again before the interval');
    await h.advance(4);
    assert.equal(h.calls.length, 2, 'sampled when the interval is up');

    await h.finish('local', {error: {short: 'x', long: 'x'}});
    h.sampler.setTargets([]);
    await h.advance(10);
    h.sampler.setTargets(['local']);
    assert.equal(h.calls.length, 2, 'a failed device waits for the retry');
    await h.advance(RETRY_SECONDS - 10);
    assert.equal(h.calls.length, 3);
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

test('a device that stops being sampled is released, even between two samples', async () => {
    const h = harness();
    h.sampler.setTargets(['local', 'nas']);
    await h.finish('nas');
    h.sampler.setTargets(['local']);
    assert.deepEqual(h.released, ['nas'], 'released while no sample of it ran');
    h.sampler.forget('local');
    assert.deepEqual(h.released, ['nas', 'local']);
    h.sampler.setTargets(['local', 'nas']);
    h.sampler.destroy();
    assert.deepEqual(h.released.slice(2).sort(), ['local', 'nas']);
});

const SKIPPED = {...SAMPLE, processesSkipped: true};

test('a sample that read no process and ends with the menu open is followed at once', async () => {
    const h = harness();
    h.sampler.setTargets(['local']);
    h.setMenu(true);
    await h.finish('local', {sample: SKIPPED});
    assert.deepEqual(h.calls, ['local', 'local']);
    await h.finish('local');
    await h.advance(4.9);
    assert.equal(h.calls.length, 2, 'the sample after it keeps the interval');
    await h.advance(0.2);
    assert.equal(h.calls.length, 3);
});

test('no follow-up after a failure, with the menu closed, or for a sample that read processes', async () => {
    const h = harness();
    h.sampler.setTargets(['a', 'b', 'c']);
    h.setMenu(true);
    await h.finish('a', {error: 'x'});
    await h.finish('b', {sample: SAMPLE});
    h.setMenu(false);
    await h.finish('c', {sample: SKIPPED});
    assert.equal(h.calls.length, 3);
    await h.advance(4.9);
    assert.equal(h.calls.length, 3);
    await h.advance(0.2);
    assert.deepEqual(h.calls.slice(3).sort(), ['b', 'c']);
    await h.advance(25);
    assert.deepEqual(h.calls.slice(5), ['a']);
});

test('a follow-up waits for a free place under the cap, behind what is queued', async () => {
    const h = harness();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    h.sampler.setTargets(ids);
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd']);
    h.setMenu(true);
    await h.finish('a', {sample: SKIPPED});
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd', 'e'], 'e was queued before the follow-up of a');
    assert.equal(h.pending.length, 4);
    await h.finish('b');
    assert.deepEqual(h.calls.slice(5), ['a']);
    assert.equal(h.pending.length, 4);
});

test('a target queued for a free slot reports sampling, one that is not a target does not', () => {
    const h = harness();
    h.sampler.setTargets(['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd']);
    assert.equal(h.sampler.state('e').sampling, true, 'e waits for a slot');
    assert.equal(h.sampler.state('other').sampling, false);
    h.sampler.setTargets(['a', 'b', 'c', 'd']);
    assert.equal(h.sampler.state('e').sampling, false, 'e left the targets');
    h.sampler.setTargets(['a', 'b', 'c', 'd', 'f']);
    assert.equal(h.sampler.state('f').sampling, true);
    h.sampler.destroy();
    assert.equal(h.sampler.state('f').sampling, false, 'destroyed');
});

test('a queued device forgotten with a target change starts once, when the slot frees', async () => {
    const h = harness();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    h.sampler.setTargets(ids);
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd'], 'e waits for a slot');
    // One refresh drops the running `a` and renames the queued `e`.
    h.sampler.setTargets(['b', 'c', 'd', 'e'], ['a', 'e']);
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd', 'e'], 'e starts once');
    assert.deepEqual(h.killed, ['a']);
    assert.equal(h.sampler.state('e').sampling, true);
    // Forgotten after the targets change, as before, it would have been started then killed.
    const before = harness();
    before.sampler.setTargets(ids);
    before.sampler.setTargets(['b', 'c', 'd', 'e']);
    before.sampler.forget('e');
    assert.deepEqual(before.killed, ['a', 'e'], 'the old order starts e twice');
});

test('a running device forgotten with a target change is killed and restarted once', async () => {
    const h = harness();
    h.sampler.setTargets(['a', 'b']);
    await h.finish('a');
    h.sampler.setTargets(['a', 'b'], ['a', 'b', 'gone']);
    assert.deepEqual(h.killed, ['b']);
    assert.deepEqual(h.calls, ['a', 'b', 'a', 'b']);
    assert.equal(h.sampler.state('a').sample, null);
    assert.equal(h.sampler.state('gone').sampling, false);
});

test('a device that left and is forgotten loses its values and is released once', async () => {
    const h = harness();
    h.sampler.setTargets(['a', 'b']);
    await h.finish('a');
    h.sampler.setTargets(['b'], ['a']);
    assert.equal(h.sampler.state('a').sample, null);
    assert.deepEqual(h.released, ['a']);
    h.sampler.setTargets(['a', 'b']);
    assert.equal(h.sampler.state('a').sample, null, 'it comes back with no values');
    assert.equal(h.sampler.state('a').sampling, true);
});

test('devices forgotten with a target change are sampled again in the list order', () => {
    const h = harness();
    h.sampler.setTargets(['a', 'b', 'c', 'd']);
    h.sampler.setTargets(['a', 'b', 'e', 'c', 'd'], ['c']);
    // c is killed and takes its place in the list, behind the new e that precedes it.
    assert.deepEqual(h.calls, ['a', 'b', 'c', 'd', 'e']);
});
