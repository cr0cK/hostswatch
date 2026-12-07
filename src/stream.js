// The long-lived sample streams of the other devices: STREAM_SCRIPT runs in a loop on a device
// over one SSH connection, and each block of its output, up to its `@@end` line, is one sample.
// Pure: the process and the timers are injected, so node --test covers it.

// A sample is a few kilobytes: a block that grows past this (a forced command that prints forever)
// is dropped up to its `@@end` line, and the sample waiting on it times out, instead of growing in
// the Shell's memory.
const MAX_BLOCK_CHARS = 1024 * 1024;
const MAX_END_LINE_CHARS = 64;

/** Splits a stream's output, chunk by chunk, into blocks that each end with an `@@end` line. */
export class BlockSplitter {
    constructor() {
        this._partial = '';
        this._lines = [];
        this._size = 0;
        this._dropping = false;
        this._inLongLine = false;
    }

    /** Adds a chunk of output; returns the blocks it completes, oldest first. */
    push(chunk) {
        const blocks = [];
        // The rest of a line dropped unfinished is part of it, never a line of its own.
        if (this._inLongLine) {
            const newline = chunk.indexOf('\n');
            if (newline < 0)
                return blocks;
            chunk = chunk.slice(newline + 1);
            this._inLongLine = false;
        }
        const lines = (this._partial + chunk).split('\n');
        this._partial = lines.pop();
        for (const line of lines) {
            // An end line is short: a long line that trims to `@@end` is output to drop, not an end.
            const end = line.length <= MAX_END_LINE_CHARS && line.startsWith('@@') && line.slice(2).trim() === 'end';
            if (this._dropping) {
                this._dropping = !end;
                continue;
            }
            this._lines.push(line);
            this._size += line.length + 1;
            if (end) {
                blocks.push(`${this._lines.join('\n')}\n`);
                this._clear();
            } else if (this._size > MAX_BLOCK_CHARS) {
                this._drop();
            }
        }
        if (this._size + this._partial.length > MAX_BLOCK_CHARS) {
            this._partial = '';
            this._inLongLine = true;
            this._drop();
        }
        return blocks;
    }

    _clear() {
        this._lines = [];
        this._size = 0;
    }

    /** Drops the block being read, and what follows up to its `@@end` line included. */
    _drop() {
        this._clear();
        this._dropping = true;
    }
}

/**
 * One stream per device, opened by the first sample asked of it and kept open between samples.
 *
 * Injected: setTimer(milliseconds, callback), clearTimer(id), and now(): milliseconds on a clock
 * that keeps counting while the machine is suspended, to age the blocks kept between samples.
 */
export class Streams {
    constructor({setTimer, clearTimer, now}) {
        this._setTimer = setTimer;
        this._clearTimer = clearTimer;
        this._now = now;
        this._streams = new Map();
    }

    /**
     * The next sample of a device: {result, kill()}. result resolves with {text}, the newest
     * block received since the previous sample if it is at most maxAgeMs old, else the next one;
     * with {end}, how the stream ended on its own, at once even when a block came before the
     * end, so values that may be from before a suspend are never shown as new; or with
     * {timedOut: true} when no block came in timeoutMs, which closes the stream. The next sample
     * after an end or a time limit opens a new stream. A stream opened with another key
     * (another SSH target or interval) is closed first. kill() closes the stream.
     *
     * open(onText, onEnd) starts the stream's process and returns {kill()}: onText(text) gets
     * its output as it comes, onEnd(info) is called once when it ends on its own.
     */
    next(id, key, timeoutMs, maxAgeMs, open) {
        let stream = this._streams.get(id);
        if (stream && stream.key !== key) {
            this.close(id);
            stream = null;
        }
        stream ??= this._open(id, key, open);
        const result = new Promise(resolve => {
            const block = stream.block;
            stream.block = null;
            if (stream.end) {
                this.close(id);
                resolve({end: stream.end});
            } else if (block && this._now() - block.at <= maxAgeMs) {
                resolve({text: block.text});
            } else {
                stream.waiter = resolve;
                stream.timer = this._setTimer(timeoutMs, () => {
                    stream.timer = 0;
                    this.close(id);
                    resolve({timedOut: true});
                });
            }
        });
        return {result, kill: () => this._close(id, stream)};
    }

    _open(id, key, open) {
        const stream = {
            key, splitter: new BlockSplitter(), block: null, end: null, waiter: null, timer: 0, handle: null,
        };
        this._streams.set(id, stream);
        const handle = open(text => this._text(id, stream, text), info => this._ended(id, stream, info));
        // A process that could not start has ended already.
        if (!stream.end)
            stream.handle = handle;
        return stream;
    }

    _text(id, stream, text) {
        if (this._streams.get(id) !== stream)
            return;
        // Of the blocks of one chunk, only the newest counts.
        const block = stream.splitter.push(text).pop();
        if (block === undefined)
            return;
        const resolve = stream.waiter;
        if (!resolve) {
            stream.block = {text: block, at: this._now()};
            return;
        }
        stream.waiter = null;
        this._clearStreamTimer(stream);
        resolve({text: block});
    }

    _ended(id, stream, info) {
        if (this._streams.get(id) !== stream)
            return;
        stream.handle = null;
        stream.end = info;
        const resolve = stream.waiter;
        if (resolve) {
            this.close(id);
            resolve({end: info});
        }
    }

    _clearStreamTimer(stream) {
        if (stream.timer)
            this._clearTimer(stream.timer);
        stream.timer = 0;
    }

    _close(id, stream) {
        if (this._streams.get(id) !== stream)
            return;
        this._streams.delete(id);
        this._clearStreamTimer(stream);
        stream.waiter = null;
        const handle = stream.handle;
        stream.handle = null;
        handle?.kill();
    }

    /** Kills a device's stream and drops what it received; a sample waiting on it never settles. */
    close(id) {
        const stream = this._streams.get(id);
        if (stream)
            this._close(id, stream);
    }

    destroy() {
        for (const id of [...this._streams.keys()])
            this.close(id);
    }
}
