import assert from 'node:assert/strict';
import {test} from 'node:test';

import {BlockSplitter, Streams} from '../src/stream.js';

const BLOCK = '@@meminfo\nMemTotal: 1 kB\n@@end\n';
const MAX_AGE = 10000;

test('the splitter gives each block once its @@end line is complete, whatever the chunks', () => {
    const splitter = new BlockSplitter();
    assert.deepEqual(splitter.push('banner\n@@meminfo\nMemTo'), []);
    assert.deepEqual(splitter.push('tal: 1 kB\n@@en'), []);
    assert.deepEqual(splitter.push('d\n@@meminfo\n'), ['banner\n@@meminfo\nMemTotal: 1 kB\n@@end\n']);
    assert.deepEqual(splitter.push('MemTotal: 2 kB\n@@end\n@@x\n@@end\n'), ['@@meminfo\nMemTotal: 2 kB\n@@end\n', '@@x\n@@end\n']);
});

/** Streams on a fake clock, whose processes the test drives. */
function harness() {
    const h = {time: 0, timers: new Map(), nextTimer: 1, opened: [], killed: 0};
    h.streams = new Streams({
        setTimer: (ms, callback) => {
            const id = h.nextTimer++;
            h.timers.set(id, {at: h.time + ms, callback});
            return id;
        },
        clearTimer: id => h.timers.delete(id),
        now: () => h.time,
    });
    h.open = (onText, onEnd) => {
        const process = {onText, onEnd, killed: false};
        h.opened.push(process);
        return {
            kill: () => {
                process.killed = true;
                h.killed++;
            },
        };
    };
    h.next = (key = 'a', id = 'nas') => h.streams.next(id, key, 10000, MAX_AGE, h.open);
    h.last = () => h.opened[h.opened.length - 1];
    h.advance = async ms => {
        h.time += ms;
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

test('the splitter drops a block that grows too long, up to its @@end, and stays bounded', () => {
    const splitter = new BlockSplitter();
    const line = `${'x'.repeat(1000)}\n`;
    for (let i = 0; i < 2000; i++)
        assert.deepEqual(splitter.push(line), []);
    assert.ok(splitter._size <= 1024 * 1024);
    // The end of the dropped block is not a block, and the next one reads whole.
    assert.deepEqual(splitter.push('@@meminfo\nMemTotal: 1 kB\n@@end\n'), []);
    assert.deepEqual(splitter.push('@@meminfo\nMemTotal: 2 kB\n@@end\n'), ['@@meminfo\nMemTotal: 2 kB\n@@end\n']);
});

test('a line that never ends is dropped with its block, and its @@end suffix ends no block', () => {
    const splitter = new BlockSplitter();
    splitter.push('@@meminfo\nMemTotal: 1 kB\nMemAvailable: 1 kB\n');
    for (let i = 0; i < 20; i++)
        splitter.push('y'.repeat(64 * 1024));
    assert.ok(splitter._dropping && splitter._partial.length <= 1024 * 1024);
    // The suffix ends the long line, not the dropped block: the rest of that block is dropped too,
    // up to its own @@end line, and the next block reads whole.
    assert.deepEqual(splitter.push('@@end\n@@meminfo\nMemTotal: 1 kB\nMemAvailable: 1 kB\n'), []);
    assert.deepEqual(splitter.push('@@end\n'), []);
    assert.deepEqual(splitter.push('@@a\n@@end\n'), ['@@a\n@@end\n']);
});

test('a padded @@end line longer than an end line ends no block', () => {
    const splitter = new BlockSplitter();
    assert.deepEqual(splitter.push(`@@a\n@@end${' '.repeat(100)}\n`), []);
    assert.deepEqual(splitter.push('@@end\n'), ['@@a\n@@end' + ' '.repeat(100) + '\n@@end\n']);
});

test('one process serves sample after sample', async () => {
    const h = harness();
    const first = h.next();
    h.last().onText(BLOCK);
    assert.deepEqual(await first.result, {text: BLOCK});
    const second = h.next();
    h.last().onText(BLOCK.replace('1 kB', '2 kB'));
    assert.deepEqual(await second.result, {text: BLOCK.replace('1 kB', '2 kB')});
    assert.equal(h.opened.length, 1);
    assert.equal(h.timers.size, 0, 'a delivered sample removes its time limit');
});

test('a block that came between two samples is given at once, the newest only', async () => {
    const h = harness();
    const first = h.next();
    h.last().onText(BLOCK);
    await first.result;
    h.last().onText(BLOCK.replace('1 kB', '2 kB'));
    h.last().onText(BLOCK.replace('1 kB', '3 kB'));
    h.last().onText(BLOCK.replace('1 kB', '4 kB'));
    assert.deepEqual(await h.next().result, {text: BLOCK.replace('1 kB', '4 kB')});
});

test('no block within the time limit closes the stream; the next sample opens a new one', async () => {
    const h = harness();
    const first = h.next();
    await h.advance(9999);
    assert.equal(h.killed, 0);
    await h.advance(1);
    assert.deepEqual(await first.result, {timedOut: true});
    assert.equal(h.last().killed, true);
    h.last().onText(BLOCK); // late output of the killed process
    const second = h.next();
    assert.equal(h.opened.length, 2);
    h.last().onText(BLOCK);
    assert.deepEqual(await second.result, {text: BLOCK});
});

test('a stream that ends gives its end to the waiting sample, or to the next one', async () => {
    const h = harness();
    const first = h.next();
    h.last().onEnd({exitCode: 255, stderr: 'Permission denied'});
    assert.deepEqual(await first.result, {end: {exitCode: 255, stderr: 'Permission denied'}});
    assert.equal(h.timers.size, 0);

    const second = h.next();
    h.last().onText(BLOCK);
    await second.result;
    h.last().onEnd({exitCode: 255, stderr: ''});
    assert.deepEqual(await h.next().result, {end: {exitCode: 255, stderr: ''}});
    assert.equal(h.opened.length, 2);
    h.next();
    assert.equal(h.opened.length, 3, 'the sample after an end opens a new stream');
});

test('a process that cannot start ends at once', async () => {
    const h = harness();
    const handle = h.streams.next('nas', 'a', 10000, MAX_AGE, (_onText, onEnd) => {
        onEnd({missing: true});
        return {kill() {}};
    });
    assert.deepEqual(await handle.result, {end: {missing: true}});
    assert.equal(h.timers.size, 0);
});

test('a new key (another name or interval) replaces the stream', async () => {
    const h = harness();
    h.next('a');
    h.last().onText(BLOCK);
    const handle = h.next('b');
    assert.equal(h.opened[0].killed, true);
    assert.equal(h.opened.length, 2);
    h.last().onText(BLOCK.replace('1 kB', '5 kB'));
    assert.deepEqual(await handle.result, {text: BLOCK.replace('1 kB', '5 kB')}, 'not the old stream\'s block');
});

test('kill, close, and destroy kill the process and remove the time limit', async () => {
    const h = harness();
    h.next().kill();
    assert.equal(h.last().killed, true);
    assert.equal(h.timers.size, 0);
    h.next();
    h.streams.close('nas');
    assert.equal(h.last().killed, true);
    h.next('a', 'one');
    h.next('a', 'two');
    h.streams.destroy();
    assert.equal(h.killed, 4);
    assert.equal(h.timers.size, 0);
});

test('a stale handle\'s kill leaves the newer stream alone', async () => {
    const h = harness();
    const old = h.next();
    await h.advance(10000);
    await old.result;
    h.next();
    old.kill();
    assert.equal(h.last().killed, false);
});

test('an end recorded after a block wins: the block is dropped and the end given at once', async () => {
    const h = harness();
    const first = h.next();
    h.last().onText(BLOCK);
    await first.result;
    h.last().onText(BLOCK.replace('1 kB', '2 kB'));
    h.last().onEnd({exitCode: 255, stderr: 'Connection reset'});
    assert.deepEqual(await h.next().result, {end: {exitCode: 255, stderr: 'Connection reset'}});
    h.next();
    assert.equal(h.opened.length, 2, 'the block went with the stream');
});

test('a block kept longer than the maximum age is dropped, and the sample waits for the next', async () => {
    const h = harness();
    const first = h.next();
    h.last().onText(BLOCK);
    await first.result;
    h.last().onText(BLOCK.replace('1 kB', '2 kB'));
    await h.advance(MAX_AGE + 1); // such as a suspend, which the injected clock counts
    let settled = null;
    const second = h.next();
    second.result.then(reply => (settled = reply));
    await new Promise(r => setImmediate(r));
    assert.equal(settled, null, 'the old block is not given');
    h.last().onText(BLOCK.replace('1 kB', '3 kB'));
    assert.deepEqual(await second.result, {text: BLOCK.replace('1 kB', '3 kB')});

    h.last().onText(BLOCK.replace('1 kB', '4 kB'));
    await h.advance(MAX_AGE);
    assert.deepEqual(await h.next().result, {text: BLOCK.replace('1 kB', '4 kB')}, 'at the maximum age, still given');
});
