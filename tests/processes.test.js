import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MAX_CONCURRENT_READS, PROCESS_LIMIT_MS, readProcessLines, readProcessSection} from '../src/processes.js';

const status = (name, rss) => new TextEncoder().encode(`Name:\t${name}\nVmRSS:\t${rss} kB\n`);

/** A reader on a fake clock, with a listing and file reads the test answers. */
function harness({files = {}, answerAtOnce = true} = {}) {
    const h = {
        time: 0, timers: new Map(), nextTimer: 1, reads: [], pending: [], cancelled: 0,
        listed: null, result: undefined,
    };
    h.run = () => {
        readProcessLines({
            list: (onNames, onEnd) => {
                h.listed = {onNames, onEnd};
            },
            read: (pid, callback) => {
                h.reads.push(pid);
                if (answerAtOnce)
                    callback(files[pid] ?? null);
                else
                    h.pending.push({pid, callback});
            },
            cancel: () => h.cancelled++,
            setTimer: (ms, callback) => {
                const id = h.nextTimer++;
                h.timers.set(id, {at: h.time + ms, callback});
                return id;
            },
            clearTimer: id => h.timers.delete(id),
        }).then(value => (h.result = value));
    };
    h.advance = ms => {
        h.time += ms;
        for (const [id, timer] of [...h.timers]) {
            if (timer.at <= h.time) {
                h.timers.delete(id);
                timer.callback();
            }
        }
    };
    h.settle = () => new Promise(resolve => setImmediate(resolve));
    return h;
}

test('no status file is read before the listing gives names, and only numbered directories are read', async () => {
    const h = harness({files: {1: status('init', 10), 20: status('big', 90)}});
    h.run();
    assert.deepEqual(h.reads, []);
    h.listed.onNames(['1', 'self', 'cpuinfo', '20', '007', '3x']);
    h.listed.onEnd(true);
    await h.settle();
    assert.deepEqual(h.reads, ['1', '20']);
    assert.equal(h.result, '90 20 big\n10 1 init');
    assert.equal(h.timers.size, 0, 'the deadline is removed once the read ends');
    assert.equal(h.cancelled, 0);
});

test('the three largest of several batches are kept, a file that cannot be read is left out', async () => {
    const files = {};
    for (let pid = 1; pid <= 40; pid++)
        files[pid] = status(`p${pid}`, pid * 10);
    delete files[40];
    files[41] = status('kthread', 0).slice(0, 6);
    const h = harness({files});
    h.run();
    h.listed.onNames(Array.from({length: 20}, (_, i) => String(i + 1)));
    h.listed.onNames(Array.from({length: 22}, (_, i) => String(i + 21)));
    h.listed.onEnd(true);
    await h.settle();
    assert.equal(h.result, '390 39 p39\n380 38 p38\n370 37 p37');
});

test('an empty /proc, or no process with a size, gives an empty section', async () => {
    const h = harness();
    h.run();
    h.listed.onEnd(true);
    await h.settle();
    assert.equal(h.result, '');
});

test('at most 16 reads are pending at a time, and the others start as they end', async () => {
    const h = harness({answerAtOnce: false});
    h.run();
    h.listed.onNames(Array.from({length: 40}, (_, i) => String(i + 1)));
    h.listed.onEnd(true);
    assert.equal(h.pending.length, MAX_CONCURRENT_READS);
    for (let round = 0; h.pending.length && round < 100; round++) {
        assert.ok(h.pending.length <= MAX_CONCURRENT_READS);
        const {pid, callback} = h.pending.shift();
        callback(status(`p${pid}`, Number(pid)));
    }
    await h.settle();
    assert.equal(h.reads.length, 40);
    assert.equal(h.result, '40 40 p40\n39 39 p39\n38 38 p38');
});

test('a listing that never answers makes the section n/a at 2 seconds, and cancels', async () => {
    const h = harness();
    h.run();
    h.advance(PROCESS_LIMIT_MS - 1);
    await h.settle();
    assert.equal(h.result, undefined);
    h.advance(1);
    await h.settle();
    assert.equal(h.result, null);
    assert.equal(h.cancelled, 1);
});

test('a read that never answers makes the section n/a at 2 seconds, and a late answer changes nothing', async () => {
    const h = harness({answerAtOnce: false});
    h.run();
    h.listed.onNames(['1', '2']);
    h.listed.onEnd(true);
    h.pending[0].callback(status('a', 5));
    await h.settle();
    assert.equal(h.result, undefined);
    h.advance(PROCESS_LIMIT_MS);
    await h.settle();
    assert.equal(h.result, null);
    assert.equal(h.cancelled, 1);
    h.pending[1].callback(status('b', 9));
    h.listed.onNames(['3']);
    assert.equal(h.reads.length, 2, 'nothing is read after the deadline');
});

test('a listing that fails makes the section n/a, and cancels the rest', async () => {
    const h = harness();
    h.run();
    h.listed.onNames(['1']);
    h.listed.onEnd(false);
    await h.settle();
    assert.equal(h.result, null);
    assert.equal(h.cancelled, 1);
    assert.equal(h.timers.size, 0);
});

test('the kernel escapes, a literal backslash, and invalid UTF-8 of a name read as the script would', async () => {
    const raw = (name, rss) => Uint8Array.from([...new TextEncoder().encode('Name:\t'), ...name, 0x0a,
        ...new TextEncoder().encode(`VmRSS:\t${rss} kB\n`)]);
    const bytes = text => [...new TextEncoder().encode(text)];
    const h = harness({files: {
        1: raw(bytes('a\\nb'), 30), // the kernel's escape of a newline, kept as written
        2: raw(bytes('c\\\\d'), 20), // the kernel's escape of a backslash
        3: raw([0x66, 0xff, 0xfe, 0x67], 10), // invalid UTF-8
    }});
    h.run();
    h.listed.onNames(['1', '2', '3']);
    h.listed.onEnd(true);
    await h.settle();
    assert.equal(h.result, '30 1 a\\nb\n20 2 c\\\\d\n10 3 f??g');
});

test('a sample started while the menu is closed reads no status file, and not even the listing', async () => {
    let touched = 0;
    const io = {
        list: () => touched++, read: () => touched++, cancel: () => touched++,
        setTimer: () => touched++, clearTimer: () => touched++,
    };
    assert.equal(await readProcessSection(false, io), null);
    assert.equal(touched, 0);
});
