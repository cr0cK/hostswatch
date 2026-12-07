# Specs

The specs of this repository, one file per spec code, follow the **spec delivery process** of the
`sdp` Claude Code plugin: `sdp:spec` designs a spec and its plans, `sdp:approve` gates them and
arbitrates the outbox, and `sdp:exec` implements the approved plans as stacked PRs. Each spec's
delivery is recorded as stamps in its tracking issue.

## Project settings

- **Owner**: `cr0cK`, with no other collaborator whose PR comments count as the owner's.
- **Releases**: release-please opens the release PR and tags `vX.Y.Z`; each spec ships in one
  minor version, and its `version` is that series, `vX.Y`.
- **Commits and PR titles**: Conventional Commits, squash-merged, so the PR title is the commit
  release-please reads. A spec PR is `docs:`, a plan PR is usually `feat:`.
- **Checks**: `npm run lint` and `make check` must pass. A user-visible change is verified in a
  headless GNOME Shell driven by the agent, as AGENTS.md describes (`scripts/verify.sh
  2>/dev/null` runs the scenarios against the fake commands), with screenshots looked at; README
  screenshots live in `docs/screenshots/` and come from fixtures only.
- **Live stack**: `scripts/sandbox.sh --fake` opens a windowed GNOME Shell (mutter devkit) running
  the checkout; close it and run it again after a change.
- **Reviewers**: Codex read-only (`codex exec --sandbox read-only ... < /dev/null`), then Gemini
  through `agy` in plan mode with `--sandbox`, then a fresh-context agent.

## Specs

- `MON` (2026-12-06): the first release: the tailnet device list, sampling this device and the
  others over SSH, the top bar memory chips, the menu with each device's details, pinning, and
  the preferences window. Tracking: #3.
- `MON2` (2026-12-06): from watching to acting: the top processes by memory in each device's
  details, and a button that opens `htop` on the device in a terminal, sorted by memory. Tracking: #10.
- `SSH` (2026-12-07): devices declared by their `ssh` name, outside Tailscale or beyond its
  reach, sampled like tailnet devices through the user's `~/.ssh/config`. Tracking: pending.
