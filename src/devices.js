// The device list read from `tailscale status --json`, device names, SSH targets, and the menu
// order. Pure: node --test covers it.

export const LOCAL_ID = 'local';
const SSH_TARGET = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ZERO_TIME = '0001-01-01T00:00:00Z';

/** A device's name: the first label of its DNSName, else its HostName, lowercased. */
export function deviceName(node) {
    const dns = typeof node?.DNSName === 'string' ? node.DNSName.split('.')[0] : '';
    const name = dns || (typeof node?.HostName === 'string' ? node.HostName : '');
    return name.toLowerCase();
}

/** Whether a name can be passed to ssh: it can never start with `-`, so never reads as an option. */
export function isSshTarget(name) {
    return SSH_TARGET.test(name);
}

/** What follows the first label of a DNS name: the tailnet's domain, or '' without one. */
function dnsSuffix(name) {
    if (typeof name !== 'string' || !name.includes('.'))
        return '';
    return name.slice(name.indexOf('.') + 1).toLowerCase();
}

function lastSeen(value) {
    if (typeof value !== 'string' || value === ZERO_TIME)
        return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
}

/**
 * Reads the result of `tailscale status --json`: {self, peers} when the backend runs, else
 * {reason}, the status line's reason, in the order of the spec's Errors.
 */
export function readStatus(result) {
    if (result.missing)
        return {reason: 'tailscale not found'};
    if (result.timedOut)
        return {reason: 'tailscale did not answer in 10 s'};
    let status;
    try {
        status = JSON.parse(result.stdout);
    } catch {
        status = null;
    }
    const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    if (isObject(status) && typeof status.BackendState === 'string' && status.BackendState !== 'Running')
        return {reason: `Tailscale is ${status.BackendState}`};
    if (result.exitCode === 0 && isObject(status) && isObject(status.Self) && status.BackendState === 'Running') {
        const tailnet = dnsSuffix(status.Self.DNSName);
        const peers = [];
        for (const peer of Object.values(isObject(status.Peer) ? status.Peer : {})) {
            // A peer with a Location is a relay of a VPN provider (Mullvad), not a device of the tailnet.
            if (!isObject(peer) || typeof peer.ID !== 'string' || !peer.ID || isObject(peer.Location))
                continue;
            peers.push({
                id: peer.ID,
                name: deviceName(peer),
                os: typeof peer.OS === 'string' ? peer.OS : '',
                online: peer.Online === true,
                lastSeen: lastSeen(peer.LastSeen),
                // A device shared in from another tailnet belongs to someone else: never logged into.
                shared: peer.ShareeNode === true ||
                    (tailnet !== '' && ![tailnet, ''].includes(dnsSuffix(peer.DNSName))),
            });
        }
        return {self: {id: status.Self.ID ?? null, name: deviceName(status.Self)}, peers};
    }
    if (result.exitCode === 0)
        return {reason: 'unexpected tailscale output'};
    const lines = (result.stderr ?? '').split('\n').map(line => line.trim()).filter(Boolean);
    return {reason: lines.length ? lines[lines.length - 1] : `tailscale exited with ${result.exitCode}`};
}

function byName(a, b) {
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * The devices of the menu, in its order: this device, the pinned devices in pin order, the other
 * watchable ones, the other online ones, then the offline ones, by name within each group.
 * `status` is what readStatus returned; `localName` names this device when Tailscale fails;
 * `pins` is the pinned [id, name] pairs. Each device is {id, name, local, online, os, lastSeen,
 * shared, watchable, pinned}; this device's id is always LOCAL_ID.
 */
export function deviceList(status, localName, pins) {
    const local = {
        id: LOCAL_ID, name: status.self?.name || localName, local: true, online: true, os: 'linux',
        lastSeen: null, shared: false, watchable: true, pinned: false,
    };
    const pinOrder = new Map(pins.map(([id], index) => [id, index]));
    const peers = (status.peers ?? [])
        .filter(peer => peer.id !== status.self?.id)
        .map(peer => ({
            ...peer,
            local: false,
            watchable: peer.online && peer.os === 'linux' && !peer.shared && isSshTarget(peer.name),
            pinned: pinOrder.has(peer.id),
        }));
    const group = device => {
        if (device.pinned)
            return 0;
        if (device.watchable)
            return 1;
        return device.online ? 2 : 3;
    };
    peers.sort((a, b) => group(a) - group(b) ||
        (a.pinned ? pinOrder.get(a.id) - pinOrder.get(b.id) : byName(a, b)));
    return [local, ...peers];
}

export const MAX_PINS = 5;

/** The pins with a device added at the end, unless already there or MAX_PINS are pinned. */
export function pinDevice(pins, id, name) {
    if (pins.some(([pinned]) => pinned === id) || pins.length >= MAX_PINS)
        return pins;
    return [...pins, [id, name]];
}

/** Stored pins as the extension reads them: each ID once, never this device's, at most MAX_PINS. */
export function normalizePins(pins) {
    const seen = new Set([LOCAL_ID]);
    return pins.filter(([id]) => !seen.has(id) && seen.add(id)).slice(0, MAX_PINS);
}

export function unpinDevice(pins, id) {
    return pins.filter(([pinned]) => pinned !== id);
}

/** The pins with each stored name refreshed from the list; the same array when nothing changed. */
export function renamePins(pins, devices) {
    const names = new Map(devices.filter(d => !d.local).map(d => [d.id, d.name]));
    let changed = false;
    const renamed = pins.map(([id, name]) => {
        const current = names.get(id);
        if (current && current !== name) {
            changed = true;
            return [id, current];
        }
        return [id, name];
    });
    return changed ? renamed : pins;
}
