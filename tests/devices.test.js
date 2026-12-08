import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {
    addSshDevice, deviceList, deviceName, hasSshDestination, isSshName, isSshTarget, LOCAL_ID, MAX_PINS,
    normalizePins, normalizeSshDevices, pinDevice, pruneSshPins, readStatus, renamePins, sshDeviceId,
    statusLine, unpinDevice,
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
    assert.deepEqual(readStatus({missing: true}), {reason: 'tailscale not found', missing: true});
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

test('SSH names: letters, digits, - and ., case kept, never an option', () => {
    for (const name of ['forge', 'forge-remote', 'nas.home.example.org', '100.64.0.20', 'Lab', 'lab', 'a', '0x', 'a.b-c'])
        assert.ok(isSshName(name), name);
    for (const name of ['', '-oProxyCommand=x', '-forge', '.forge', 'user@host', 'host:22', 'my host', 'a b', 'for\nge',
        "it's", 'forge$x', 'forge;ls', '[::1]', 'forgé', ' forge', 'forge '])
        assert.ok(!isSshName(name), JSON.stringify(name));
    assert.ok(!isSshName(undefined) && !isSshName(null) && !isSshName(42));
    assert.ok(isSshName('a'.repeat(253)));
    assert.ok(!isSshName('a'.repeat(254)));
    assert.equal(sshDeviceId('Lab'), 'ssh:Lab');
});

test('stored SSH devices are read with each valid name once, ten at most', () => {
    assert.deepEqual(normalizeSshDevices(['forge', 'forge', 'Forge', 'user@x', '-bad', 'lab']), ['forge', 'Forge', 'lab']);
    const many = Array.from({length: 14}, (_, i) => `h${i}`);
    assert.deepEqual(normalizeSshDevices(['bad name', ...many]), many.slice(0, 10));
    assert.deepEqual(normalizeSshDevices(null), []);
    assert.deepEqual(normalizeSshDevices([1, 'ok', {}]), ['ok']);
});

test('adding an SSH device: trimmed, at the end, or why not', () => {
    assert.deepEqual(addSshDevice(['forge'], '  lab.example.org  '), {names: ['forge', 'lab.example.org']});
    assert.deepEqual(addSshDevice(['forge'], 'Forge'), {names: ['forge', 'Forge']}, 'case makes another device');
    assert.deepEqual(addSshDevice(['forge'], '   '), {ignored: true});
    assert.deepEqual(addSshDevice(['forge'], ''), {ignored: true});
    assert.deepEqual(addSshDevice(['forge'], 'forge'), {error: 'duplicate'});
    assert.deepEqual(addSshDevice(['forge'], 'user@forge'), {error: 'invalid'});
    assert.deepEqual(addSshDevice(['forge'], 'forge:22'), {error: 'invalid'});
    assert.deepEqual(addSshDevice(['forge'], 'a'.repeat(254)), {error: 'invalid'});
    assert.deepEqual(addSshDevice(['forge'], 'a'.repeat(253)), {names: ['forge', 'a'.repeat(253)]});
    const ten = Array.from({length: 10}, (_, i) => `h${i}`);
    assert.deepEqual(addSshDevice(ten, 'extra'), {error: 'full'});
    assert.deepEqual(addSshDevice([...ten, 'h11'], 'extra'), {error: 'full'}, 'a stored value past ten counts as ten');
    assert.deepEqual(addSshDevice(['bad name', 'forge'], 'lab'), {names: ['forge', 'lab']}, 'written as it is read');
});

test('the list holds the SSH devices, watchable, sorted by name among the watchable ones', () => {
    const status = readStatus(ok(STATUS));
    const list = deviceList(status, 'host', [], ['zeta', 'Alpha', 'nas-lan']);
    assert.deepEqual(list.map(d => d.name),
        ['atlas', 'Alpha', 'agent-01', 'build-box', 'nas', 'nas-lan', 'zeta', 'my mac', 'pixel', 'old-laptop']);
    const ssh = list.find(d => d.id === 'ssh:zeta');
    assert.deepEqual(ssh, {
        id: 'ssh:zeta', name: 'zeta', local: false, online: true, os: 'linux', lastSeen: null, shared: false,
        watchable: true, pinned: false, ssh: true,
    });
    assert.deepEqual(list.filter(d => d.ssh).map(d => d.id), ['ssh:Alpha', 'ssh:nas-lan', 'ssh:zeta']);
});

test('a tailnet device and an SSH device of the same name are both listed, the tailnet one first', () => {
    const status = readStatus(ok(STATUS));
    const list = deviceList(status, 'host', [], ['nas']);
    const nas = list.filter(d => d.name === 'nas');
    assert.deepEqual(nas.map(d => [d.id, d.ssh]), [['nDEV2', false], ['ssh:nas', true]]);
    assert.equal(list.indexOf(nas[0]) + 1, list.indexOf(nas[1]));
});

test('an SSH device named like this device is listed like any other', () => {
    const list = deviceList(readStatus(ok(STATUS)), 'host', [], ['atlas']);
    assert.deepEqual(list.filter(d => d.name === 'atlas').map(d => [d.id, d.local, d.ssh]),
        [[LOCAL_ID, true, false], ['ssh:atlas', false, true]]);
});

test('pinned SSH devices keep the pin order; a pin of a tailnet device is not an SSH one', () => {
    const status = readStatus(ok(STATUS));
    const list = deviceList(status, 'host', [['ssh:zeta', 'zeta'], ['nDEV2', 'nas'], ['ssh:nas', 'nas']], ['nas', 'zeta']);
    assert.deepEqual(list.slice(1, 4).map(d => d.id), ['ssh:zeta', 'nDEV2', 'ssh:nas']);
    assert.ok(list.slice(1, 4).every(d => d.pinned));
    const unpinned = deviceList(status, 'host', [['nDEV2', 'nas']], ['nas']);
    assert.deepEqual(unpinned.filter(d => d.name === 'nas').map(d => d.pinned), [true, false]);
});

test('when tailscale fails the SSH devices stay listed', () => {
    const list = deviceList({reason: 'Tailscale is Stopped', peers: []}, 'host', [['ssh:b', 'b']], ['a', 'b']);
    assert.deepEqual(list.map(d => d.name), ['host', 'b', 'a']);
    assert.ok(list.slice(1).every(d => d.watchable && d.ssh));
});

test('the status line hides only when tailscale is not found and an SSH device is declared', () => {
    const missing = readStatus({missing: true});
    assert.equal(statusLine(missing, 0), 'Tailscale unavailable: tailscale not found');
    assert.equal(statusLine(missing, 1), null);
    const stopped = readStatus(ok('{"BackendState": "Stopped", "Self": {}}'));
    assert.equal(statusLine(stopped, 2), 'Tailscale unavailable: Tailscale is Stopped');
    const failed = readStatus({exitCode: 1, stdout: '', stderr: 'tailscale not found in the sandbox\n'});
    assert.equal(statusLine(failed, 1), 'Tailscale unavailable: tailscale not found in the sandbox', 'never read from a text');
    assert.equal(statusLine(readStatus({timedOut: true, exitCode: -1, stdout: ''}), 1),
        'Tailscale unavailable: tailscale did not answer in 10 s');
    assert.equal(statusLine({reason: null, peers: []}, 0), null);
});

test('a pin whose SSH device is no longer declared goes; the others stay', () => {
    const pins = [['ssh:forge', 'forge'], ['nDEV2', 'nas'], ['ssh:lab', 'lab']];
    assert.deepEqual(pruneSshPins(pins, ['lab']), [['nDEV2', 'nas'], ['ssh:lab', 'lab']]);
    assert.deepEqual(pruneSshPins(pins, []), [['nDEV2', 'nas']]);
    assert.equal(pruneSshPins(pins, ['forge', 'lab']), pins, 'the same array when nothing goes');
    // A tailnet device named like a declared SSH device is another ID: its pin is left as it is.
    const tailnet = [['nDEV2', 'nas']];
    assert.equal(pruneSshPins(tailnet, ['nas']), tailnet);
    assert.equal(pruneSshPins(tailnet, []), tailnet);
    assert.deepEqual(pruneSshPins([['ssh:Lab', 'Lab']], ['lab']), [], 'case is part of the name');
});

test('an SSH device\'s name is checked as an SSH name, a tailnet device\'s as an SSH target', () => {
    assert.ok(hasSshDestination({local: true, name: 'anything at all'}));
    assert.ok(hasSshDestination({ssh: true, name: 'Lab.example.org'}));
    assert.ok(!hasSshDestination({ssh: true, name: '-oProxyCommand=x'}));
    assert.ok(!hasSshDestination({ssh: false, name: 'Lab.example.org'}));
    assert.ok(hasSshDestination({ssh: false, name: 'nas'}));
});
