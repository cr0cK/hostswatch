# Security policy

## Supported versions

Only the latest release receives fixes.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
<https://github.com/cr0cK/hostswatch/security/advisories/new>. Do not open a public issue.

Include the Hostswatch version, the GNOME Shell version, the steps to reproduce, and
the impact you observed. You can expect an acknowledgement within a week.

## Scope

Hostswatch runs inside GNOME Shell and runs a fixed read-only script with `sh`; it stores no
credential and never elevates privileges. In scope: anything in this repository that could run unintended commands,
open unintended URLs, leak data from the device, or crash GNOME Shell. Vulnerabilities in GNOME Shell
or the Tailscale client themselves belong to their upstream projects.
