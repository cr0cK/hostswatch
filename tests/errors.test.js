import assert from 'node:assert/strict';
import {test} from 'node:test';

import {sampleError} from '../src/errors.js';

const base = {missing: false, spawnError: null, timedOut: false, exitCode: 0, stderr: ''};
const error = changes => sampleError({...base, ...changes}, 'nas', true);

test('a local command gets no SSH row', () => {
    const local = changes => sampleError({...base, ...changes}, 'atlas');
    assert.deepEqual(local({exitCode: 255, stderr: 'cat: Permission denied'}), {short: 'error', long: 'cat: Permission denied'});
    assert.deepEqual(local({exitCode: 255}), {short: 'error', long: 'Exited with 255.'});
    assert.deepEqual(local({timedOut: true}), {short: 'timeout', long: 'No answer in 10 s.'});
    assert.deepEqual(local({}), {short: 'bad output', long: 'Unexpected output: is this Linux?'});
});

test('the error table, in order', () => {
    assert.deepEqual(error({missing: true}), {short: 'no ssh', long: 'ssh is not installed.'});
    assert.deepEqual(error({spawnError: 'No such file'}), {short: 'error', long: 'Could not start: No such file.'});
    assert.deepEqual(error({timedOut: true, exitCode: 255, stderr: 'Permission denied'}),
        {short: 'timeout', long: 'No answer in 10 s.'});
    assert.equal(error({exitCode: 255, stderr: '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.'}).long,
        'The host key of nas changed: check the device before you trust it again.');
    assert.deepEqual(error({exitCode: 255, stderr: 'Host key verification failed.'}),
        {short: 'host key', long: 'Unknown host key: connect once with ssh nas in a terminal.'});
    assert.deepEqual(error({exitCode: 255, stderr: 'user@nas: Permission denied (publickey).'}),
        {short: 'SSH refused', long: 'SSH login refused: no key was accepted.'});
    assert.deepEqual(error({exitCode: 255, stderr: 'ssh: Could not resolve hostname nas: Name or service not known'}),
        {short: 'no DNS', long: 'nas does not resolve.'});
    assert.deepEqual(error({exitCode: 255, stderr: 'first\nssh: connect to host nas port 22: Connection refused\n\n'}),
        {short: 'SSH error', long: 'ssh: connect to host nas port 22: Connection refused'});
    assert.deepEqual(error({exitCode: 255}), {short: 'SSH error', long: 'SSH failed with exit 255.'});
    assert.deepEqual(error({exitCode: 2, stderr: 'sh: oops\n'}), {short: 'error', long: 'sh: oops'});
    assert.deepEqual(error({exitCode: 1}), {short: 'error', long: 'Exited with 1.'});
    assert.deepEqual(error({}), {short: 'bad output', long: 'Unexpected output: is this Linux?'});
});
