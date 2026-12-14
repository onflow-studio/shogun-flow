# Release and check scripts

Internals for people and agents changing this code. One section per file or group of files; CLAUDE.md's Layout table points here.

## `scripts/pack-check.mjs`, `scripts/clean-install.sh`

Ready to publish (CI, never publishing): the files `npm pack` would ship and nothing else (`pnpm pack:check`), and the packed tarball installed with README's line (`npm install -g <tarball>`) in a fresh repository with gh logged out: `--version`, `doctor`, the board on its port, `stop`. `.github/workflows/release.yml`: a version tag the owner pushes attaches the tarball to a GitHub release (`releases/latest/download/shogun-flow.tgz`); `workflow_dispatch` is a dry run. `CHANGELOG.md` has the release notes; README is the short pitch and quick start (`npx shogun-flow`), and the detail lives in `docs/` (getting-started, how-it-works, security, configuration, roles, merging), which the board's help links to by section (`DOCS_FILE` in `src/web/help.ts`)

## `scripts/session-check.ts`, `scripts/session-expect.ts`

A real run's files checked (`pnpm session:check`): one run started on a fixture repository through the run manager as the daemon wires it (the real agent, worktree, hook and guard commands, run folder and secret; a tracker answering from memory, the session recorded instead of started in tmux), its `launch.sh` and `settings.json` read back and asked the expectations `test/session-loads.test.ts` asks of files made from code (`sessionProblems`, the one list both use), then, where Claude Code is installed (`--launch` requires it), the launch script run headless against no API: shogun-flow's hooks must reach the run's spool through the real forwarder and the worktree's own `.claude/settings.json` hooks must not run. `.github/workflows/session.yml`: on a pull request touching `src/`, `bin/` or `roles/`, on a ci-flow runner, the files only (bubblewrap cannot make Claude Code's sandbox inside the runner's container, so `--launch` is run where the sandbox works)

## `scripts/cycle-board.ts`, `scripts/board-fixture.ts`

The long cycling run (`pnpm build && pnpm cycle --minutes 20`): the built board in headless Chromium over a pipe, every request answered in process by the real API over fixture data (no port), cycling through every page of three projects (one per sentence Home can say), the selector, `[` `]`, a chip, a timeline line and a `more`; it fails on a main-thread task over 200 ms (`--limit`; with `--repeats n`, only a page over it on n separate visits), a page that stops answering, or animation frames on a page with no orb for a second. `--single-process` inside a sandbox that refuses Chromium's helpers. `.github/workflows/cycle.yml`: 4 minutes on a pull request touching the board, 20 by hand, single process at 400 ms on two visits (the loaded runner stalls every page once at random)
