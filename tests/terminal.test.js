import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {
    automaticTerminal, chooseTerminal, failedToOpen, findInPath, HOLD_SCRIPT, HTOP_SCRIPT, openItemView,
    programArgv, START_WATCH_MS, TERMINALS, terminalHint,
} from '../src/terminal.js';

/** A stand-in for GLib.shell_parse_argv: words split on spaces, single quotes group, unclosed throws. */
function parse(text) {
    const words = [];
    let word = null;
    let quoted = false;
    for (const char of text) {
        if (char === '\'') {
            quoted = !quoted;
            word ??= '';
        } else if (char === ' ' && !quoted) {
            if (word !== null)
                words.push(word);
            word = null;
        } else {
            word = (word ?? '') + char;
        }
    }
    if (quoted)
        throw new Error('Text ended before matching quote was found for \'');
    if (word !== null)
        words.push(word);
    if (!words.length)
        throw new Error('Text was empty (or contained only whitespace)');
    return words;
}

/** The environment of a choice: `present` is the list of executable paths on the host. */
const environment = (present, autoPath = ['/a', '/b']) => ({
    autoPath,
    isExecutable: path => present.includes(path),
    findProgram: name => present.find(path => path.endsWith(`/${name}`) || path === name) ?? null,
    parse,
});

test('the automatic choice is the first terminal of the table found on the search path', () => {
    for (const [index, {program, args}] of TERMINALS.entries()) {
        // Every terminal from this one on is installed: this one wins.
        const present = TERMINALS.slice(index).map(t => `/b/${t.program}`);
        const choice = chooseTerminal('', environment(present));
        assert.deepEqual(choice.argv, [`/b/${program}`, ...args]);
        assert.equal(choice.name, program);
    }
});

test('the table is xdg-terminal-exec, ptyxis, gnome-terminal, kgx with their arguments', () => {
    assert.deepEqual(TERMINALS, [
        {program: 'xdg-terminal-exec', args: []},
        {program: 'ptyxis', args: ['--new-window', '--']},
        {program: 'gnome-terminal', args: ['--']},
        {program: 'kgx', args: ['--']},
    ]);
});

test('the automatic choice with none found has no argv and no error', () => {
    assert.deepEqual(chooseTerminal('', environment([])), {argv: null, name: null, error: null});
    // A terminal outside the search path is not found.
    assert.equal(chooseTerminal('', environment(['/elsewhere/ptyxis'])).argv, null);
});

test('the search path is read in order, skipping empty entries, trailing slashes included', () => {
    const present = ['/a/ptyxis', '/b/ptyxis'];
    const isExecutable = path => present.includes(path);
    assert.equal(findInPath(['/a', '/b'], 'ptyxis', isExecutable), '/a/ptyxis');
    assert.equal(findInPath(['/c', '', '/b/'], 'ptyxis', isExecutable), '/b/ptyxis');
    assert.equal(findInPath([], 'ptyxis', isExecutable), null);
    // A relative directory would resolve against the home directory the terminal runs in.
    assert.equal(findInPath(['terminals', './a'], 'ptyxis', path => path.endsWith('/ptyxis')), null);
    assert.equal(findInPath(undefined, 'ptyxis', isExecutable), null);
});

test('a set command is split like a shell line, with quotes, and the program is its absolute path', () => {
    const choice = chooseTerminal('kitty --title \'two words\' --', environment(['/usr/bin/kitty']));
    assert.deepEqual(choice.argv, ['/usr/bin/kitty', '--title', 'two words', '--']);
    assert.equal(choice.command, 'kitty --title \'two words\' --');
    // The automatic choice is not consulted: ptyxis is there but the command wins.
    const set = chooseTerminal('alacritty -e', environment(['/b/ptyxis', '/b/alacritty']));
    assert.deepEqual(set.argv, ['/b/alacritty', '-e']);
});

test('a set command whose program is missing is still the terminal, as written', () => {
    const choice = chooseTerminal('nonesuch --', environment([]));
    assert.deepEqual(choice.argv, ['nonesuch', '--']);
});

test('an unclosed quote counts as no terminal, with the parser\'s message', () => {
    const choice = chooseTerminal('kitty --title \'build', environment(['/b/ptyxis']));
    assert.equal(choice.argv, null);
    assert.match(choice.error, /^Text ended before matching quote was found for '\. The command counts as no terminal\.$/);
});

test('GLib\'s message loses the text it quotes and its final period', () => {
    const glib = {
        ...environment([]),
        parse: () => {
            throw new Error('Text ended before matching quote was found for \'. (The text was “\'x”)');
        },
    };
    assert.equal(chooseTerminal('\'x', glib).error,
        'Text ended before matching quote was found for \'. The command counts as no terminal.');
});

test('a command that splits into nothing counts as no terminal', () => {
    for (const command of ['   ', '\'\'']) {
        const choice = chooseTerminal(command, environment(['/b/ptyxis']));
        assert.equal(choice.argv, null, command);
        assert.ok(choice.error, command);
    }
    // A parser that returns no word at all reads the same.
    const none = chooseTerminal('x', {...environment([]), parse: () => []});
    assert.equal(none.argv, null);
    assert.ok(none.error);
});

test('the hint names the terminal found, the command run, and the error', () => {
    const env = environment(['/b/ptyxis', '/b/kitty']);
    const auto = terminalHint(chooseTerminal('', env), automaticTerminal(env));
    assert.deepEqual(auto, {
        placeholder: 'Automatic: ptyxis',
        description: 'Runs ptyxis --new-window -- followed by the program to run.',
        invalid: false,
    });
    const none = terminalHint(chooseTerminal('', environment([])), automaticTerminal(environment([])));
    assert.equal(none.placeholder, 'Automatic: none found');
    assert.equal(none.invalid, true);
    assert.match(none.description, /^No terminal found/);
    const set = terminalHint(chooseTerminal('kitty --', env), automaticTerminal(env));
    assert.equal(set.description, 'Runs kitty -- followed by the program to run.');
    assert.equal(set.invalid, false);
    const bad = terminalHint(chooseTerminal('\'x', env), automaticTerminal(env));
    assert.equal(bad.invalid, true);
    assert.match(bad.description, /The command counts as no terminal\.$/);
    assert.equal(bad.placeholder, 'Automatic: ptyxis');
});

test('the item is insensitive and says so when there is no terminal', () => {
    assert.deepEqual(openItemView(chooseTerminal('', environment(['/b/kgx']))), {label: 'Open htop', sensitive: true});
    assert.deepEqual(openItemView(chooseTerminal('', environment([]))),
        {label: 'Open htop: no terminal found', sensitive: false});
    assert.equal(openItemView(chooseTerminal('\'x', environment([]))).sensitive, false);
});

test('the program for this device runs HTOP_SCRIPT under HOLD_SCRIPT', () => {
    assert.deepEqual(programArgv({local: true, name: 'atlas'}),
        ['sh', '-c', HOLD_SCRIPT, 'hostswatch', 'sh', '-c', HTOP_SCRIPT]);
});

test('the program for another device is an interactive ssh with the protections of a sample', () => {
    assert.deepEqual(programArgv({local: false, name: 'agent-01'}), [
        'sh', '-c', HOLD_SCRIPT, 'hostswatch',
        'ssh', '-t', '-o', 'BatchMode=no', '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no',
        '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', 'agent-01',
        `exec sh -c '${HTOP_SCRIPT}'`,
    ]);
});

test('the device name is one argument, never part of a shell string', () => {
    const argv = programArgv({local: false, name: 'a b;c'});
    assert.equal(argv.filter(word => word.includes('a b;c')).length, 1);
    assert.ok(argv.includes('a b;c'));
});

test('the scripts are the fixed text of the spec, and HTOP_SCRIPT holds no single quote', () => {
    assert.equal(HOLD_SCRIPT, '"$@"; s=$?; [ "$s" -eq 0 ] || { printf \'\\n%s exited with %s. Press Enter ' +
        'to close.\\n\' "$1" "$s"; read -r _; }; exit 0');
    assert.equal(HTOP_SCRIPT, 'export LC_ALL=C; command -v htop >/dev/null 2>&1 && exec htop --sort-key ' +
        'PERCENT_MEM; top -o +%MEM 2>/dev/null || exec top');
    assert.ok(!HTOP_SCRIPT.includes('\''));
});

test('only a failure within 5 seconds of the start is a terminal that could not open', () => {
    assert.equal(START_WATCH_MS, 5000);
    assert.equal(failedToOpen(0), true);
    assert.equal(failedToOpen(5000), true);
    assert.equal(failedToOpen(5001), false);
    assert.equal(failedToOpen(6000), false);
});

/** Runs the program a terminal would run, with `input` on its stdin, and returns what it did. */
function runProgram(command, input = '', env = {}) {
    const result = spawnSync('/bin/sh', ['-c', HOLD_SCRIPT, 'hostswatch', ...command],
        {input, encoding: 'utf8', env: {PATH: '/usr/bin:/bin', ...env}, timeout: 10000});
    return {status: result.status, stdout: result.stdout};
}

test('HOLD_SCRIPT exits 0 at once when the command succeeds', () => {
    assert.deepEqual(runProgram(['true']), {status: 0, stdout: ''});
});

test('HOLD_SCRIPT keeps a failure on screen until Enter, then exits 0', () => {
    const waiting = runProgram(['sh', '-c', 'exit 255'], '\n');
    assert.equal(waiting.status, 0);
    assert.equal(waiting.stdout, '\nsh exited with 255. Press Enter to close.\n');
    // Without Enter, the program is still waiting: the read ends only with the input.
    const closed = runProgram(['sh', '-c', 'exit 3'], '');
    assert.equal(closed.status, 0);
});

test('HTOP_SCRIPT runs htop sorted by memory, else top sorted by memory, else plain top', () => {
    const directory = mkdtempSync(join(tmpdir(), 'hostswatch-'));
    try {
        // The search path holds sh and the tools of the scenario, nothing else.
        symlinkSync('/bin/sh', join(directory, 'sh'));
        const tool = (name, body) => {
            writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`);
            chmodSync(join(directory, name), 0o755);
        };
        const run = () => runProgram(['sh', '-c', HTOP_SCRIPT], '', {PATH: directory}).stdout;
        tool('top', 'echo "top $*"');
        assert.equal(run(), 'top -o +%MEM\n');
        // BusyBox's top refuses the option: plain top follows.
        tool('top', '[ "$1" = -o ] && exit 1; echo "top $*"');
        assert.equal(run(), 'top \n');
        tool('htop', 'echo "htop $*"');
        assert.equal(run(), 'htop --sort-key PERCENT_MEM\n');
    } finally {
        rmSync(directory, {recursive: true});
    }
});
