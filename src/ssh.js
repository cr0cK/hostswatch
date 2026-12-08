// The options of every `ssh` that samples a device, in one place so scripts/ssh-check.js runs the
// same ones. Pure.

// Every SSH setting not listed here comes from the user's ~/.ssh/config for the device's name.
export const SSH_OPTIONS = [
    '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=5',
    '-o', 'ServerAliveCountMax=2', '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no', '-o', 'PermitLocalCommand=no', '-o', 'UpdateHostKeys=no',
];
