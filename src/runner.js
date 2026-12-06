import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const OVERRIDE_VARIABLE = 'HOSTSWATCH_TIMEOUT_SECONDS';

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
    }

    /** The absolute path of a program on PATH, or null. */
    static find(program) {
        return GLib.find_program_in_path(program);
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

        const limitMs = Math.round((this._override ?? timeoutSeconds) * 1000);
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

    /** Kills every running command; their results are settled, and callers ignore them. */
    destroy() {
        this._destroyed = true;
        for (const call of [...this._calls])
            this._end(call);
    }
}
