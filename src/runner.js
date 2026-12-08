import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const OVERRIDE_VARIABLE = 'HOSTSWATCH_TIMEOUT_SECONDS';
const CHUNK_BYTES = 65536;
// The bytes of stderr a stream keeps, from its end: enough for the error texts, which read its
// last line.
const STDERR_KEEP = 4096;

const MAX_PENDING_BYTES = 64 * 1024;

/** Concatenates two byte arrays. */
function concat(a, b) {
    const all = new Uint8Array(a.length + b.length);
    all.set(a);
    all.set(b, a.length);
    return all;
}

/**
 * Decodes UTF-8 chunks into text that ends at a line end, keeping the rest for the next chunk,
 * so a character split across two chunks is decoded whole: GJS's TextDecoder has no `stream`
 * option. A newline byte is never part of a multibyte character.
 */
function lineDecoder() {
    const decoder = new TextDecoder();
    let pending = new Uint8Array(0);
    return bytes => {
        const all = concat(pending, bytes);
        let end = all.lastIndexOf(10) + 1;
        // A line longer than any of the script's is passed on unfinished, so its bytes are not
        // copied again at each chunk; the block splitter drops it.
        if (all.length - end > MAX_PENDING_BYTES)
            end = all.length;
        pending = all.slice(end);
        return decoder.decode(all.subarray(0, end));
    };
}

/** Closes a pipe that has no read pending, so its descriptor does not wait for the GC. */
function closePipe(pipe) {
    try {
        pipe.close(null);
    } catch {
        // Already closed.
    }
}

/**
 * Reads a pipe chunk by chunk until its end, without blocking: onChunk(bytes) for each chunk,
 * then onEnd(), unless the read is cancelled. The pipe is closed once its reads are over.
 */
function readChunks(pipe, cancellable, onChunk, onEnd) {
    pipe.read_bytes_async(CHUNK_BYTES, GLib.PRIORITY_DEFAULT, cancellable, (_pipe, asyncResult) => {
        let bytes;
        try {
            bytes = pipe.read_bytes_finish(asyncResult);
        } catch (error) {
            closePipe(pipe);
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                onEnd();
            return;
        }
        if (bytes.get_size() === 0) {
            closePipe(pipe);
            onEnd();
            return;
        }
        onChunk(bytes.toArray());
        readChunks(pipe, cancellable, onChunk, onEnd);
    });
}

/**
 * Runs commands without a shell, each with its own time limit, and kills every one still running
 * on destroy(). start() never rejects: its result is {missing, spawnError, timedOut, exitCode,
 * stdout, stderr}, where missing means the executable was not found and timedOut that the time
 * limit settled the call. A time limit settles the result at once, whether or not the process
 * has exited and its pipes closed: a child it left behind can hold them open. start() returns
 * {result, kill()}, kill() ending the one command and settling its result as killed.
 *
 * The environment variable HOSTSWATCH_TIMEOUT_SECONDS replaces every time limit; the headless
 * tests lower it.
 */
export class CommandRunner {
    constructor() {
        this._calls = new Set();
        this._destroyed = false;
        const override = Number(GLib.getenv(OVERRIDE_VARIABLE));
        this._override = Number.isFinite(override) && override > 0 ? override : null;
        this._streams = new Set();
    }

    /** A time limit in seconds, or its replacement by HOSTSWATCH_TIMEOUT_SECONDS. */
    timeLimit(seconds) {
        return this._override ?? seconds;
    }

    /**
     * The absolute path of a program on PATH, or null. HOSTSWATCH_COMMAND_PATH, when set, replaces
     * PATH (the headless runs point it at a directory of fakes, so the host's own `tailscale` is
     * never found).
     */
    static find(program) {
        const searchPath = GLib.getenv('HOSTSWATCH_COMMAND_PATH');
        if (searchPath === null)
            return GLib.find_program_in_path(program);
        for (const directory of searchPath.split(':').filter(Boolean)) {
            // A relative entry is a directory of this process's working directory.
            const base = directory.startsWith('/') ? directory : GLib.canonicalize_filename(directory, null);
            const path = GLib.build_filenamev([base, program]);
            const executable = GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE);
            if (executable && !GLib.file_test(path, GLib.FileTest.IS_DIR))
                return path;
        }
        return null;
    }

    start(argv, timeoutSeconds) {
        const result = {
            missing: false, spawnError: null, timedOut: false, killed: false,
            exitCode: -1, stdout: '', stderr: '',
        };
        const idle = {result: Promise.resolve(result), kill() {}};
        if (this._destroyed)
            return idle;
        if (!argv[0]) {
            result.missing = true;
            return idle;
        }

        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_PIPE,
        });
        let process;
        try {
            process = launcher.spawnv(argv);
        } catch (error) {
            result.missing = error.matches?.(GLib.SpawnError, GLib.SpawnError.NOENT) ?? false;
            if (!result.missing)
                result.spawnError = error.message;
            return idle;
        }

        const call = {process, cancellable: new Gio.Cancellable(), timeoutId: 0, settle: null};
        this._calls.add(call);
        const promise = new Promise(resolve => {
            call.settle = () => {
                if (!this._calls.delete(call))
                    return;
                if (call.timeoutId)
                    GLib.Source.remove(call.timeoutId);
                call.timeoutId = 0;
                resolve(result);
            };
        });

        const limitMs = Math.round(this.timeLimit(timeoutSeconds) * 1000);
        call.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, limitMs, () => {
            call.timeoutId = 0;
            result.timedOut = true;
            this._end(call);
            return GLib.SOURCE_REMOVE;
        });

        // An empty stdin: the commands read nothing, and ssh then sees end of input.
        process.communicate_utf8_async('', call.cancellable, (subprocess, asyncResult) => {
            try {
                const [, stdout, stderr] = subprocess.communicate_utf8_finish(asyncResult);
                result.stdout = stdout ?? '';
                result.stderr = stderr ?? '';
                result.exitCode = subprocess.get_if_exited() ? subprocess.get_exit_status() : -1;
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    result.stderr = error.message;
            }
            call.settle();
        });
        return {
            result: promise,
            kill: () => {
                if (!this._calls.has(call))
                    return;
                result.killed = true;
                this._end(call);
            },
        };
    }

    // Kills a call's process, stops reading its pipes, and settles its result now.
    _end(call) {
        call.process.force_exit();
        call.cancellable.cancel();
        call.settle();
    }

    /**
     * Runs a command that keeps running, and reads its output as it comes: onText(text) for
     * each chunk of stdout, then onEnd({missing, spawnError, exitCode, stderr}) once, when the
     * process has exited and closed its pipes, or could not start. It has no time limit: the
     * caller kills it with the returned kill(), after which onEnd is never called.
     */
    stream(argv, onText, onEnd) {
        const info = {missing: false, spawnError: null, exitCode: -1, stderr: ''};
        const idle = {kill() {}};
        if (this._destroyed)
            return idle;
        if (!argv[0]) {
            onEnd({...info, missing: true});
            return idle;
        }
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_PIPE,
        });
        let process;
        try {
            process = launcher.spawnv(argv);
        } catch (error) {
            const missing = error.matches?.(GLib.SpawnError, GLib.SpawnError.NOENT) ?? false;
            onEnd({...info, missing, spawnError: missing ? null : error.message});
            return idle;
        }
        // An empty stdin, as start() gives: ssh then sees end of input.
        process.get_stdin_pipe().close(null);

        const cancellable = new Gio.Cancellable();
        const call = {
            kill: () => {
                if (!this._streams.delete(call))
                    return;
                process.force_exit();
                cancellable.cancel();
            },
        };
        this._streams.add(call);
        // The end needs stdout and stderr closed, and the exit status.
        let waiting = 3;
        let stderr = new Uint8Array(0);
        const done = () => {
            if (--waiting > 0 || !this._streams.delete(call))
                return;
            info.stderr = new TextDecoder().decode(stderr);
            onEnd(info);
        };
        const decode = lineDecoder();
        readChunks(process.get_stdout_pipe(), cancellable, bytes => onText(decode(bytes)), done);
        readChunks(process.get_stderr_pipe(), cancellable, bytes => {
            stderr = concat(stderr, bytes).slice(-STDERR_KEEP);
        }, done);
        process.wait_async(cancellable, (_process, asyncResult) => {
            try {
                process.wait_finish(asyncResult);
            } catch {
                return; // cancelled: killed
            }
            info.exitCode = process.get_if_exited() ? process.get_exit_status() : -1;
            done();
        });
        return {kill: call.kill};
    }

    /** Kills every running command; their results are settled, and callers ignore them. */
    destroy() {
        this._destroyed = true;
        for (const call of [...this._calls])
            this._end(call);
        for (const call of [...this._streams])
            call.kill();
    }
}
