// The text of a failed sample, short for the row and long for the details. Pure.

function lastLine(text) {
    const lines = (text ?? '').split('\n').map(line => line.trim()).filter(Boolean);
    return lines.length ? lines[lines.length - 1] : null;
}

/**
 * The error of a failed sample, from the command's result: {missing, spawnError, timedOut,
 * exitCode, stderr}. `name` is the device name, for the texts that cite it, and `remote` true for
 * an SSH sample: only those get the SSH rows. The first rule that matches wins, in the order of
 * the spec's Errors table.
 */
export function sampleError(result, name, remote = false) {
    const stderr = result.stderr ?? '';
    if (result.missing)
        return {short: 'no ssh', long: 'ssh is not installed.'};
    if (result.spawnError)
        return {short: 'error', long: `Could not start: ${result.spawnError}.`};
    if (result.timedOut)
        return {short: 'timeout', long: 'No answer in 10 s.'};
    if (result.exitCode !== 0 && !remote)
        return {short: 'error', long: lastLine(stderr) ?? `Exited with ${result.exitCode}.`};
    if (result.exitCode !== 0) {
        if (stderr.includes('REMOTE HOST IDENTIFICATION HAS CHANGED')) {
            return {
                short: 'host key',
                long: `The host key of ${name} changed: check the device before you trust it again.`,
            };
        }
        if (stderr.includes('Host key verification failed')) {
            return {
                short: 'host key',
                long: `Unknown host key: connect once with ssh ${name} in a terminal.`,
            };
        }
        if (stderr.includes('Permission denied'))
            return {short: 'SSH refused', long: 'SSH login refused: no key was accepted.'};
        if (stderr.includes('Could not resolve hostname'))
            return {short: 'no DNS', long: `${name} does not resolve.`};
        if (result.exitCode === 255)
            return {short: 'SSH error', long: lastLine(stderr) ?? 'SSH failed with exit 255.'};
        return {short: 'error', long: lastLine(stderr) ?? `Exited with ${result.exitCode}.`};
    }
    return {short: 'bad output', long: 'Unexpected output: is this Linux?'};
}
