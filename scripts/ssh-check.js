// The check behind scripts/ssh-check.sh: reads the memory of one SSH device two ways in one `ssh`
// session, with the options of a Hostswatch sample, and compares them. Exits 0 when they agree
// within one percentage point, 1 when ssh fails, a reading is missing or does not parse, or they
// differ, 2 for a name that is not an SSH name. It prints nothing of what ssh resolves the name
// to: no stderr of ssh, only the error texts of Hostswatch that name no address.

import {spawnSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {isSshName} from '../src/devices.js';
import {sampleError} from '../src/errors.js';
import {memoryUsed} from '../src/metrics.js';
import {COLLECT_SCRIPT, parseSample} from '../src/parse.js';
import {SSH_OPTIONS} from '../src/ssh.js';

const MAX_GAP_POINTS = 1;
const TIME_LIMIT_MS = 30000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const FREE_START = '@@free-start';
const FREE_END = '@@free-end';
// The errors whose text names the device and nothing it resolves to; any other failure prints its kind.
const SAFE_KINDS = ['host key', 'SSH refused', 'no DNS'];

function fail(text) {
    console.error(text);
    process.exit(1);
}

/** Memory used in percent from the `Mem:` line of `free -b`, or null. */
export function freeUsedPercent(text) {
    // The six columns of `free -b`, each a whole number: a reading that is not is no reading.
    const match = /^Mem:[ \t]+(\d+)(?:[ \t]+\d+){4}[ \t]+(\d+)[ \t]*$/m.exec(text);
    if (!match)
        return null;
    const total = Number(match[1]);
    const available = Number(match[2]);
    const usable = Number.isFinite(total) && total > 0 && available <= total;
    return usable ? (total - available) / total * 100 : null;
}

function main(name) {
    if (!name || !isSshName(name)) {
        console.error('Usage: scripts/ssh-check.sh <SSH name>  (letters, digits, - and . only)');
        process.exit(2);
    }
    // One session, no connection sharing: the check never touches a connection of Hostswatch.
    // The remote command is quoted as a whole like the stream's: the scripts hold no single quote.
    // The first echo ends a line the remote shell may have left open, so the marker starts its own.
    const remote = `exec sh -c 'echo\necho ${FREE_START}\nLC_ALL=C free -b\necho ${FREE_END}\n${COLLECT_SCRIPT}'`;
    const argv = [...SSH_OPTIONS, '-o', 'ControlMaster=no', '-o', 'ControlPath=none', name, remote];
    const run = spawnSync('ssh', argv, {
        encoding: 'utf8', timeout: TIME_LIMIT_MS, maxBuffer: MAX_OUTPUT_BYTES, stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (run.error) {
        if (run.error.code === 'ENOENT')
            fail(`FAIL: ${sampleError({missing: true}, name, true).long}`);
        if (run.error.code === 'ETIMEDOUT')
            fail(`FAIL: ssh did not answer in ${TIME_LIMIT_MS / 1000} s.`);
        fail(`FAIL: ssh could not start (${run.error.code}).`);
    }
    if (run.status !== 0) {
        const error = sampleError({exitCode: run.status ?? -1, stderr: run.stderr}, name, true);
        fail(`FAIL: ssh failed: ${SAFE_KINDS.includes(error.short) ? error.long : error.short}.`);
    }
    // free's own output is what stands between the two markers, one line each: whatever the remote
    // shell printed before, and any line a mount name could end with, is outside it.
    const start = new RegExp(`^${FREE_START}$`, 'm').exec(run.stdout);
    const end = new RegExp(`^${FREE_END}$`, 'm').exec(run.stdout);
    const ordered = start && end && start.index < end.index;
    const freeText = ordered ? run.stdout.slice(start.index + start[0].length, end.index) : '';
    const sampleText = ordered ? run.stdout.slice(end.index + end[0].length + 1) : undefined;
    const reference = freeUsedPercent(freeText);
    if (reference === null)
        fail('FAIL: no usable `free -b` reading.');
    const sample = sampleText === undefined ? null : parseSample(sampleText);
    const memory = sample ? memoryUsed(sample) : null;
    if (!memory)
        fail('FAIL: the collection script printed no sample Hostswatch can read.');
    if (!Number.isFinite(memory.percent))
        fail('FAIL: the collection script printed no usable memory reading.');
    const gap = Math.abs(memory.percent - reference);
    console.log(`Hostswatch reads ${memory.percent.toFixed(1)}% of memory used on ${name}.`);
    console.log(`free -b reads ${reference.toFixed(1)}% (MemTotal - MemAvailable).`);
    // A millionth of a point of tolerance, so that floating point does not read a one-point gap as a
    // little more.
    if (gap > MAX_GAP_POINTS + 1e-6)
        fail(`FAIL: the readings differ by ${gap.toFixed(1)} points (at most ${MAX_GAP_POINTS}).`);
    console.log(`PASS: the readings differ by ${gap.toFixed(1)} points.`);
}

// Runs when started as a script, not when a test imports it; the path is compared as a path, so a
// checkout whose path holds a space or a symlink is still run.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
    main(process.argv[2]);
