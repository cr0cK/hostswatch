import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {
    deviceList, deviceName, isSshTarget, LOCAL_ID, MAX_PINS, normalizePins, pinDevice, readStatus, renamePins,
    unpinDevice,
} from '../src/devices.js';

const STATUS = readFileSync(new URL('./fixtures/status.json', import.meta.url), 'utf8');
const ok = stdout => ({missing: false, timedOut: false, exitCode: 0, stdout, stderr: ''});

test('names come from the first DNS label, else the host name, lowercased', () => {
    assert.equal(deviceName({DNSName: 'nas.tail1234.ts.net.', HostName: 'NAS-box'}), 'nas');
    assert.equal(deviceName({DNSName: '', HostName: 'My Mac'}), 'my mac');
    assert.equal(deviceName({HostName: 'Build-Box'}), 'build-box');
    assert.equal(deviceName({}), '');
});

test('only plain DNS labels are SSH targets', () => {
    assert.ok(isSshTarget('nas'));
    assert.ok(isSshTarget('agent-01'));
    assert.ok(!isSshTarget('-oProxyCommand=x'));
    assert.ok(!isSshTarget('my mac'));
    assert.ok(!isSshTarget('Nas'));
    assert.ok(!isSshTarget(''));
    assert.ok(!isSshTarget('a'.repeat(64)));
});

test('reads the device list', () => {
    const status = readStatus(ok(STATUS));
    assert.equal(status.self.id, 'nSELF');
    assert.equal(status.self.name, 'atlas');
    assert.equal(status.peers.length, 6);
    const nas = status.peers.find(p => p.name === 'nas');
    assert.deepEqual(nas, {
        id: 'nDEV2', name: 'nas', os: 'linux', online: true, lastSeen: Date.parse('2026-12-03T10:00:00Z'), shared: false,
    });
});

test('ignores peers without an ID, and reads missing fields as empty', () => {
    const status = readStatus(ok(JSON.stringify({
        BackendState: 'Running', Self: {ID: 'nSELF', DNSName: 'atlas.x.'},
        Peer: {a: {HostName: 'no-id'}, b: {ID: 'n1', HostName: 'bare', LastSeen: '0001-01-01T00:00:00Z'}},
    })));
    assert.deepEqual(status.peers, [{id: 'n1', name: 'bare', os: '', online: false, lastSeen: null, shared: false}]);
});

test('the status line reasons, in order', () => {
    assert.deepEqual(readStatus({missing: true}), {reason: 'tailscale not found'});
    assert.deepEqual(readStatus({timedOut: true, exitCode: -1, stdout: ''}), {reason: 'tailscale did not answer in 10 s'});
    assert.deepEqual(readStatus(ok('{"BackendState": "Stopped", "Self": {}}')), {reason: 'Tailscale is Stopped'});
    assert.deepEqual(readStatus(ok('[]')), {reason: 'unexpected tailscale output'});
    assert.deepEqual(readStatus(ok('{"BackendState": "Running"}')), {reason: 'unexpected tailscale output'});
    assert.deepEqual(readStatus({exitCode: 1, stdout: '', stderr: 'boom\nfailed to connect to local tailscaled\n'}),
        {reason: 'failed to connect to local tailscaled'});
    assert.deepEqual(readStatus({exitCode: 3, stdout: '', stderr: ''}), {reason: 'tailscale exited with 3'});
});

test('the menu order: this device, pinned in pin order, watchable, online, offline', () => {
    const status = readStatus(ok(STATUS));
    const pins = [['nDEV2', 'nas'], ['nDEV1', 'agent-01']];
    const list = deviceList(status, 'host', pins);
    assert.deepEqual(list.map(d => d.name), ['atlas', 'nas', 'agent-01', 'build-box', 'my mac', 'pixel', 'old-laptop']);
    assert.equal(list[0].id, LOCAL_ID);
    assert.ok(list[0].local && list[0].watchable);
    const byName = Object.fromEntries(list.map(d => [d.name, d]));
    assert.ok(byName['build-box'].watchable);
    assert.ok(!byName.pixel.watchable, 'not Linux');
    assert.ok(!byName['my mac'].watchable, 'not an SSH target');
    assert.ok(!byName['old-laptop'].watchable, 'offline');
    assert.ok(byName.nas.pinned && !byName['build-box'].pinned);
});

test('a device shared in from another tailnet is never watched', () => {
    const json = JSON.parse(STATUS);
    json.Peer.k7 = {ID: 'nDEV7', DNSName: 'lab.other5678.ts.net.', OS: 'linux', Online: true};
    json.Peer.k8 = {ID: 'nDEV8', DNSName: 'box.tail1234.ts.net.', OS: 'linux', Online: true, ShareeNode: true};
    const list = deviceList(readStatus(ok(JSON.stringify(json))), 'host', []);
    for (const name of ['lab', 'box']) {
        const device = list.find(d => d.name === name);
        assert.ok(device.shared && !device.watchable, name);
    }
    assert.ok(!list.find(d => d.name === 'nas').shared);
});

test('relays of a VPN provider are not listed', () => {
    const json = JSON.parse(STATUS);
    json.Peer.k9 = {ID: 'nM1', DNSName: 'se-sto-wg-001.mullvad.ts.net.', OS: 'linux', Online: true,
        Location: {Country: 'Sweden', City: 'Stockholm'}};
    assert.ok(!readStatus(ok(JSON.stringify(json))).peers.some(p => p.id === 'nM1'));
});

test('stored pins are read once each, five at most', () => {
    const stored = [['a', 'a'], [LOCAL_ID, 'x'], ['b', 'b'], ['a', 'x'], ['c', 'c'], ['d', 'd'], ['e', 'e'], ['f', 'f']];
    assert.deepEqual(normalizePins(stored).map(([id]) => id), ['a', 'b', 'c', 'd', 'e']);
});

test('without Tailscale, the list is this device named by the host name', () => {
    assert.deepEqual(deviceList({reason: 'tailscale not found'}, 'host', [['n1', 'nas']]).map(d => d.name), ['host']);
});

test('pins: at most five, no duplicate, unpin, renames', () => {
    let pins = [];
    for (let i = 0; i < 7; i++)
        pins = pinDevice(pins, `n${i}`, `d${i}`);
    assert.equal(pins.length, MAX_PINS);
    assert.equal(pinDevice(pins, 'n0', 'x'), pins);
    pins = unpinDevice(pins, 'n2');
    assert.deepEqual(pins.map(([id]) => id), ['n0', 'n1', 'n3', 'n4']);
    const devices = [{id: 'n1', name: 'renamed', local: false}, {id: LOCAL_ID, name: 'atlas', local: true}];
    const renamed = renamePins(pins, devices);
    assert.deepEqual(renamed[1], ['n1', 'renamed']);
    assert.equal(renamePins(renamed, devices), renamed, 'unchanged pins keep their array');
});
