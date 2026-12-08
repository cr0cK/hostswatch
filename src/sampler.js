// Decides when each device is sampled, and keeps each device's last values. Pure: the command,
// the timers, and the clock are injected, so node --test covers it.

import {computeRates} from './metrics.js';

export const MAX_RUNNING = 4;
export const RETRY_SECONDS = 30;

/**
 * Samples the target devices: at most one sample per device and MAX_RUNNING in all, the next one
 * a refresh interval after the previous ended, or RETRY_SECONDS after a failed one.
 *
 * Injected:
 * - collect(id): starts a sample, returns {result: Promise<{sample} | {error}>, kill()};
 * - setTimer(milliseconds, callback) and clearTimer(id);
 * - now(): milliseconds;
 * - intervalSeconds(): the refresh interval, read at each scheduling;
 * - menuOpen(), optional: whether the menu is open now. A sample that read no process
 *   (`sample.processesSkipped`) and ends without a failure while it is open is followed at once
 *   by the next one, since the details wait for the processes (MON2, Top processes);
 * - onChange(id): called after a device's state changed;
 * - release(id), optional: called when a device stops being sampled, so what its samples keep
 *   open between two of them (a stream) can go.
 */
export class Sampler {
    constructor({collect, setTimer, clearTimer, now, intervalSeconds, onChange, release, menuOpen}) {
        this._menuIsOpen = menuOpen ?? (() => false);
        this._collect = collect;
        this._release = release ?? (() => {});
        this._setTimer = setTimer;
        this._clearTimer = clearTimer;
        this._now = now;
        this._intervalSeconds = intervalSeconds;
        this._onChange = onChange;
        this._devices = new Map();
        this._targets = [];
        this._queue = new Set();
        this._running = 0;
        this._destroyed = false;
    }

    _device(id) {
        let device = this._devices.get(id);
        if (!device) {
            device = {
                handle: null, sequence: 0, timer: 0, lastEnd: null,
                sample: null, rates: null, error: null, updatedAt: null,
            };
            this._devices.set(id, device);
        }
        return device;
    }

    /**
     * The devices to sample, most important first: that order is the order in which samples
     * waiting for a free slot start. A device that stops being a target has its sample killed
     * and its timer removed, and keeps its values. `forgotten` are devices whose values are
     * dropped as `forget` does, in the same step: one that stays a target is sampled again at
     * once, in its place in the list and after the targets that left have freed their slots, so
     * it never starts and is killed at once.
     */
    setTargets(ids, forgotten = []) {
        if (this._destroyed)
            return;
        const previous = new Set(this._targets);
        this._targets = [...ids];
        const current = new Set(ids);
        const dropped = new Set(forgotten);
        for (const id of previous) {
            if (!current.has(id))
                this._stop(id);
        }
        for (const id of dropped) {
            // A device that left the targets was stopped above.
            if (current.has(id) || !previous.has(id))
                this._stop(id);
            this._devices.delete(id);
        }
        for (const id of ids) {
            if (!previous.has(id) || dropped.has(id))
                this._resume(id);
        }
        this._pump();
    }

    /**
     * A device that becomes a target again is sampled when its next sample is due: an interval
     * after its last success, RETRY_SECONDS after its last failure, at once when it has none.
     */
    _resume(id) {
        const device = this._devices.get(id);
        if (!device || device.lastEnd === null) {
            this._queue.add(id);
            return;
        }
        const delay = (device.error ? RETRY_SECONDS : this._intervalSeconds()) * 1000;
        const wait = device.lastEnd + delay - this._now();
        if (wait <= 0)
            this._queue.add(id);
        else
            this._schedule(id, device, wait);
    }

    _schedule(id, device, milliseconds) {
        this._clearDeviceTimer(device);
        device.timer = this._setTimer(milliseconds, () => {
            device.timer = 0;
            if (this._targets.includes(id)) {
                this._queue.add(id);
                this._pump();
            }
        });
    }

    /** Samples at once every target with no sample running whose last one ended over one interval ago. */
    menuOpened() {
        if (this._destroyed)
            return;
        const interval = this._intervalSeconds() * 1000;
        for (const id of this._targets) {
            const device = this._device(id);
            if (device.handle || this._queue.has(id))
                continue;
            if (device.lastEnd === null || this._now() - device.lastEnd > interval) {
                this._clearDeviceTimer(device);
                this._queue.add(id);
            }
        }
        this._pump();
    }

    /**
     * Kills a device's sample, removes its timer, and forgets its values and rate baseline; a
     * device that stays a target is sampled again at once.
     */
    forget(id) {
        this._stop(id);
        this._devices.delete(id);
        // A device that stays a target starts over: a first sample, at once.
        if (!this._destroyed && this._targets.includes(id)) {
            this._queue.add(id);
            this._pump();
        }
    }

    /**
     * A device's state: {sample, rates, error, updatedAt, stale, sampling}. `sample` is the last
     * successful one, `stale` true when the last sample failed after it, and `sampling` true while
     * a first sample runs or waits.
     */
    state(id) {
        const device = this._devices.get(id);
        if (!device) {
            // A target queued for its first sample has no entry yet but is waiting to be sampled.
            return {
                sample: null, rates: null, error: null, updatedAt: null, stale: false,
                sampling: this._queue.has(id),
            };
        }
        return {
            sample: device.sample,
            rates: device.rates,
            error: device.error,
            updatedAt: device.updatedAt,
            stale: device.sample !== null && device.error !== null,
            sampling: device.handle !== null || this._queue.has(id),
        };
    }

    destroy() {
        this._destroyed = true;
        for (const id of [...this._devices.keys()])
            this._stop(id);
        this._devices.clear();
        this._queue.clear();
    }

    _clearDeviceTimer(device) {
        if (device.timer)
            this._clearTimer(device.timer);
        device.timer = 0;
    }

    _stop(id) {
        this._queue.delete(id);
        const device = this._devices.get(id);
        if (device) {
            this._clearDeviceTimer(device);
            if (device.handle) {
                // A killed sample is not a failure: its reply is ignored.
                device.sequence++;
                const handle = device.handle;
                device.handle = null;
                this._running--;
                handle.kill();
            }
        }
        this._release(id);
    }

    _pump() {
        while (!this._destroyed && this._running < MAX_RUNNING && this._queue.size) {
            // The sample that has waited longest starts first: the queue keeps arrival order, and
            // targets added together arrive in the order of the list.
            const targets = new Set(this._targets);
            const id = [...this._queue].find(queued => targets.has(queued));
            if (id === undefined) {
                this._queue.clear();
                return;
            }
            this._queue.delete(id);
            this._start(id);
        }
    }

    _start(id) {
        const device = this._device(id);
        const sequence = ++device.sequence;
        const handle = this._collect(id);
        device.handle = handle;
        this._running++;
        handle.result.then(reply => {
            if (this._destroyed || this._devices.get(id) !== device || device.sequence !== sequence)
                return;
            device.handle = null;
            this._running--;
            device.lastEnd = this._now();
            if (reply.sample) {
                device.rates = computeRates(device.sample, reply.sample);
                device.sample = reply.sample;
                device.error = null;
                device.updatedAt = device.lastEnd;
            } else {
                device.error = reply.error;
            }
            if (reply.sample?.processesSkipped && this._menuIsOpen()) {
                // The menu opened while this sample ran without processes: the next is due now.
                this._queue.add(id);
            } else {
                const delay = reply.sample ? this._intervalSeconds() : RETRY_SECONDS;
                this._schedule(id, device, delay * 1000);
            }
            this._onChange(id);
            this._pump();
        });
        this._onChange(id);
    }
}
