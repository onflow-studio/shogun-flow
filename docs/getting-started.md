# Getting started

[← README](../README.md)

## What you need

macOS or Linux (WSL on Windows).

- Node 22.13 or newer, `git`, `tmux`
- [pnpm](https://pnpm.io), only to run it from source (`npm install -g pnpm`, then `pnpm setup` once and open a new terminal, so `pnpm link --global` has a folder on your `PATH`)
- [GitHub CLI](https://cli.github.com), logged in (`gh auth login`). There is no token to create: Shogun Flow acts as whoever `gh` is logged in as.
- [Claude Code](https://claude.com/claude-code), logged in, or OpenAI's [Codex CLI](https://github.com/openai/codex), logged in (see [Agents](configuration.md#agents))
- A repository on GitHub with issues turned on

On a Mac with [Homebrew](https://brew.sh): `brew install node git tmux gh`.

## Start

Inside the repository you want it to work on:

```
npx shogun-flow
```

Or install it once, and run `shogun-flow` from then on:

```
npm install -g shogun-flow
shogun-flow
```

From source instead (with pnpm):

```
git clone https://github.com/onflow-studio/shogun-flow
cd shogun-flow && pnpm install && pnpm build && pnpm link --global
```

Then run `shogun-flow` inside the repository you want it to work on (not the shogun-flow clone).

The first time it:

1. checks what it needs and tells you exactly what is missing;
2. asks how agents may act (see below): there is no default;
3. creates the labels, and writes `shogun.config.json` and a `.shogun/` folder;
4. adds the repository to your list of projects;
5. opens the board on the repository's **setup page**: what it needs, where issues come from, how agents act, your issues (optional) and your phone (optional, and only while this machine has none: it is set up once for every project), each saying what is done or exactly what to do, with what starting would do (the issues it would build or plan). Nothing starts until you press **Start**, which goes live once nothing blocks it.

The board opens already let in: shogun-flow opens it through a link good once, for ten minutes, which the browser swaps for a cookie that lasts a year and is renewed as you use it. A browser that is not let in (another one, or one after an upgrade) shows one line saying so; let it in with `shogun-flow open`, or `shogun-flow open --print` to print the link for a browser elsewhere, or from the Machine page of a browser that is.

The issues step audits the backlog: every open issue, where it stands (queued to build or to plan, at work, handed over, skipped), what it waits for, and what would stall a builder on it (no "done when" or acceptance criteria in its description, too large for one pull request, a parent of other issues). It suggests labels that look like a hold (`blocked`, `on hold`, `wip`, `question`...) to add to `skipLabels`, and queues the first batch: to build (the ready label, or Linear's ready state) or to plan first.

Until then the repository is off: a dry run that shows what it would start and starts nothing. Once started, the switch at the top right of the board turns it off (nothing new starts; running sessions finish) or live again, which asks to confirm each time. Settings, under what it needs, can send a repository back to its setup page at any time: it is off again, and running sessions go on.

Once the board runs, another repository can be added from it: pick the owner (your GitHub account or one of its organizations) and the repository. One already cloned on this machine is found on its own (under `~/code`, `~/src`, `~/projects` and the like, by its origin); one that is not gets cloned with `gh` into a folder you choose inside your home directory. It is set up as the first run does, without the question: its setup page asks how agents may act, and it starts nothing until you press **Start**.

Everything else (issues from Linear and its key, the labels that keep an issue from starting, the agent, roles, phone notifications, caps, the base branch, how often it looks for work, and labels) is set on the board's **Settings** page: there is no file to edit and nothing to export. Settings says when `shogun.config.json` or a role file in `.shogun/roles/` differs from what is committed, so you can commit it to share it. `shogun-flow doctor` runs the checks again at any time.

## Upgrade

Installed from npm:

```
npm install -g shogun-flow@latest
```

`npx shogun-flow@latest` runs the newest one without installing it. From source, inside the clone: `git pull && pnpm install && pnpm build`.

Then restart the daemon so it runs the new build:

```
shogun-flow stop && shogun-flow start
```

If the daemon is kept running (`shogun-flow install`), run `shogun-flow install` again instead: it hands over to the new build, and picks up a path to shogun-flow or Node that moved. Runs in tmux carry on throughout and are watched again once the daemon is back. The database brings itself up to date on start, so there is nothing to migrate by hand. A board left open in the browser says a new version is ready and offers to reload. A browser that opens the board afresh after an upgrade from a version before the one-time links is not let in yet: open the board once with `shogun-flow open`.

## Remove

```
shogun-flow uninstall        # stop keeping the daemon running, and stop it
shogun-flow remove <path>    # take a repository off the list
shogun-flow stop             # stop the daemon, if it still runs from a terminal
```

Stopping the daemon leaves agent sessions running in tmux; stop a run from its panel on the board first, or end them all with `tmux -L shogun kill-server`. Then remove the command: `npm uninstall -g shogun-flow`, or from source `pnpm uninstall --global shogun-flow`.

What stays behind, and how to remove it:

- In each repository, `shogun.config.json` and `.shogun/` (worktrees, run folders, roles): `rm -rf .shogun && git worktree prune` (and `git rm -r .shogun/roles` if you committed roles), then `git rm shogun.config.json` if it was committed, or `rm shogun.config.json`. Branches named `shogun/...` stay too: `git branch -D` the ones you no longer want.
- On GitHub, the labels it created: `gh label delete shogun:plan --yes`, and likewise `shogun:working`, `shogun:review` and `shogun:hold` (or the names you set), and `ready` if nothing else uses it.
- On this machine, `~/.shogun/` (or `$SHOGUN_HOME`): the database, the list of projects, the secrets you set on the board and the daemon's log. `rm -rf ~/.shogun` removes them.

## Several repositories

One daemon serves every repository on your list, with one database and one inbox. It lives in `~/.shogun/` (or `$SHOGUN_HOME`): its port and pid, the database, and `config.json` with the list.

```
shogun-flow                 # inside a repository: set it up, add it, open the board; elsewhere: open the board to add one
shogun-flow init            # set the repository up and add it to the list, without opening the board
shogun-flow add <path>      # add a repository that is set up
shogun-flow remove <path>   # take one off the list (its runs go on in tmux, unwatched)
shogun-flow note <path> "…"  # a note to every agent of that repository (see Notes)
shogun-flow roles               # the built-in roles and the examples; roles add <example> copies one in (see Example roles)
shogun-flow list
shogun-flow start           # serve every repository on the list; with none, the board opens on adding one
shogun-flow open            # open the board in your browser, let in; --print prints the link (good once) for a browser elsewhere
shogun-flow status          # whether the daemon runs, on which port, what it serves, whether it is kept running, and the log's last lines
shogun-flow stop            # stop the daemon; agent sessions go on in tmux
shogun-flow install         # keep the daemon running: at login, and again after a crash
shogun-flow uninstall       # stop keeping it running
shogun-flow doctor          # check what shogun-flow needs
shogun-flow accounts        # the agents' accounts on this machine: the Machine page's table, each with its windows, pace, live runs, score and verdict
shogun-flow --version
```

Options: `--permissions auto|ask` answers how agents may act during setup instead of being asked (`auto` is prompts off), `--port <n>` sets the board's port (4700 by default, or `port` in `~/.shogun/config.json`), and `--no-open` does not open the browser.

To stop the daemon, press ctrl-c in the terminal that started it, or run `shogun-flow stop` from anywhere. Either way, agent sessions keep going in tmux: `shogun-flow start` watches them again, and a run is stopped from its panel on the board.

### Keep it running

Started from a terminal, the daemon lives as long as that terminal: after a reboot or a crash the board does not answer, and runs in tmux go unwatched until you start it again. `shogun-flow install` hands it to the system instead: a launchd agent on macOS (`~/Library/LaunchAgents/studio.onflow.shogun-flow.plist`), a systemd user unit on Linux (`~/.config/systemd/user/shogun-flow.service`). It runs `shogun-flow start --no-open` now and at every login, and starts it again after a crash; its output goes to the daemon's own log, `~/.shogun/daemon.log`, so a crash lands next to what the daemon decided. A daemon already running from a terminal hands over to it; agent sessions go on in tmux throughout.

`shogun-flow stop` still stops it, until the next login. `shogun-flow uninstall` stops it and removes the agent or unit. `shogun-flow status`, and the board under **Settings → What it needs**, say whether it is kept running and the command that changes it.

The service starts with the `PATH` of the shell that ran `install`, so it finds `git`, `gh`, `tmux` and the agent's CLI there; run `install` again after moving one of them, or after upgrading Node or shogun-flow to a new path. Variables exported in that shell do not reach it otherwise: set secrets on the board. On Linux, a user unit starts at login; `loginctl enable-linger` starts it at boot.

While the daemon runs, adding or removing a repository tells it, so there is nothing to restart. The board can add one too, finding the repository by its name, `owner/name` or URL across every owner gh can see, and cloning it if it is not on this machine yet (see Start).

Each repository keeps its own `shogun.config.json`, labels, roles, worktrees and off or live mode. What they share is the machine: the tmux socket, the machine guard, and a cap over every project, `maxAgents` in `~/.shogun/config.json` (3 by default). A new start needs room under both its repository's `dispatch.maxAgents` and the machine's cap; a run waiting for your answer takes no room under either. When places are free, they go to the repository with the fewest runs first, so a busy one cannot starve a quiet one.

```json
{ "maxAgents": 3, "port": 4700, "projects": ["/path/to/widgets", "/path/to/gadgets"] }
```

With more than one repository, every view shows them all, each card or row with its repository's colour and name, and the projects column filters to one; a repository has no inbox of its own: everything that needs you is in the one Inbox. Each repository keeps its colour wherever it goes, and the order of the list is kept in `~/.shogun/config.json`. Its older pages live under `/#/p/<owner>/<name>/...`.

Moving from a daemon per repository: stop the old one (a repository it still serves tells you so, with its pid), then run `shogun-flow start`. The first time the new daemon serves a repository, it brings in the runs, cards, events and settings of its `.shogun/shogun.db` (the file is left where it is), so its off or live mode carries over. Sessions started by the old daemon report to it until they end; the monitor follows them anyway.
