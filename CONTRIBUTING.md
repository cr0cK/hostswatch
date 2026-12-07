# Contributing

Thanks for helping improve Hostswatch. By participating, you agree to follow the
[Code of Conduct](.github/CODE_OF_CONDUCT.md).

## Development setup

You need GNOME Shell 49, 50, or 51, GLib schema tools, Node.js 24, Python 3 (for the fake
commands), and [pre-commit](https://pre-commit.com). Node.js is only used for development; the
extension does not need it at runtime.

~~~sh
npm ci                                # ESLint and its plugins
pre-commit install --install-hooks    # pre-commit and commit-msg hooks
~~~

## Layout

Everything that ships lives in `src/`; `make check` packs it into the extension zip. Unit
tests are in `tests/`, development scripts in `scripts/`, and product contracts in `docs/specs/`.

## Checks

~~~sh
npm run lint    # ESLint
make check      # GSettings schema, module parsing, unit tests, extension bundle in dist/
~~~

The hooks run ESLint, the unit tests, schema validation, gitleaks, typos, and file hygiene on
each commit, and check the commit message format. CI runs the same checks on every pull request.
Do not commit `dist/`.

## Trying a change

Tests and headless runs never read a real device or tailnet: `scripts/fake-collect` answers every
sample, local or over `ssh`, `scripts/fake-tailscale` the device list, and `scripts/fake-terminal`
the terminal that Open htop runs (see their headers for the files that control their answers). To run the current checkout without
touching your desktop session, use the windowed GNOME Shell sandbox (it requires `mutter-devel`
for the devkit):

~~~sh
scripts/sandbox.sh                # rebuilds, then opens the sandbox window on this machine's values
scripts/sandbox.sh --fake         # same, with fictional values in ~/.cache/hostswatch-sandbox/fake
scripts/sandbox.sh --reset        # same, from fresh settings
~~~

A user-visible change is also checked in a headless GNOME Shell:

~~~sh
scripts/verify.sh 2>/dev/null     # scenarios against the fake; screenshots in dist/verify-shots
scripts/screenshots.sh            # rewrites docs/screenshots/*.png (needs ImageMagick)
~~~

## Code and documentation style

- Follow .editorconfig and the ESLint rules, which match the GNOME Shell code style.
- Keep source comments, documentation, metadata, and user-facing strings in English.
- Keep subprocess calls as argument arrays; the only shell strings are the fixed collection
  script and its wrapper.
- Update README.md and the relevant spec in docs/specs/ when a change affects the user-visible
  contract.
- Never put a real machine name, user name, address, or tailnet in a commit, fixture, or
  screenshot.

## Commits and pull requests

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) with an English
summary: `<type>(<scope>): <summary>`. Types are feat, fix, docs, style, refactor, perf, test,
build, ci, chore, and revert. PRs are squash-merged, so the PR title is the commit
release-please reads.
