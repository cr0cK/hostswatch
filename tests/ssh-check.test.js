import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {freeUsedPercent} from '../scripts/ssh-check.js';
import {COLLECT_SCRIPT} from '../src/parse.js';
import {SSH_OPTIONS} from '../src/ssh.js';

const SCRIPTS = fileURLToPath(new URL('../scripts/', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'hostswatch-check-'));
const bin = join(work, 'bin');
const fake = join(work, 'fake');
mkdirSync(bin);
mkdirSync(fake);
symlinkSync(join(SCRIPTS, 'fake-collect'), join(bin, 'ssh'));
after(() => rmSync(work, {recursive: true, force: true}));

/** Runs the check against the fake `ssh`, with the fake's files reset to `files` ({name: content}). */
function check(name, files = {}) {
    for (const file of ['forge.json', 'forge.fail', 'forge.bad', 'forge.badsample', 'calls.log'])
        rmSync(join(fake, file), {force: true});
    for (const [file, content] of Object.entries(files))
        writeFileSync(join(fake, file), content);
    const run = spawnSync(join(SCRIPTS, 'ssh-check.sh'), [name], {
        encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
        env: {...process.env, PATH: `${bin}:${process.env.PATH}`, HOSTSWATCH_FAKE_DIR: fake},
    });
    let calls = [];
    try {
        calls = readFileSync(join(fake, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    } catch {
        // No call.
    }
    return {...run, calls};
}

test('free -b is read as MemTotal - MemAvailable', () => {
    const text = [
        '               total        used        free      shared  buff/cache   available',
        'Mem:     34359738368 19000000000  1000 0 0 19931791360',
        'Swap:    8589934592 0 8589934592',
    ].join('\n');
    assert.ok(Math.abs(freeUsedPercent(text) - 42) < 0.01);
    assert.equal(freeUsedPercent('Mem: nope'), null);
    assert.equal(freeUsedPercent(''), null);
    assert.equal(freeUsedPercent('Mem: 0 0 0 0 0 0'), null);
    assert.equal(freeUsedPercent('Mem: 100 0 0 0 0 58bad'), null, 'a column that is not a number');
    assert.equal(freeUsedPercent('Mem: 100 0 0 0 0'), null, 'no available column');
    assert.equal(freeUsedPercent('Mem: 100 0 0 0 0\n58'), null, 'a number on the next line is no column');
    assert.equal(freeUsedPercent(`Mem: ${'9'.repeat(310)} 0 0 0 0 1`), null, 'a number too big to be one');
});

test('the check passes when Hostswatch and free -b agree', () => {
    const run = check('forge', {'forge.json': '{"memUsedPct": 42}'});
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Hostswatch reads 42\.0% of memory used on forge/);
    assert.match(run.stdout, /free -b reads 42\.0%/);
    assert.match(run.stdout, /PASS/);
    // One session, with the options of a sample and no connection sharing.
    assert.equal(run.calls.length, 1);
    const {args} = run.calls[0];
    assert.deepEqual(args.slice(0, SSH_OPTIONS.length), SSH_OPTIONS);
    assert.deepEqual(args.slice(SSH_OPTIONS.length, SSH_OPTIONS.length + 4),
        ['-o', 'ControlMaster=no', '-o', 'ControlPath=none']);
    assert.equal(args[SSH_OPTIONS.length + 4], 'forge');
    // Both readings in that one session: free -b, then the collection script, run once.
    assert.equal(args.at(-1), `exec sh -c 'echo\necho @@free-start\nLC_ALL=C free -b\necho @@free-end\n${COLLECT_SCRIPT}'`);
});

test('the check fails when the readings differ by more than one point', () => {
    const run = check('forge', {'forge.json': '{"memUsedPct": 42, "freeUsedPct": 45}'});
    assert.equal(run.status, 1);
    assert.match(run.stderr, /FAIL: the readings differ by 3\.0 points/);
    const close = check('forge', {'forge.json': '{"memUsedPct": 42, "freeUsedPct": 42.9}'});
    assert.equal(close.status, 0, 'within one point passes');
    const above = check('forge', {'forge.json': '{"memUsedPct": 42.01, "freeUsedPct": 41}'});
    assert.equal(above.status, 1, 'a gap of a hundredth above one point fails');
});

test('a mount whose name ends like the marker does not cut the sample', () => {
    const values = {memUsedPct: 42, filesystems: [['/dev/sda1', '/mnt/snapshot@@free-end', 100, 40]]};
    const run = check('forge', {'forge.json': JSON.stringify(values)});
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /PASS/);
});

test('a Mem row printed before free is not free\'s reading', () => {
    // The remote shell prints a row that matches the sample at its start, then free fails: only
    // what stands between the markers counts. The wrapper answers the sample through the fake.
    const wrapped = join(work, 'wrapped');
    mkdirSync(wrapped);
    writeFileSync(join(wrapped, 'ssh'), `#!/bin/sh
for argument; do previous=$name; name=$argument; done
printf 'Mem: 100 0 0 0 0 58\\n@@free-start\\nfree: not found\\n@@free-end\\n'
exec "${join(bin, 'ssh')}" x "$previous" true
`, {mode: 0o755});
    rmSync(join(fake, 'forge.json'), {force: true});
    const run = spawnSync(join(SCRIPTS, 'ssh-check.sh'), ['forge'], {
        encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
        env: {...process.env, PATH: `${wrapped}:${bin}:${process.env.PATH}`, HOSTSWATCH_FAKE_DIR: fake},
    });
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stderr, /no usable `free -b` reading/);
});

test('a banner without a newline does not hide the marker', () => {
    const wrapped = join(work, 'wrapped-open');
    mkdirSync(wrapped);
    writeFileSync(join(wrapped, 'ssh'), `#!/bin/sh
printf 'Welcome'
exec "${join(bin, 'ssh')}" "$@"
`, {mode: 0o755});
    for (const file of ['forge.json', 'forge.fail', 'forge.bad', 'forge.badsample'])
        rmSync(join(fake, file), {force: true});
    const run = spawnSync(join(SCRIPTS, 'ssh-check.sh'), ['forge'], {
        encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
        env: {...process.env, PATH: `${wrapped}:${bin}:${process.env.PATH}`, HOSTSWATCH_FAKE_DIR: fake},
    });
    assert.equal(run.status, 0, run.stderr);
});

test('the check fails when ssh fails, and prints nothing of what ssh resolved', () => {
    const run = check('forge', {'forge.fail': '255 ssh: connect to host 100.64.9.9 port 22: Connection refused'});
    assert.equal(run.status, 1);
    assert.match(run.stderr, /FAIL: ssh failed: SSH error\./);
    assert.ok(!`${run.stdout}${run.stderr}`.includes('100.64.9.9'));
    const hostKey = check('forge', {'forge.fail': '255 Host key verification failed.'});
    assert.equal(hostKey.status, 1);
    assert.match(hostKey.stderr, /connect once with ssh forge in a terminal/);
});

test('the check fails when a reading is missing or does not parse', () => {
    const bad = check('forge', {'forge.bad': ''});
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /no usable `free -b` reading/);
    const noSample = check('forge', {'forge.badsample': ''});
    assert.equal(noSample.status, 1);
    assert.match(noSample.stderr, /printed no sample Hostswatch can read/);
});

test('the check runs from a checkout whose path holds a space', () => {
    // A real copy: the scripts find src/ next to them, and Node would follow a symlink back.
    const copy = join(work, 'a checkout');
    cpSync(fileURLToPath(new URL('../src', import.meta.url)), join(copy, 'src'), {recursive: true});
    cpSync(SCRIPTS, join(copy, 'scripts'), {recursive: true});
    for (const file of ['forge.json', 'forge.fail', 'forge.bad', 'forge.badsample', 'calls.log'])
        rmSync(join(fake, file), {force: true});
    const run = spawnSync(join(copy, 'scripts', 'ssh-check.sh'), ['forge'], {
        encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
        env: {...process.env, PATH: `${bin}:${process.env.PATH}`, HOSTSWATCH_FAKE_DIR: fake},
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /PASS/);
});

test('a name that is not an SSH name never reaches ssh', () => {
    for (const name of ['-oProxyCommand=x', 'user@forge', 'forge:22', '']) {
        const run = check(name);
        assert.equal(run.status, 2, name);
        assert.equal(run.calls.length, 0, name);
    }
});
