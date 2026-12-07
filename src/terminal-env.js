// The host side of the terminal choice: the search path, the executable test, and GLib's shell-line
// parser, given to the pure choice of terminal.js. Shared by the extension and its preferences,
// which run in two processes and make the same choice from their own environment.

import GLib from 'gi://GLib';

/**
 * The environment of a terminal choice, read now: HOSTSWATCH_TERMINAL_PATH, when set, replaces
 * PATH for the automatic choice only (the headless runs point it at a directory of fakes).
 */
export function terminalEnvironment() {
    const searchPath = GLib.getenv('HOSTSWATCH_TERMINAL_PATH') ?? GLib.getenv('PATH') ?? '';
    return {
        // A relative entry means a directory of this process's own working directory: made
        // absolute here, since the terminal is spawned from the home directory. An absolute one
        // is left as written: canonicalizing would resolve `..` through a symlink.
        autoPath: searchPath.split(':').filter(Boolean)
            .map(directory => (directory.startsWith('/') ? directory : GLib.canonicalize_filename(directory, null))),
        isExecutable: path => GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE) &&
            !GLib.file_test(path, GLib.FileTest.IS_DIR),
        findProgram: name => GLib.find_program_in_path(name),
        parse: text => GLib.shell_parse_argv(text)[1],
    };
}
