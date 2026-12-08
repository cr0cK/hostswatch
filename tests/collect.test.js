// The collection script run for real on this machine (procps), alone and through the exact SSH
// wrapper, with `ps` stand-ins on PATH where a case needs one.
import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';

import {COLLECT_SCRIPT, parseSample, STREAM_SCRIPT} from '../src/parse.js';

const linux = process.platform === 'linux';
const scratch = mkdtempSync(join(tmpdir(), 'hostswatch-collect-'));
after(() => rmSync(scratch, {recursive: true, force: true}));

/** A directory holding a stand-in for `tool` (`ps` by default), to put first on PATH. */
function fakePs(name, body, tool = 'ps') {
    const directory = join(scratch, name);
    execFileSync('mkdir', ['-p', directory]);
    writeFileSync(join(directory, tool), `#!/bin/sh\n${body}\n`);
    chmodSync(join(directory, tool), 0o755);
    return directory;
}

const env = directory => ({...process.env, PATH: directory ? `${directory}:${process.env.PATH}` : process.env.PATH});

/** The samples of the stream script, run as the SSH wrapper runs it, for `seconds` seconds. */
function wrapperSamples(seconds, directory, banner = '') {
    const result = spawnSync('sh', ['-c', `${banner}exec sh -c '${STREAM_SCRIPT}' hostswatch 1`],
        {env: env(directory), timeout: seconds * 1000, encoding: 'latin1'});
    const blocks = result.stdout.split(/(?<=@@end\n)/).filter(block => block.endsWith('@@end\n'));
    return blocks.map(parseSample);
}

// `exec` keeps the stand-in itself the one process that ignores TERM, so only SIGKILL ends it early.
test('a ps that ignores SIGTERM is killed 1 second later: the section ends in about 3 seconds', {skip: !linux}, () => {
    const directory = fakePs('stubborn-ps', 'trap "" TERM; exec sleep 8');
    const start = Date.now();
    const output = execFileSync('sh', ['-c', COLLECT_SCRIPT], {env: env(directory), encoding: 'latin1'});
    const elapsed = Date.now() - start;
    assert.ok(elapsed >= 2500 && elapsed < 5000, `${elapsed} ms`);
    assert.equal(parseSample(output).processes, null);
});

test('a df that ignores SIGTERM is killed 1 second later: the section ends in about 4 seconds', {skip: !linux}, () => {
    const directory = fakePs('stubborn-df', 'trap "" TERM; exec sleep 9', 'df');
    const start = Date.now();
    const output = execFileSync('sh', ['-c', COLLECT_SCRIPT], {env: env(directory), encoding: 'latin1'});
    const elapsed = Date.now() - start;
    assert.ok(elapsed >= 3500 && elapsed < 6000, `${elapsed} ms`);
    assert.ok(parseSample(output).memory);
});

test('the script run for real reads 3 processes, the largest first', {skip: !linux}, () => {
    const output = execFileSync('sh', ['-c', COLLECT_SCRIPT], {encoding: 'latin1'});
    const {processes} = parseSample(output);
    assert.equal(processes.length, 3);
    assert.ok(processes[0].rss >= processes[1].rss && processes[1].rss >= processes[2].rss);
    assert.ok(processes.every(({pid, name}) => pid > 0 && name.length > 0));
});

test('a ps that sleeps costs the section, not the sample: n/a within 10 seconds', {skip: !linux}, () => {
    const directory = fakePs('sleeping', 'sleep 5');
    const start = Date.now();
    const output = execFileSync('sh', ['-c', COLLECT_SCRIPT], {env: env(directory), encoding: 'latin1'});
    assert.ok(Date.now() - start < 10000);
    const sample = parseSample(output);
    assert.ok(sample.memory);
    assert.equal(sample.processes, null);
});

test('a process renamed with a byte above 127 still reads, its name turned into ?', {skip: !linux}, async () => {
    const third = execFileSync('ps', ['-eo', 'rss='], {encoding: 'utf8'}).trim().split('\n')
        .map(Number).sort((a, b) => b - a)[2];
    // Large enough to make the top 3, and named with UTF-8 and invalid bytes.
    const program = [
        'import sys, time',
        'n = (int(sys.argv[1]) // 1024 + 100) * 1024 * 1024',
        'b = bytearray(n)',
        'for i in range(0, n, 4096): b[i] = 1',
        'open("/proc/self/comm", "wb").write(b"zeta\\xc3\\xa9\\xff x")',
        'print("ready", flush=True)',
        'time.sleep(60)',
    ].join('\n');
    const child = spawn('python3', ['-c', program, String(third)], {stdio: ['ignore', 'pipe', 'inherit']});
    try {
        await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.stdout.once('data', resolve);
        });
        const samples = wrapperSamples(2.5);
        assert.ok(samples.length >= 2, `two samples in a row (${samples.length})`);
        for (const sample of samples) {
            assert.ok(sample);
            assert.ok(sample.processes.some(({pid, name}) => pid === child.pid && name === 'zeta??? x'));
        }
    } finally {
        child.kill();
    }
});

test('through the SSH wrapper, two whole samples in a row each have their ps section', {skip: !linux}, () => {
    const samples = wrapperSamples(2.5);
    assert.ok(samples.length >= 2);
    for (const sample of samples)
        assert.equal(sample.processes.length, 3);
});

test('a login banner without a final newline leaves the first sample whole', {skip: !linux}, () => {
    const samples = wrapperSamples(2.5, undefined, 'printf Welcome; ');
    assert.ok(samples.length >= 2);
    for (const sample of samples) {
        assert.ok(sample.uptime !== null, 'every sample has its uptime');
        assert.equal(sample.processes.length, 3);
    }
});

test('a ps that prints one line then exits with 124 makes the section n/a', {skip: !linux}, () => {
    const directory = fakePs('timed-out', 'echo "  99999     1 partial"; exit 124');
    const output = execFileSync('sh', ['-c', COLLECT_SCRIPT], {env: env(directory), encoding: 'latin1'});
    assert.ok(!output.includes('partial'));
    const sample = parseSample(output);
    assert.ok(sample.memory);
    assert.equal(sample.processes, null);
});

const VALID = '  300     3 gamma\n  200     2 beta\n  100     1 alpha';

/** The ps section of the script run with a `ps` stand-in printing `lines`. */
function sectionFor(lines) {
    const directory = fakePs(`lines-${scratch.length}-${Math.random().toString(36).slice(2)}`, `cat <<'EOT'\n${lines}\nEOT`);
    const output = execFileSync('sh', ['-c', COLLECT_SCRIPT], {env: env(directory), encoding: 'latin1'});
    const processes = parseSample(output).processes;
    // n/a is an empty section, not malformed output the parser rejects.
    if (processes === null)
        assert.ok(output.endsWith('@@ps\n@@end\n'), output);
    return processes;
}

test('a ps line that does not read, even one the cut would drop, makes the section n/a', {skip: !linux}, () => {
    assert.equal(sectionFor(`${VALID}\n   12.3m    10 large`), null);
    assert.equal(sectionFor(`${VALID}\n    50    10`), null);
    assert.equal(sectionFor(`${VALID}\n    50    10    `), null);
    assert.equal(sectionFor(`${VALID}\n`.concat('   5    11 x\n\n   6    12 y')), null);
});

test('a name split over two lines, the second shaped like @@end, makes the section n/a', {skip: !linux}, () => {
    assert.equal(sectionFor(`${VALID}\n   50    10 one\n@@end`), null);
});

test('well-formed ps lines still read as 3 processes', {skip: !linux}, () => {
    const processes = sectionFor(`${VALID}\n   50    10 small one`);
    assert.deepEqual(processes.map(({pid}) => pid), [3, 2, 1]);
});

test('a grep that is missing or fails makes the section n/a', {skip: !linux}, () => {
    const failing = fakePs('grep-fails', 'cat <<\'EOT\'\n  300     3 gamma\nEOT');
    writeFileSync(join(failing, 'grep'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(failing, 'grep'), 0o755);
    const failed = execFileSync('sh', ['-c', COLLECT_SCRIPT], {env: env(failing), encoding: 'latin1'});
    assert.ok(failed.endsWith('@@ps\n@@end\n'), failed);

    const bare = fakePs('grep-missing', 'cat <<\'EOT\'\n  300     3 gamma\nEOT');
    for (const tool of ['cat', 'df', 'timeout', 'sort', 'head', 'tr', 'sh']) {
        const path = execFileSync('sh', ['-c', `command -v ${tool}`], {encoding: 'utf8'}).trim();
        execFileSync('ln', ['-sf', path, join(bare, tool)]);
    }
    const output = execFileSync('/bin/sh', ['-c', COLLECT_SCRIPT], {env: {...process.env, PATH: bare}, encoding: 'latin1', stdio: ['ignore', 'pipe', 'ignore']});
    assert.ok(output.endsWith('@@ps\n@@end\n'), output);
});
