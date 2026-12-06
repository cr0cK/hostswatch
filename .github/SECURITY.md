# Security policy

## Supported versions

Only the latest release receives fixes.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
<https://github.com/cr0cK/hostswatch/security/advisories/new>. Do not open a public issue.

Include the Hostswatch version, the GNOME Shell, `tailscale`, and OpenSSH versions, the steps to reproduce, and
the impact you observed. You can expect an acknowledgement within a week.

## Scope

Hostswatch runs inside GNOME Shell. It runs a fixed read-only script with `sh`, locally or over
`ssh` on the devices it reads, and calls `tailscale status`; it stores no credential and never
elevates privileges. In scope: anything in this repository that could run unintended commands, open
unintended URLs, leak data from a device, from `tailscale`, or from `ssh`, or crash GNOME Shell.
Vulnerabilities in GNOME Shell or the Tailscale client themselves belong to their upstream projects.
