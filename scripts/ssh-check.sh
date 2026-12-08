#!/usr/bin/env bash
# Checks one SSH device for real: in one `ssh` session, with the options of a Hostswatch sample and
# no connection sharing, reads `free -b` and runs the collection script once, then compares the
# memory used that Hostswatch computes with MemTotal - MemAvailable. Exits non-zero when ssh
# fails, a reading is missing, or the two differ by more than 1 percentage point.
#
# Usage: scripts/ssh-check.sh <SSH name>
set -euo pipefail
exec node "$(dirname "${BASH_SOURCE[0]}")/ssh-check.js" "$@"
