// What Open htop runs, and in which terminal: the two fixed scripts, the terminal choice, and the
// argument arrays. Pure: the search path, the executable test, and the shell-line parser
// (GLib.shell_parse_argv in the Shell) are injected, so node --test covers it.

/**
 * What the terminal runs, with the command as its positional arguments: a failure (`ssh` exits
 * with 255 when it cannot log in) keeps the window open until the user has read it, and the
 * program always exits 0, so a terminal that reports its program's status never reads as a
 * failed start. Fixed, and passed as an argument of `sh -c`, never joined into a string.
 */
export const HOLD_SCRIPT = '"$@"; s=$?; [ "$s" -eq 0 ] || { printf \'\\n%s exited with %s. ' +
    'Press Enter to close.\\n\' "$1" "$s"; read -r _; }; exit 0';

/**
 * htop sorted by memory; without htop, procps top sorted by memory, largest first; without that
 * option (BusyBox), plain top. Fixed, and without a single quote, since a remote device's
 * wrapper quotes the whole script in single quotes.
 */
export const HTOP_SCRIPT = 'export LC_ALL=C; command -v htop >/dev/null 2>&1 && exec htop ' +
    '--sort-key PERCENT_MEM; top -o +%MEM 2>/dev/null || exec top';

/** The terminals tried in this order, with the arguments that come before the program. */
export const TERMINALS = [
    {program: 'xdg-terminal-exec', args: []},
    {program: 'ptyxis', args: ['--new-window', '--']},
    {program: 'gnome-terminal', args: ['--']},
    {program: 'kgx', args: ['--']},
];

/** An exit observed later than this after the start is the window closing, whatever its status. */
export const START_WATCH_MS = 5000;

/** Whether a terminal that exited with a failure `elapsedMs` after its start could not open. */
export function failedToOpen(elapsedMs) {
    return elapsedMs <= START_WATCH_MS;
}

/** The first executable named `name` in the absolute directories of `searchPath`, or null. */
export function findInPath(searchPath, name, isExecutable) {
    for (const directory of (searchPath ?? '').split(':')) {
        // An empty or relative entry would mean the current directory, which is not the one the
        // terminal runs in: only absolute directories are searched, so the path found is absolute.
        if (!directory.startsWith('/'))
            continue;
        const path = `${directory.replace(/\/+$/, '')}/${name}`;
        if (isExecutable(path))
            return path;
    }
    return null;
}

/** The first terminal of the table on the automatic search path: {argv, name, command}, or null. */
export function automaticTerminal({autoPath, isExecutable}) {
    for (const {program, args} of TERMINALS) {
        const path = findInPath(autoPath, program, isExecutable);
        if (path)
            return {argv: [path, ...args], name: program, command: [program, ...args].join(' ')};
    }
    return null;
}

/**
 * The terminal to open: {argv, name, command}, or {argv: null, error} when there is none, where
 * `error` is the reason, shown under the Terminal command field (null for no terminal found,
 * which has its own text). `argv` is what comes before the program.
 *
 * - `command`: the Terminal command setting; empty means automatic.
 * - `autoPath`: the search path of the automatic choice; `isExecutable(path)` tests a file.
 * - `findProgram(name)`: the absolute path of the program of a command that is set, or null.
 * - `parse(text)`: splits a shell command line into words, and throws when it cannot.
 */
export function chooseTerminal(command, environment) {
    const {findProgram, parse} = environment;
    if (command === '')
        return automaticTerminal(environment) ?? {argv: null, name: null, error: null};
    let words;
    try {
        words = parse(command);
    } catch (error) {
        // GLib appends the whole text to its message, which the field already shows.
        const reason = error.message.replace(/ \(The text was .*\)$/s, '').replace(/\.$/, '');
        return {argv: null, name: null, error: `${reason}. The command counts as no terminal.`};
    }
    if (!words?.length || words[0] === '')
        return {argv: null, name: null, error: 'The command is empty. It counts as no terminal.'};
    // A program that cannot be found is still tried as written: its failure shows as a notification.
    const argv = [findProgram(words[0]) ?? words[0], ...words.slice(1)];
    return {argv, name: null, command: command.trim()};
}

/**
 * What Preferences shows: {placeholder, description, invalid}, from the choice made and from the
 * automatic one (what the empty field means, whatever the field holds).
 */
export function terminalHint(choice, automatic) {
    const placeholder = `Automatic: ${automatic?.name ?? 'none found'}`;
    if (choice.argv)
        return {placeholder, description: `Runs ${choice.command} followed by the program to run.`, invalid: false};
    if (choice.error)
        return {placeholder, description: choice.error, invalid: true};
    return {placeholder, description: 'No terminal found on PATH: set a command.', invalid: true};
}

/** The label of the Open htop item: its text, and whether it can be activated. */
export function openItemView(choice) {
    return choice.argv
        ? {label: 'Open htop', sensitive: true}
        : {label: 'Open htop: no terminal found', sensitive: false};
}

/**
 * The program the terminal runs: `sh -c <HOLD_SCRIPT> hostswatch <command…>`. The command is
 * `sh -c <HTOP_SCRIPT>` for this device, and for another one an interactive `ssh` that keeps the
 * protections of a sample (no forwarding, no local command) and the rest of the user's
 * `~/.ssh/config`. The name is an argument of `ssh`, never joined into a shell string.
 */
export function programArgv(device) {
    const command = device.local
        ? ['sh', '-c', HTOP_SCRIPT]
        : [
            'ssh', '-t', '-o', 'BatchMode=no', '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no',
            '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', device.name,
            `exec sh -c '${HTOP_SCRIPT}'`,
        ];
    return ['sh', '-c', HOLD_SCRIPT, 'hostswatch', ...command];
}
