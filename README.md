# shogun-flow

Command an army of coding agents from one inbox.

Shogun Flow turns ready issues into pull requests. It starts one coding agent per issue, each in its own git worktree, watches them work, and brings every question they have to a single inbox. You are the shogun: you give the orders and answer what only you can answer. The ninjas do the rest.

Status: early. It runs from source; it is not on npm yet.

## What it does

1. You label a GitHub issue `ready`.
2. Shogun Flow starts a Claude Code (or Codex) session on it, in a worktree and on a branch of its own.
3. The agent implements the issue, opens a pull request and ends there. An issue that asks for no change to the code (a spike, an investigation) ends on `DONE: <one sentence>` instead: the issue is released with that sentence and the agent's last message comes to you as a report. Shogun Flow waits for the checks; if they fail, the CI fixer takes the pull request at once, on the same branch. If what fails also fails on the base branch, the pull request is not the problem: it waits (Home says so, no card), one CI fixer run opens a pull request against the base, and the held ones get their checks run again once the base is green.
4. Anything it needs from you (a question, a permission, a dead end) becomes one card in the inbox, with lettered choices. You answer with a key. A card whose issue moved on without it closes itself: a plan once its issue is queued or built, a dead end once its pull request merged or closed, anything once its issue is closed. A run still at work on an issue that was closed stops on its own.
5. A second agent, the reviewer, reads the green pull request before you do and posts what it finds on it. If something must change, a builder gets another round up to `review.rounds` times (one by default, 0 to hand every change request to you); a request for changes past the review rounds hands the pull request to you and never merges, with the findings on the card. Each builder gets the earlier findings too.
6. The run ends on a green, reviewed pull request, handed to you. Merging stays yours, unless you turn auto-merge on.
7. While the pull request waits for you, Shogun Flow keeps an eye on it. If its checks turn red or it no longer merges cleanly, a third agent, the CI fixer, brings the branch up to date, fixes what fails and hands it over again.

An issue that is only a line can be planned first: label it `shogun:plan` and a planner reads it and the code, asks you what only you can answer, and writes the plan into the issue (what to do, the decisions taken and why, and when it is done). Then a card asks you whether to build it. Building it labels the issue `ready`; nothing is built from a plan until you say so. Not yet leaves the issue as it is; label it `shogun:plan` again to plan it again. On Linear the plan state can queue it instead of the label, and the planned state can queue it to build at once (see Issues in Linear).

Work is built in order. A `ready` issue that GitHub says is blocked by another open issue waits until that one closes, and a parent waits while it has open sub-issues; its sub-issues labelled `ready` are built as usual. The queue says what each one waits for ("waits for #12", "waits for its sub-issues (#13, #14)"), and the issue starts on the first pass after the last one closes, with no need to label it again. A `ready` issue blocked by an issue nobody queued (not `ready`, not to plan, with no run or pull request) would wait forever: after two passes it asks you once, from the inbox, to queue the blocker too, plan it first, or skip the wait, and the card closes itself once the blocker is queued or closed by any other means; it reaches the phone only after a day. A planner that splits work may file sub-issues and blocked-by links itself (on Linear it lists the parts for you to file). Linear issues are held the same way, by the issues that block them (Linear's "blocks" relations) and by their open sub-issues.

Sessions live in tmux, so closing the board or restarting the daemon never stops a run.

## What you need

macOS or Linux (WSL on Windows).

- Node 22.13 or newer, `git`, `tmux`
- [pnpm](https://pnpm.io), while shogun-flow runs from source (`npm install -g pnpm`, then `pnpm setup` once and open a new terminal, so `pnpm link --global` has a folder on your `PATH`)
- [GitHub CLI](https://cli.github.com), logged in (`gh auth login`). There is no token to create: Shogun Flow acts as whoever `gh` is logged in as.
- [Claude Code](https://claude.com/claude-code), logged in, or OpenAI's [Codex CLI](https://github.com/openai/codex), logged in (see [Agents](#agents))
- A repository on GitHub with issues turned on

On a Mac with [Homebrew](https://brew.sh): `brew install node git tmux gh pnpm`, then `pnpm setup` and a new terminal.

## Start

<!--
Once shogun-flow is on npm, this replaces the clone and the link below:

Inside the repository you want it to work on:

```
npx shogun-flow
```

Or install it once, and run `shogun-flow` from then on:

```
npm install -g shogun-flow
shogun-flow
```
-->

From source:

```
git clone https://github.com/onflow-studio/shogun-flow
cd shogun-flow && pnpm install && pnpm build && pnpm link --global
```

<!--
Once a release is published (a version tag attaches the packed package to a GitHub release), this
leads, above the source install: one line installs it, with Node 22.13 or later and no pnpm:

```
npm install -g https://github.com/onflow-studio/shogun-flow/releases/latest/download/shogun-flow.tgz
```
-->

Then, inside the repository you want it to work on (not the shogun-flow clone):

```
shogun-flow
```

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

Inside the shogun-flow clone, pull and build again:

```
git pull && pnpm install && pnpm build
```

<!--
Once a release is published, this follows: installed from a release, run its `npm install -g` line again
(once it is on npm: `npm install -g shogun-flow@latest`).
-->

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

Stopping the daemon leaves agent sessions running in tmux; stop a run from its panel on the board first, or end them all with `tmux -L shogun kill-server`. Then unlink the command, from source: `pnpm uninstall --global shogun-flow`.

<!--
Once a release is published, this follows: installed from a release or npm, `npm uninstall -g shogun-flow`.
-->

What stays behind, and how to remove it:

- In each repository, `shogun.config.json` and `.shogun/` (worktrees, run folders, roles): `rm -rf .shogun && git worktree prune` (and `git rm -r .shogun/roles` if you committed roles), then `git rm shogun.config.json` if it was committed, or `rm shogun.config.json`. Branches named `shogun/...` stay too: `git branch -D` the ones you no longer want.
- On GitHub, the labels it created: `gh label delete shogun:plan --yes`, and likewise `shogun:working`, `shogun:review` and `shogun:hold` (or the names you set), and `ready` if nothing else uses it.
- On this machine, `~/.shogun/` (or `$SHOGUN_HOME`): the database, the list of projects, the secrets you set on the board and the daemon's log. `rm -rf ~/.shogun` removes them.

## Accounts

Claude can also use an Amazon Bedrock pool account. On Machine → Accounts, choose **Claude on Amazon Bedrock** and enter an AWS profile, region, credit in USD, and expiry date. The machine needs the AWS CLI for the profile and model check (`shogun-flow doctor`); Claude Code uses that profile for the session. The account config contains the profile name and budget, never credentials. Its shell remains under the same sandbox, which denies the AWS credentials directory. While it has credit the account is picked ahead of every subscription, since the credit is prepaid and a subscription window resets anyway; its verdict says `spend` when some credit would go unused at the current pace. Builders, reviewers, planners and triage's one-shot sessions take it (a role's `account:` and a pin still win); a triage session's tokens are not counted against the credit. Each session's tokens are charged to the account that session ran on, so a run that moves between a subscription and Bedrock splits its spend between them. Once the credit is spent or its expiry has passed, the account is `full` for good and dispatch stops counting it: nothing waits on it, and with no other account the runs go on the owner's own login. The Machine page and `shogun-flow accounts` show estimated credit left and daily spend from recorded run tokens. The estimate uses standard global Haiku, Sonnet and Opus token rates, including cache reads and writes; a model the table does not know is charged at the highest rate (Opus 4.1's), so the credit left is never overstated, and the reason says `some at the highest rate`. `tiers.*.claude.bedrockModel` can set a Bedrock inference profile per tier; the default Sonnet and Opus aliases map to global inference profiles.

An agent's usage limit stops every session on that login until it resets. With a second account on the machine, shogun-flow keeps working: add it on the board's Machine page (a name, the agent, and where its login lives; left empty, a folder of its own under `~/.shogun/accounts/`), log it in once from a terminal with the command the page shows, and from then on a new run takes the account whose windows will be least spent once it has run two hours (an account about to reset is fine near its limit; one spending its week ahead of pace is the last resort; a full, busy or held one is skipped, but a run that must start while none is open, a reviewer after a push or your own click, takes the least bad full or busy one rather than your own login), and a run that hits its limit moves to the best account it may use, in the same worktree, told where it was: a builder under `agent.kind: auto` may go on as Codex, with the role's Codex prompt, while a reviewer only moves to another Claude account; with nowhere to go it waits, and goes on as soon as any account it may use is open again. A run that moved twice within an hour and hits its limit again waits where it is and asks you once, in the inbox, whether to wait for the reset or stop it. Each run's start says which account it took and why. Dispatch pauses only when no account is open; a pool whose every account is at its cap of live runs is at work, not stalled, and a bigger weight takes more. A role may pin an account with `account:` in its frontmatter, and the Machine page pins one as a preference. With `agent.kind: auto` the pool spans both agents' accounts for builders (see Agents). Each account's weight (1 unless set, on the Machine page) scales how many runs it takes at once, and `balance` in `~/.shogun/config.json` holds the pick's constants. The accounts are names and folders in `~/.shogun/config.json`, never a token.

The Machine page shows each account with its kind and weight, two bars (the five-hour window and the week, each with its % used and when it resets), its pace against an even week (`+12% ahead of the week`), the live runs on it with their tiers, its score and its verdict in words (`ok`, `pacing`, `full`, `busy`, `held until 14:10`), every label explaining itself when hovered; a pin or a weight change saves to `~/.shogun/config.json`. `shogun-flow accounts` prints the same table in a terminal, and Jarvis's `list_accounts` says the same verdicts. The add form is still a name, the agent and a folder, with the login command to run; it suggests the login folders found on the machine (`~/.claude`, every `~/.claude-*` or `~/.codex-*` holding a login or the agent's own config, `~/.codex`, and the folders under `~/.shogun/accounts/`), reading nothing inside them but whether a login file is there, and names the account that uses each one already. The run page and a timeline line's runs say `on main (claude) · high`, where each run is and at which tier, and a run moved to another account on its usage limit says so (`moved to spare`, as a step with its time). Status's graphs gain one of the accounts: each account's five-hour usage over the day, from the readings its agent left.

Headroom is measured from the agents' own words, never from a login. A Claude Code session's status line (`5h 42% · 7d 18% · Opus`, at the foot of its screen) is a small script of shogun-flow's that Claude Code pipes its five-hour and seven-day windows to after each turn; the script reports them to the daemon for the session's account and reads nothing else. A Codex account's windows are asked of `codex app-server` with the account's home, every five minutes and after each turn, with no session of its own. The board shows each account's two windows and when the five-hour one resets, and keeps a history of readings for two weeks. An account nobody measured yet counts as half used, so an idle login is neither first nor last in line; a reading without a reset time ages out after six hours. A limit hit still marks the account exhausted until its reset.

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

Each repository keeps its own `shogun.config.json`, labels, roles, worktrees and off or live mode. What they share is the machine: the tmux socket, the machine guard, and a cap over every project, `maxAgents` in `~/.shogun/config.json` (3 by default). A new start needs room under both its repository's `dispatch.maxAgents` and the machine's cap. When places are free, they go to the repository with the fewest runs first, so a busy one cannot starve a quiet one.

```json
{ "maxAgents": 3, "port": 4700, "projects": ["/path/to/widgets", "/path/to/gadgets"] }
```

With more than one repository, every view shows them all, each card or row with its repository's colour and name, and the projects column filters to one; a repository has no inbox of its own: everything that needs you is in the one Inbox. Each repository keeps its colour wherever it goes, and the order of the list is kept in `~/.shogun/config.json`. Its older pages live under `/#/p/<owner>/<name>/...`.

Moving from a daemon per repository: stop the old one (a repository it still serves tells you so, with its pid), then run `shogun-flow start`. The first time the new daemon serves a repository, it brings in the runs, cards, events and settings of its `.shogun/shogun.db` (the file is left where it is), so its off or live mode carries over. Sessions started by the old daemon report to it until they end; the monitor follows them anyway.

## How agents may act

You choose on each machine, during setup (in the terminal, or on the setup page's agent step), and can change it in the board's settings. The choice is written to `shogun.config.json`, but a machine acts on it only once it is chosen there: on a fresh clone, setup shows the committed answer as a suggestion and asks again (see Working with others).

- **Prompts off.** Agents act on their own, and a guard refuses known dangerous commands (merging, force-pushing, sudo, reading credentials). This is the mode Shogun Flow is built for.
- **Prompts on.** Agents edit files freely, and every command they want to run becomes a card in your inbox. Safer, and much slower.

### What you trust

Agents' shells run in Claude Code's (or Codex's) sandbox, where gh and git have no login and the board's port is closed. Only bare gh and git lines (gh …, git push/fetch/pull/ls-remote/commit) run outside it, with your login; the guard reads each such line as bash would and allows only what a run needs, in its own repository. A bare `shogun-issue` line runs outside it too, but reaches only the daemon, with the run's own secret; the daemon acts on the project's tracker. Everything else runs inside, where it can't act as you.

Five things break it: a GitHub token in the project's environment file (`GH_TOKEN`, `GITHUB_TOKEN`), which gives every shell inside the sandbox your login; an MCP server the project allows (`agent.mcpServers`; none by default, and yours are never loaded), whose tools run outside the sandbox and the guard; a sandbox probe that found something open, which setup and `shogun-flow doctor` show as a warning naming it; a secret kept where the sandbox doesn't look, a tool's login it doesn't name or a token in a file not named `.env`, `*.pem` or `*.key`, which a session can read; and a project's local stack (`agent.localStack`, off unless turned on on this machine): its sessions may bind and reach every port on this machine, not only their own. That includes your other local services, a database you keep up, any local proxy that would carry traffic off the machine, and the board's port, which gives them nothing without a key. Docker stays closed, so you keep the services up. On Linux, Claude Code keeps each command on a network of its own: the app must start and be captured in one command, and your services are out of reach. On Codex, gh's token is readable from inside the sandbox by design: `~/.config/gh` and the keychain stay open to it, and a script can get around the guard's rule on `security`, so any command of a Codex session can act as you on GitHub; `.env` and key files stay readable too.

The sandbox and the guard keep agents in their worktree and off shogun-flow; an agent still runs as you, with your gh login, so protect your base branch.

### The guard

A guard refuses known dangerous commands:

- merging or approving a pull request: gh pr merge, gh pr review --approve, or the same through gh api
- pushing anywhere but the run's own branch: the base branch, another branch, deleting one, force-pushing, pushing tags (--tags, --follow-tags, refs/tags/…), pushing from another checkout (git -C, but a Codex session's lone push from a submodule of the worktree), and in a submodule a push that does not name the run's branch outright (git push origin HEAD:shogun/…)
- adding or removing shogun-flow's own labels (ready, plan, working, review, hold) on an issue or a pull request, and editing or deleting labels
- every gh command but what gh may do (below): issue delete or transfer, repo set-default, sync or fork, run cancel, run watch and pr checks --watch (shogun-flow watches the checks), cache delete, workflow run, pr edit of more than its title and body, pr close of another run's pull request, pr create in another repository among them; gh api writes but to the endpoints below, and graphql sent from a file
- sudo and doas
- rm -r reaching outside the worktree, or on a path worked out when it runs ($(…), backticks, a variable)
- a hard link (ln without -s, cp -l, link) to a file outside the worktree, or to one worked out when it runs: a file tool's write to the link would reach the file outside
- reading credentials (~/.ssh, ~/.aws, gh's, Claude Code's and Codex's logins, the keychain, git's credential helpers), shogun-flow's secrets or the project's environment file
- reaching shogun-flow itself: its home, its daemon file, its port, its run folders, its tmux sessions, shogun-flow stop, uninstall or remove, its launchd or systemd service
- running a download: piped into a shell, or saved and then run with sh, bash, source or ./
- gh and git commands that run outside the sandbox running a program or reading a file there: one run anywhere but the run's own repository or a submodule it declares (a repository made inside the worktree among them, and a submodule whose git config holds what git does not write there), gh in a submodule acting on another repository than the submodule's, or in a submodule not on GitHub, git's --upload-pack, --receive-pack, --exec and its options before the subcommand (but -C on a Codex session's lone commit or push in a submodule of the worktree), a remote that is not a named one, gh alias, extension, config, clones and downloads, a file flag outside the worktree and the run's own temp folder, a variable, backticks, braces or wildcards bash would expand, a variable set for the command
- git commands that destroy work outside the run or change how git runs: worktree remove, branch -D, update-ref, reset --hard origin/…, clean -x, remote add or set-url, aliases (-c alias.…, config alias.…), config --global
- with commit signing on, a commit made inside the sandbox, where the key is closed: git merge, cherry-pick, revert, rebase or am that commits, and git commit on a line with others or $(…); each answered with how to commit through git commit instead

gh runs outside the sandbox, so the guard is its only boundary, and goes by an allowlist. What gh may do:

- gh pr create (in the run's own repository), view, list, status, checks (not --watch), diff, comment, edit (title and body only), ready, review --comment, and close of the run's own
- gh issue view, list, status, comment, create, and edit (no labels)
- gh run view, list, and rerun of a run on the run's own branch
- gh auth status (without --show-token), repo view, label list, search, status, browse (no --), help and version
- gh api: reads (GET, HEAD) anywhere; writes only to issue comments, pull request comments, reviews that only comment, sub-issues and blocked-by in the run's own repository; graphql queries, and of the mutations addComment, addSubIssue and addBlockedBy only

The guard is a second layer, for what a sandbox cannot tell apart (which branch a push goes to, which gh call merges), so protect the base branch: require a pull request before merging and block force pushes. Setup and `doctor` warn when it does neither. A private repository on GitHub Free can't have branch protection or rulesets; there setup and `doctor` say so, and the sandbox and the guard are the boundary until the repository is public or the plan is upgraded.

### The sandbox

Every shell command a session runs, in either mode, runs in the agent's own OS sandbox (Seatbelt on macOS, bubblewrap on Linux), whatever way the command is spelled:

- Writes only in the worktree, the repository's git folder (but its `config` and `hooks`, and the worktree's `.git` pointer; the same in each submodule the worktree checks out), the temp directories and the package managers' caches (`~/.npm`, `~/.cache`, `~/Library/Caches`, the pnpm store and the like). Shell profiles, Claude Code's config folder (`~/.claude`, or the one `CLAUDE_CONFIG_DIR` names), `~/.shogun` and Shogun Flow's own package are not writable, and neither is any run's folder, the session's own among them (its `settings.json`, `launch.sh`, spool and the rest are Shogun Flow's; a session's scratch goes in its temp folder, `$TMPDIR`).
- No reads of the paths closed to the file tools below, nor of the run's secret, nor of the keychains (`~/Library/Keychains`).
- No reads of a file named like a secret (`.env*`, `*.pem`, `*.key`, `id_rsa*` and the other ssh keys) anywhere in the home folder, a sibling repository's `.env` and the main checkout's ignored ones among them, but those the worktree tracks, and what installs put in `node_modules`, `.venv` and the toolchains' folders (`~/.pyenv`, `~/.nvm` and the like: Python's certificates, for one). Setup lists the files git ignores in the repository that look like secrets, and says sessions can't read them. The list of tracked ones is read when the session starts.
- Network to GitHub and the package registries only (npm, Yarn, PyPI, crates.io, Go's proxy, RubyGems), plus the hosts in `agent.hosts`. Nothing on this machine: `localhost`, `127.0.0.1` and the rest are refused, so the daemon's port is out of reach however it is written. On macOS a test that listens on a local port fails inside a session (letting it listen would let it reach the daemon too); on Linux each command has a network of its own, so it works. A project whose local stack is turned on on this machine (`agent.localStack`) is the exception: its runs may bind and reach local ports directly (on macOS every one of them, the daemon's too, which hands out nothing without a key), each run starting the app on ten ports of its own from 42000 (`SHOGUN_PORTS`, with the first in `PORT`). The proxy still refuses this machine, so `agent.hosts` never names it, and Docker's socket stays closed: you keep the project's services up.

With Claude Code, the sandbox is on with `failIfUnavailable`: a machine where it cannot run (Linux without `bubblewrap` and `socat`, which `shogun-flow doctor` checks) stops the session at start, and the agent cannot ask to leave it. gh, git's remote commands (`push`, `fetch`, `pull`, `ls-remote`) and `git commit` run outside it, because they need gh's login and the key a commit is signed with; only a line that is one of them alone does, and gh or git named by a path, or in a line with `;`, `&&`, a pipe, a redirection or `$(…)`, runs inside. Out there, git runs only the hooks in the repository's own git folder, never a `core.hooksPath` in the worktree (so husky's hooks do not run in agents' commits; CI still runs its checks), and no file system monitor or submodule check. They run in the run's own repository, or in a submodule the base branch declares that the daemon checked out, while its git config holds only what git writes there: a session `cd`s into it in a command of its own (`git -C` is a line Claude Code sandboxes), commits there with the repository's own hooks, pushes the run's branch by name (`git push origin HEAD:<branch>`, never a bare `git push`), and opens the submodule's pull request with gh, which acts on the submodule's repository only, and only on GitHub. With commit signing on, only `git commit` signs, so the roles bring the base in with `git merge --no-commit --no-ff origin/<base>` and then `git commit --no-edit`. Codex runs every command in its sandbox, under a permission profile passed on the command line; gh reads its login from inside it (so there every command can act as you on GitHub, as [What you trust](#what-you-trust) says). Codex itself runs no command outside its sandbox without your approval, and even then keeps the folders the profile closes closed, so Shogun Flow's guard makes a Codex session's `git commit` itself: a line that is `git commit` alone, vetted as Claude Code's is, runs outside the sandbox in the run's worktree with git's hooks pinned to the repository's own git folder and the same settings, so it signs with your key and its hooks may write outside the worktree. In a submodule of the worktree, the line is `git -C <path> commit` (or `push`) alone, and the guard makes it through a git folder of its own over the submodule's index and objects: signed as the worktree's commits are, with none of the submodule's hooks or config, and pushed only to the run's branch at the url the repository's own config names for the submodule; from inside a submodule the daemon checked out, a lone `git commit` or `git push` is made there, as Claude Code's is. A line that is `git push` alone runs there the same way, after the guard's push rules (the run's own branch only), so it reaches GitHub with your login and the repository's pre-push hook runs; a hook that fails comes back as the push's result. Codex reads git's output as the command's result (`shogun-flow ran this commit outside the sandbox: …`, `… this push …`), and each one is a `guard.commit` or `guard.push` event with its exit status. A builder that ends blocked while its checkout holds a commit its open pull request does not has its card opened, not the pull request read as its push (`blocked.unpushed`). A commit on a line with anything else runs inside the sandbox, where a key in `~/.ssh` or `~/.gnupg` stays closed; with signing on, the guard refuses it and says to run `git commit` alone.

Every run's session also has `shogun-issue`, one command for the project's tracker, GitHub or Linear alike: `shogun-issue list [--search '<words>'] [--limit <n>] [--json]`, `shogun-issue view <id>`, `shogun-issue create --title '<title>' --body-file <file>` and `shogun-issue comment <id> --body-file <file>`. It reaches only the daemon, with the run's own secret, and the daemon does the tracker's work, so the Linear key never enters a session and each issue filed and comment posted is an event on the run (`issue.opened`, `issue.comment`), ten a run at most. It runs outside the sandbox only as a line of its own, its words plain or in single quotes (with Claude Code as an excluded command; on Codex the guard runs it and hands its output back as the command's result), and it reads a body only from a file in the worktree or in `$TMPDIR`, wherever links lead, never one named like a secret. A list leaves out the issues a skip label holds, takes in those parked in Linear's later, won't-do and waiting states, and says where each stands (`queued to build`, `on the next list`, `not queued`); a search matches titles in any state (on GitHub, bodies too). A new issue lands on no queue: on Linear, in the team's backlog.

### MCP servers

MCP tools run in the agent's own process, outside the sandbox and never seen by the guard, with whatever login their server holds: a GitHub server's tools can merge, push and change labels as you. So a session gets no MCP server by default, not even yours: Claude Code starts with `--strict-mcp-config` and a config of Shogun Flow's own, which leaves out your user and project servers, plugins and claude.ai's connectors, and denies every `mcp__` tool; Codex merges a server table passed on its command line into yours rather than replacing it, so a Codex session's launch first asks Codex which servers its config names (`codex mcp list --json`, with the session's own flags and login) and starts the session with the project's own and every other one turned off (`enabled=false`), with no plugin (`--disable plugins`) and a hook that refuses an `mcp__` tool; a session whose servers cannot be listed does not start. HR's session and the sandbox probe's never get one, and the probe checks that its session lists no MCP tool (`MCP tools: none`).

A project that needs one names it in `agent.mcpServers`, a command or a URL; its credentials come from the environment file, never the config. Settings → agent lists them with a warning:

```json
{ "agent": { "mcpServers": { "docs": { "type": "http", "url": "https://docs.example.com/mcp" } } } }
```

### Commit attribution

A Claude Code session loads none of the repository's settings, so the `Co-Authored-By` trailer and the pull request line it adds by default would ignore a repository that turned them off. Shogun Flow reads the `attribution` (and the older `includeCoAuthoredBy`) keys of the base branch's committed `.claude/settings.json`, at the base's head and never the branch's own copy, and passes those two keys to the session; nothing else in that file loads. `agent.attribution` in `shogun.config.json` wins over the file:

```json
{ "agent": { "attribution": { "commit": "", "pr": "" } } }
```

### Other ways around the sandbox

- A session gets exactly its role's tools, as an allowlist (`--tools`): `Bash`, `Read`, `Grep`, `Glob`, `LS`, `AskUserQuestion`, `TodoWrite` and what a background shell needs (`TaskStop` to end one; its output is read with `Read`; `KillShell`, `BashOutput` and `TaskOutput` are older versions' names, which a version without them drops) for a role that reads (the reviewer, the planner, HR, the probe), and `Edit`, `Write`, `MultiEdit` and `NotebookEdit` besides for one that builds. So a tool a newer Claude Code adds never appears in a session unannounced. Under that, the tools that run commands or act on this machine in Claude Code's own process under another name than `Bash`, which neither the sandbox nor the guard sees, are denied by name: `Monitor` (it runs in the same shell environment as `Bash`, and its `ws` form opens a WebSocket from Claude Code's process), `EnterWorktree` and `ExitWorktree` (`git worktree add` outside the sandbox), `Workflow`, `Artifact`, `ArtifactComments`, `ArtifactData`, `CronCreate`, `CronDelete`, `CronList`, `ScheduleWakeup`, `RemoteTrigger`, `PushNotification`, `SendMessage` and `ListAgents`; and the command guard is asked about `Monitor` as about `Bash`, and refuses it. The probe reads the tools its session lists and warns on any outside the list (`no tool outside the role's list`), and warns on the setup page and in `doctor` when none of the background shell's is among them: the sign Claude Code renamed them again.
- `WebFetch` and `WebSearch` run in Claude Code's own process, where the sandbox's network rules do not hold, so every Claude Code session is denied both; a session that needs a host reaches it from its shell, through `agent.hosts`.
- A branch can carry `.claude/settings.json` or `settings.local.json`, with hooks that would run in the next session on it (a reviewer's, a resumed builder's) before you see the pull request. Claude Code starts with `--setting-sources ''`, so it loads no settings file but Shogun Flow's own: not the worktree's, nor your user settings and the plugins they enable. It also starts with `--disable-slash-commands`, so no command or skill from the branch or from you loads.
- With no setting sources Claude Code loads no CLAUDE.md on its own either, so Shogun Flow passes the repository's: `CLAUDE.md` and `.claude/CLAUDE.md` at the worktree's root, as they are when the session starts, are copied to the run's folder (closed to the session) and appended to the system prompt (`--append-system-prompt-file`). A symbolic link is skipped, and so is a path that leaves the worktree through one (`.claude` as a link to a folder outside it would hand your own CLAUDE.md to a session on a branch a stranger wrote): every path Shogun Flow reads from a worktree is resolved and must stay under the worktree's own real path. What does not load: `@` imports inside them, CLAUDE.md files in subfolders, `.claude/rules/` and your own `~/.claude/CLAUDE.md`. The roles tell agents to read the repository's instructions first, so a nested one is still read when the work reaches it; put what every session needs in the root `CLAUDE.md`.
- A session sits in a tmux pane, and `tmux run-shell` would run a command outside the sandbox. Sessions start without `TMUX` and `TMUX_PANE`, the sandbox refuses the socket, and the probe checks that no tmux server of yours answers (`tmux closed`).
- The run's spool and the file naming its transcript, which the daemon reads, are closed to the session, so it cannot forge a signal or point the daemon at another file.

Claude Code's file tools (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`) run in Claude Code's own process, outside the sandbox, so a hook holds them to an allowlist: they write only in the worktree and the run's temp folder, wherever a link leads. A write anywhere else is refused: `~/.gitconfig` and `~/.config/git`, which name programs the unsandboxed `git commit` and `git push` run; the folders on PATH and those of gh, git, tmux, claude and node; Claude Code's config folder, `~/.claude` or the one `CLAUDE_CONFIG_DIR` names (for the daemon, or in the project's environment file), whose hooks would run in your next session; a sibling repository; and a hard link, a file with another name the allowlist cannot see (`ln ~/.gitconfig wt/x` would make `wt/x` a plain file in the worktree whose write lands in `~/.gitconfig`), so the guard refuses `ln` without `-s`, `cp -l` and `link` to a file outside the worktree too. The sandbox probe asks that hook about a write to git's config, a folder on PATH, the config folder, a sibling and a hard link, and the hook on the tools that read about a `Read` through a link in the worktree to the run's secret and to a key in `~/.ssh`, of Claude Code's `history.jsonl` and of another project's transcript, and warns when one is let through.

What is closed to them besides, in either mode, through each session's `settings.json`:

- Neither read nor changed: `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.codex`, `~/.shogun` (or `$SHOGUN_HOME`), the usual tools' logins (`~/.netrc`, `~/.git-credentials`, `~/.config/git/credentials`, `~/.npmrc`, `~/.pypirc`, `~/.cargo/credentials`, `~/.cargo/credentials.toml`, `~/.docker/config.json`, `~/.kube`, gcloud's `~/.config/gcloud`, az's `~/.azure`, op's `~/.config/op` and `~/.op`, doctl's `~/.config/doctl` and `~/Library/Application Support/doctl`, fly's `~/.fly`, netlify's `~/.config/netlify` and `~/Library/Preferences/netlify`, and vercel's `~/.vercel`, `~/.config/vercel`, `~/.local/share/com.vercel.cli` and `~/Library/Application Support/com.vercel.cli`), `~/.zshrc`, `~/.zprofile`, `~/.bashrc`, `~/.profile`, `~/.bash_profile`, `~/Library/LaunchAgents`, `~/.config/systemd`, and the project's environment file.
- Not read: Claude Code's credentials and settings (`~/.claude/*.json`, `~/.claude.json`, and the same in the folder `CLAUDE_CONFIG_DIR` names), and what its other sessions leave there, yours among them: every project's transcripts (`projects/`, with whatever those sessions printed, tokens included), the prompts typed (`history.jsonl`), their todos and the copies of the files they changed (`file-history/`). The run's own project folder stays readable, since Claude Code keeps a long tool output there and reads it back; the hook on the tools that read closes the other projects' around it. The shell snapshots (`shell-snapshots/`, your shell's functions, aliases and PATH) are closed to the file tools alone: a session's shell sources its own inside the sandbox at every command, so the sandbox cannot close the others' without it.
- Not changed: anything in Claude Code's config folder, `~/.gitconfig`, `~/.config/git`, the programs' folders, and the run's own `settings.json`, `launch.sh`, `instructions.md`, spool and `transcript`.
- Not read by `Read`, `Grep` or `Glob`: the files named like secrets the sandbox closes (above), through a guard on those tools that also follows a link to where it leads; any path that is, or leads through a link to, one of the paths closed above (`wt/aws -> ~/.aws/credentials`, `wt/hosts -> ~/.config/gh/hosts.yml`, a link to the run's secret), which the guard gets as the write hook gets the closed write paths, so the protection does not rest on Claude Code resolving links before its own rules; and `Grep` anywhere in the home folder outside the worktree, where the shell's `grep` and `rg` search inside the sandbox instead.

What else your user can read stays readable to them. Codex has no such rules, so the guard takes the same list and refuses its file edits (`apply_patch`) that name one of those paths.

A session's environment holds nothing worth taking: its run's secret, which its hooks send to the daemon, is in a file in the run's folder (mode 600) that only the hooks read.

### Remote access

The board answers this machine only, and that does not change. To use it from another device, run a proxy of your own on a private network and let the guard know about it: `shogun-flow remote on`, then on the board's Machine page the host the proxy answers on and who may come through it.

Two ways, both yours to run:

- A mesh VPN's serve command, which puts the board on this machine's private name with TLS and tells the daemon who is calling in a header (`x-forwarded-user` by default; the Machine page can name another). Add that name to the hosts list and the identities the proxy sends to the allow list. The usual one looks like `<mesh> serve --bg --https=443 http://127.0.0.1:4700`.
- An SSH tunnel from the device you are on: `ssh -N -L 4700:127.0.0.1:4700 <machine>`, then `http://127.0.0.1:4700` there. It arrives as local and needs nothing on the board; close the tunnel and the board is local again.

Either way, each device's browser is let in once. On the Machine page of a browser already let in, **link another browser** makes a link good once, for ten minutes: one for this machine (which a device with an SSH tunnel opens too) and one for each host on the list, with a code a phone scans. Over SSH, `shogun-flow open --print` on the machine prints the same link.

Through the proxy the guard is the same guard: the token cookie on every request, set only for such a link (an allowed identity alone gets none), same origin, JSON only; and on top of it the host must be on the list and the identity header must name someone on the allow list, else the request is refused like any other. An empty allow list lets nobody in. Secrets are never read or written through the proxy, and the remote settings themselves change only from this machine. `shogun-flow remote status --check https://<host>` says whether the proxy answers; the Machine page says when it was last used and by whom. Nothing here exposes the daemon to the public internet, and shogun-flow never binds to another interface.

### The board's port

The board listens on `127.0.0.1` only. Its API wants the daemon's token on every request: the CLI reads it from `~/.shogun/daemon.json`, and the board carries it in a cookie (`HttpOnly`, `SameSite=Strict`, for `/api` only, a year long and renewed as it is used), never in the page's text. The cookie is set only for a one-time key: the daemon mints one (in memory, good once, for ten minutes) when the CLI asks with the token (`shogun-flow start`, `shogun-flow open`) or a browser already let in does (the Machine page), and the browser that opens `/?key=…` gets the cookie and is sent on to `/`, so the key leaves the address bar. A request that only looks like a browser's (`Sec-Fetch-Dest: document`, `Sec-Fetch-Mode: navigate`) gets the page and no cookie, locally or through the proxy. So an open port gives nothing away: only something that can read shogun-flow's home folder, which every session's sandbox closes, can mint a key. A request a browser marks as coming from another site is refused, and no page may hold the board in a frame. Keeping agents off the port is the sandbox's job too: a session's shell can neither read the token nor reach the port (but under a project's local stack, which opens it), and the guard refuses commands that name either; the sandbox probe checks that the port hands out no token (`port-token`).

Running agents in a container or as a separate user is the stronger boundary still, for later. How each part of this was checked is in the appendix, [How it was checked](#how-it-was-checked).

## Working with others

The pull requests, comments and labels come from whoever's `gh` is logged in on the machine running the daemon: run it as the account you want them to come from.

One machine should run a repository. Two daemons on one repository would start runs on the same issues and answer each other's labels. With GitHub Issues, going live (Start on the setup page, or turning a project on) is refused while an open issue carries `shogun:working` that no run on this machine took: another daemon is working it. Stop the other daemon, or take the label off an issue where it was left over.

What `shogun.config.json` shares, once committed: the tracker and its labels, the agent and its model, the roles turned on or off, the caps per repository, whether its cards reach the phone, and the merge method. What stays on each machine, in `~/.shogun/`: the inbox and its answers, the secrets, the phone, HR's chat, the activity and the runs, the off or live mode, and three choices the config only suggests: how agents may act, whether auto-merge is on, and whether the local stack is open. A teammate who clones a repository set up for prompts off, auto-merge and the local stack gets none of them until they choose them on their machine. When the base branch has no protection (or the plan offers none), turning auto-merge on asks once more on that machine: the guard is then all that keeps an agent off main.

## Configuration

Everything works with no file. Everything below can be set on the board's **Settings** page, one tab per section (tracker, agent, roles, phone, dispatch, labels, and what it needs): each field shows its default, a value the config does not accept is marked next to its field, and a save writes to `shogun.config.json`, so you can also edit the file by hand. Commit it so your team shares the setup. The machine-wide cap goes to `~/.shogun/config.json`. Changing the tracker, its team or the agent serves the project again on save; running sessions go on.

### Secrets

API keys and the ntfy topic are secrets: `LINEAR_API_KEY`, `SHOGUN_NTFY_TOPIC`, and `OPENAI_API_KEY` for Codex on an API key. Set them on the board, in their section, or export them in the shell that starts Shogun Flow; an exported variable wins. The board keeps them in `~/.shogun/secrets.json` (under `$SHOGUN_HOME` when set), readable by you only: a file anyone else may read is refused until you `chmod 600` it. They are never in the repository or in `shogun.config.json`, and the board never shows one again: only where it comes from, and the last 4 characters of one set on the board. A secret set or cleared on the board applies at once, without a restart. Agents run as you, so they could read the store; they are kept from the obvious ways in (the guard refuses shell commands that name it, and a Claude Code session may not open it with its own tools), which guards against mistakes, not against an agent set on it. Only a Codex session starts with `OPENAI_API_KEY`, read at launch.

```json
{
  "tracker": { "readyLabel": "ready", "planLabel": "shogun:plan", "nextLabel": "next", "laterLabel": "later", "wontDoLabel": "wont-do", "comment": true, "skipLabels": [] },
  "agent": { "kind": "claude", "model": null, "permissions": "auto", "localStack": false },
  "workspace": { "baseBranch": null },
  "codeHost": { "deployWorkflow": null, "deployStatus": null },
  "dispatch": { "maxAgents": 3, "intervalSec": 60, "maxLoadPerCore": 2, "minFreeMemory": 0.1, "keepRunsDays": 30, "pull": null, "lanes": [] },
  "roles": { "review": true, "ciFixer": true, "plan": true, "off": [] },
  "notify": { "ntfy": { "enabled": true } },
  "merge": { "auto": false, "method": "squash", "allowSetup": [] },
  "tiers": null
}
```

An issue carrying one of `skipLabels` (say `["blocked", "on hold"]`, whatever their case) never starts, to be built or planned, even when it is labelled `ready`: the queue shows it waiting, "labelled blocked".

The local stack (`agent.localStack`, a switch in Settings → Agent, off by default) lets an issue that needs the app running, such as a screenshot for a help article, be done by its run instead of left to you as a follow-up. Each run then gets ten ports of its own from 42000 (`SHOGUN_PORTS`, the first in `PORT`), never shared with another live run nor holding the daemon's port, kept when its session is resumed or moved to another account, and is told to start the app there, capture what the issue needs and stop every server it started. Triage, HR and the product manager get none. When all fifty ranges are held, the run starts with the stack off and says so. It acts only once turned on on this machine, on Settings → Agent or the setup page; [What you trust](#what-you-trust) says what it opens.

A parked issue waits for something outside the repository, or for other work of the project. On a stuck, blocked or question card, type `wait until 2026-10-20` (or `wait 3 days`), `wait for https://…` (a page that must answer), `wait for pkg@1.2.3` (a version on npm's registry), `wait for owner/repo#12` (an issue closed), `wait for owner/repo PR 34` (a pull request merged), `wait for #41` (another issue of the project, closed or merged; `ENG-12` on Linear) or `wait for PR #41` (one of its pull requests merged): the issue leaves both queues under the waiting label (`tracker.waitingLabel`, `shogun:waiting`; on Linear `tracker.waitingState` when set), a live run on it stops, and shogun-flow probes once an hour, read only (the project's own work on every pass, every 3 minutes), and queues it again with a comment when the wait is over. Home and the Timeline say `waiting for pkg 1.2.3 on the registry since Tuesday`; Planning lists the parked issues with `unpark now`; a probe a month without clearing asks you once.

A builder blocked only on another issue or pull request of the project (`BLOCKED: waits for #41: it adds the table this reads`, `after ENG-12 merges`, `blocked by PR #41`) is parked on it with no card, as is a card triage says `waits` on: nothing reaches the inbox, the counts or the phone. The run stops as stopped, not blocked, so the next builder keeps its tier; the blocker is queued too when nobody has (to build, or to plan when it has no "done when"; once, never one with a hold or skip label); the issue starts again on its own once the blocker lands; and a wait still open after a day asks you once. Now shows the issue as `⏸ after #41`. An explanation that names the run's own issue still parks (`waits for PR #41: it adds the column #7 needs`, said on #7). A line that waits for two pieces of work, one closed already, or the run's own issue or pull request, or that also asks something, opens the ordinary card. When it opens with a wait on open work of the project (`BLOCKED: waits for PR #41: you could merge it first`), the run stays live on that card and is watched: once #41 lands, the card closes and the session is told to bring the base in, finish, and end as any builder does (or `BLOCKED:` again for what still holds it). When what it opens with is not open work of the project, the run's feed says so (`park.skipped`). Typing in the run panel's "say something to this agent" resumes a blocked run as its card's reply would, and closes the card, but one asking for a secret.
Deploys (`codeHost.deployWorkflow`, say `"deploy.yml"`: the workflow, by file name or name, whose runs on the base branch take a merge to production; or `codeHost.deployStatus`, say `"deploy/production"`: the commit status on the base branch that a deployer outside the repository's workflows reports, as Vercel or Netlify do; one of the two, not both, and both are fields in Settings → Dispatch) are followed with the pull requests: each merge is `live` on the first run (or status) that finished green after it, `deploying` while one runs, and its deploy `failed` when the last one after it ended red. A merge that went live stays live. The stage strip gets a Live stage after Merged: a merge moves on to it once its deploy went live, and Merged keeps what waits for a deploy (a failed one held there). Done says it per merged pull request with a merge-to-live median, the timeline adds the step and reads `live`, and a failed deploy opens one card: run the deploy again, or give the base branch to a ci-fixer. A commit status cannot be run again, so the card of a failed status deploy offers the ci-fixer alone, and with no ci-fixer it opens no card: the `deploy.failed` event and Home's stopped item say it. Roles may run `on deploy.failed` and `on deploy.live`.
The next list keeps the queue fed. An open issue labelled `next` (`tracker.nextLabel`; on Linear, the state named in `tracker.nextState`) is lined up, and Planning ranks the list by drag. With `pull` on (a switch on Planning and on Settings → Dispatch, per machine like the dispatch mode, off by default), each dispatch pass that finds fewer queued issues than the target (`dispatch.pull`; twice the project's cap when empty) queues the top of the list: to plan, or straight to build when the issue says when it is done already or nothing can plan it. One issue a pass, an `issues.pull` event each, and the Timeline says `pulled from next` on the issue's line. Queuing an issue any other way takes it off the list.

Serial lanes (`dispatch.lanes`, say `[{ "name": "db", "paths": ["packages/db/migrations/*"] }]`) keep pull requests that would conflict every time, two migrations or two edits of one generated file, from being open at once. A lane is held while an open pull request touches one of its paths, or while a builder works on an issue whose plan names it (`lane: db` on a line of its own; the planner writes it when the plan touches the lane's paths, and `{{lanes}}` tells it which). An issue in a held lane waits, "waits for the db lane (#41)", the lane's pull request merges first in the merge line, and a builder in a lane is told what it merges after. Patterns are from the repository's root: `*` matches within one segment, `**` across them, a bare file name matches it anywhere.

While the machine is busy, nothing new starts: above `maxLoadPerCore` (the 1-minute load average per core) or below `minFreeMemory` (free memory as a share of the total), the queue shows why each issue waits. Sessions that already run are never touched.

### What it keeps on disk

The daemon's database, `~/.shogun/shogun.db`, keeps every run, card and event. Each run also has a folder in the repository's `.shogun/runs/` (its prompt, launch script and settings), and each live issue a worktree in `.shogun/worktrees/`, let go a minute after its run ends. A worktree checks out the submodules the base branch declares, as origin has it (a clone of each per run and per review; a repository without `.gitmodules` pays nothing), writing each one's url into the repository's config as `git submodule init` would when it names none; a session may commit in them but not change their git config or hooks. A worktree whose submodule holds changes or commits on no remote is kept.

Once a day a sweep tidies up: the folder of a run that ended more than 30 days ago goes, while its row stays, so History, Done and the numbers keep their past; events older than 180 days go too, but merges, reverts and settings changes. Each sweep writes one event, under the daemon's kind on Activity ("kept 30 days: removed 120 run folders"). Change the 30 days with `dispatch.keepRunsDays`, or on Settings under Dispatch.

The sweep, and the first pass after a start, also reap what runs leave behind. A process a run started (it carries the run's id, descends from one that does, or started while a run worked in that worktree) still working inside a worktree that is gone, or whose run ended more than an hour ago (a test runner left watching, a browser a test started, a dev server), is ended, with an event naming its command ("ended pnpm vitest --watch in issue-8: its run ended"); nothing outside `.shogun/worktrees/` is ever touched, and never a live run's. A process no run started, such as your own session that went into a worktree, is only named in one event ("left alone 2 processes no run started: …"), never ended. A worktree of a run that ended an hour ago which cleanup missed is removed. A folder under `.shogun/worktrees/` that no run of this machine made is only listed, on the Machine page under "Worktrees left behind", with `remove` beside it. The daemon's own loops are watched too: one whose pass has not finished in three intervals is started again, Activity says so, and `shogun-flow status` lists each loop with its last tick.

The daemon's log, `~/.shogun/daemon.log`, says what each pass decided, one timestamped line each, however the daemon was started: a start line per start, a line per dispatch pass that started something or found a different reason not to (`dispatch: acme/widgets nothing ready · acme/gadgets #204 waits for #331 · 1 of 1 working`), each run's start and end, each review, merge, ci-fixer and hand-over, every error caught with its stack, the sweep, and the machine sleeping. It answers "why did nothing start in the last hour" without the database, and holds no secret. `shogun-flow status` shows its last 20 lines. It is never trimmed: delete it when it grows too large.

### Issues in Linear

Issues can come from Linear while the code and its pull requests stay on GitHub. Set the tracker to Linear with your team's key, and set a personal API key (Linear's settings, Security & access) as `LINEAR_API_KEY`, on the board or in the environment (see Secrets). The key is never in the config file. On the board, **Check** tries the key, the team and its states.

```json
{
  "tracker": { "kind": "linear", "team": "ENG", "readyLabel": "ready", "workingState": "In Progress", "reviewState": "In Review" }
}
```

An issue of the team is ready when it carries the ready label, or, with `readyState` set (say `"Todo"`), when it is in that workflow state. A run's start moves the issue to `workingState` and takes the ready label off; handing its pull request over moves it to `reviewState`, and its pull request merged moves it from either to the team's completed state. Each step is also a comment on the issue, unless `comment` is `false`. Issues are named by their key (`ENG-123`) on the board, in branches (`shogun/eng-123-...`) and in the pull request, which says `Closes ENG-123` so Linear's GitHub integration links the two. An issue is queued to plan by the plan label (made in the team when missing), or, with `planState` set (say `"To Plan"`), by being in that workflow state; blockers and open sub-issues hold it as they hold a ready issue. The planner's session cannot reach Linear, so Shogun Flow does the Linear part: it hands the planner the issue's comments (the last 20, oldest first), and the planner gives the issue's whole new description in its last message, between a `PLAN DESCRIPTION` line and an `END PLAN DESCRIPTION` line, which Shogun Flow writes into the issue. A `PLAN READY` without it is held on a blocked card. A planner that would split the work files nothing: it lists the parts in a `## Parts` section for you to file. Two more states say where a planned issue goes: `plannedState`, where it moves on `PLAN READY` (set it to the ready state to have it queued to build at once, with no card; any other state still asks you on a card), and `needsInputState`, where it moves on `PLAN BLOCKED` (the blocked card opens all the same). Unset, the issue stays where the run left it and the card asks, as on GitHub. `shogun-flow doctor` checks the key, the team and its states, the planning ones among them.

```json
{
  "tracker": { "kind": "linear", "team": "ENG", "readyState": "Todo", "planState": "To Plan", "plannedState": "Todo", "needsInputState": "Needs Input" }
}
```

### Agents

`agent.kind` is `claude` (the default), `codex`, or `auto`, and every role runs on it. A role may name its own in its frontmatter, `agent: codex`, so a team can build with one agent and review with the other. A Claude Code run always names its model: the role's `model:`, the tier's model, `agent.model`, then the built-in medium model (`sonnet`). HR, the product manager and triage use the same fallback. Codex uses its own default when no model is named. `shogun-flow doctor` checks each agent in use is installed and logged in (under `auto`, both). Codex on an API key rather than a login takes `OPENAI_API_KEY`, set on the board or exported (see Secrets).

`auto` makes one pool of every account on the machine, Claude Code's and Codex's, and a builder takes the one whose windows will be least spent (see Accounts), so a builder overflows to Codex when the Claude accounts are full. Only the builder: a reviewer, a planner, a ci-fixer, triage, the roles on a clock or an event, HR and the product manager run on Claude Code whatever `auto` says, unless a role names `agent: codex` itself. Before a builder lands on Codex in a repository, shogun-flow checks that Codex loads its config there (`codex mcp list --json` with the account's home, the branch's own `.codex/` left out), that it still does with every MCP server but the project's turned off (a project server named like one of yours with another transport clashes: `the project's MCP server linear clashes with one of the same name in codex's own config (…)`), and that a Codex session there can commit: a throwaway commit made as the guard makes a session's (see What you trust), in a worktree of its own in a temp folder, removed after, so nothing is left in the repository. Signing and a commit hook that writes outside the worktree work there; a signing that fails (`commit signing fails (…)`) or a commit hook that fails (`the commit hook fails (…)`) still sends the builder to Claude Code. The answer is kept ten minutes; when Codex is not ready, the builder goes on the best Claude account instead and the run carries a `run.warn` event saying why (`codex cannot work in this repository (the commit hook fails (…)): the run goes on claude instead`). A role file may carry a `## codex` heading: everything from it to the end of the file is the prompt a Codex session gets in place of the body before it (with its own headings, if it needs them); without one the same prompt goes to both. Each run's page and the Team feed say which agent and account it is on, and the run's start line says `on codex` when it went there.

Codex reports through its hooks, as Claude Code does: its session id (so a run whose session died picks the conversation up again with `codex resume`), the prompts it is sent, its pull request, the end of each turn with its last message (so `READY PR <n>`, `BLOCKED:` and `REVIEW OK` work the same), its tokens (read from its session file; cached input is counted as cache reads) and the end of the session. The hooks are passed on the command line, so nothing is written to `~/.codex` or to the repository. Codex asks you to review a hook before it runs one; Shogun Flow passes its own already trusted (with the hash Codex keeps for a hook you trusted) and trusts nothing else. A branch's own `.codex/` (its config, MCP servers, rules and hooks, which would otherwise set the session's own boundary) is never loaded: before a Codex session or its readiness check starts in a worktree, the folder is taken out of it, its files marked `--skip-worktree` in that worktree's index so git sees nothing changed and no commit deletes them, and the session cannot write it again. The worktree is trusted on the command line, so Codex asks no question about it.

How agents may act, on Codex:

- **Prompts off**: every shell command in Codex's sandbox under the run's permission profile (`-c default_permissions="shogun"`, the profile in the run's `permissions.toml`, network through Codex's proxy), no approvals (`--ask-for-approval never`), and the guard in front of every shell command, as with Claude Code. `--sandbox` is never passed: it would win over the profile.
- **Prompts on**: the same sandbox, with `--ask-for-approval on-request`: whatever goes beyond it becomes a card in your inbox.

What Codex does not report, so it works differently from Claude Code:

- Questions with choices: Codex has no tool that asks you one outside its plan mode. The roles' `{{ask}}` tells each agent how to ask: Claude Code with its question tool, Codex by ending its turn on the question and lettered options (`A)`, `B)`). Shogun Flow turns such a turn into a card with those choices and types your pick back (`B) /healthz`). What it types into a Codex session ends with a space, so a last word starting with `@` or `$` does not leave Codex's completion list open to take the Enter, and an answer still in Codex's input after Enter gets Enter once more. A question asked any other way comes to you as a card with the agent's message; you answer by text. The setup page's agent step and `shogun-flow doctor` say these differences when the agent is Codex.
- Progress: there is no hook for its plan, so a Codex run shows no stage.
- A turn that fails on the API (no connection, a usage limit) fires no hook: it is read off the screen once the session has stayed quiet a few minutes.
- A reviewer on Codex is kept from changing files by refusing its edit tool (`apply_patch`) and its pushes; as with Claude Code, a shell command could still write.

### Tiers

An issue's tier, `low`, `medium`, `high` or `xhigh`, says how hard it is, and with a tier table (`tiers`) it picks the model and the effort each run on the issue starts with, so a typo-sized issue never burns the expensive model and a hard one gets more than a typo's effort. The tier comes from, in order: the plan's `Effort: <tier>` line (the planner writes one); the tracker's estimate (GitHub `size:XS` → low, `size:S` and `size:M` → medium, `size:L` and `size:XL` → high; Linear's estimate 1 → low, 2 and 3 → medium, 5 and up → high); else `medium`. An issue in a serial lane (its plan names one, or its pull request touches a lane's paths) is raised to at least `high`. A role pins a tier for its runs with `tier: high` in its frontmatter, and the issue's own `tier:<name>` label (`tier:xhigh`) overrides everything. A builder that ends blocked or failed and is built again (your retry, the issue queued again) starts one tier up, `xhigh` staying `xhigh`, with a `run.tier` event; a ci-fixer and a session re-homed on another account are not retries. The tier shows on the run page, in the timeline's steps (`building (high)`) and beside each account's live runs on the Machine page.

The table lives in `shogun.config.json` under `tiers`. Without it (`null`, the default), every run starts on `agent.model` and no effort is passed, as before; with it, a field left out keeps its default, so `"tiers": {}` turns the defaults on and `"tiers": { "high": { "claude": { "effort": "max" } } }` changes one thing. Per tier: the Claude Code model and `--effort` (`low`, `medium`, `high`, `xhigh`, `max`), the Codex model and `model_reasoning_effort` (`minimal`, `low`, `medium`, `high`, `xhigh`), and `burn`, the share of an account's five-hour window one run of the tier is expected to spend per hour. A role's own `model:` still wins over the table's. A model name that is not one word is refused at load with its key named. The built-in roles pin some of it: the reviewer and the security reviewer run on `opus` and the UX reviewer on `sonnet`, whatever the issue's tier (the effort still follows it); the planner runs on tier `high`, the flaky-test hunter on `medium`, the gardener and the dependency updater on `low`.

Codex names no model by default: the names an account offers change, so a run starts on Codex's own default unless the table names one. A model in the table or on a role that the agent does not offer (Codex's: the models cache in its home, `models_cache.json`) is a warning on the setup page and in `doctor`, and a run on it starts on the agent's default with a `run.warn` instead of failing.

| Tier | Claude Code | Codex | burn |
| --- | --- | --- | --- |
| `low` | sonnet, effort low | its default, low | 6 |
| `medium` | sonnet, medium | its default, medium | 10 |
| `high` | opus, high | its default, high | 18 |
| `xhigh` | opus, xhigh | its default, xhigh | 25 |

### A note to every agent

Sometimes every agent needs to know something now: the staging database is down until noon, nobody touches the billing module today. A note is set on Settings → Notes, on the Team page above the feed, from the terminal (`shogun-flow note <path> "…"`), or by asking HR in its chat. It is typed into every live session of the project at once, as `NOTE FROM THE OWNER: …` (a session waiting on a prompt is skipped and said so: typed there, it would answer the prompt), and every session that starts later is told it with its instructions, until it is cleared (`clear` on the board, `shogun-flow note <path> --clear`). The note is kept on this machine, never in the repository, and every session reached is an event on Activity.

### An environment for sessions

A project can name an environment file whose variables every one of its sessions starts with (builder, reviewer, CI fixer and planner), so its agents can use their own cloud credentials profile, another Claude Code config dir (so another account) or their own tool settings, without touching the daemon's environment or the other projects':

```json
{ "agent": { "envFile": "~/.config/shogun/widgets.env" } }
```

```sh
# ~/.config/shogun/widgets.env
AWS_PROFILE=widgets-agent
CLAUDE_CONFIG_DIR=~/.claude-widgets
```

It is unset by default. The file is dotenv (`KEY=value` lines, `#` comments, optional quotes), `~` is your home directory, and it stays outside the repository: a path inside it is refused. It is read when each session starts, so a change applies to the next run without a restart, and its values are never written to the run's directory. Its variables go on top of what a session already gets; Shogun Flow's own (`SHOGUN_*`) always win, and the variables that mark a session as running inside another (`CLAUDECODE` and the like) are ignored. A GitHub login is never passed to a session either: `GH_TOKEN`, `GITHUB_TOKEN`, their enterprise forms, `GH_CONFIG_DIR`, `GIT_SSH`, `GIT_SSH_COMMAND`, `SSH_AUTH_SOCK` and the askpass helpers are dropped, because gh and git have no login inside the sandbox on purpose; setup, Settings and `doctor` warn while the file sets one, and the run's events note it. It is treated like the secrets: a file anyone else may read is refused until you `chmod 600` it (a run that would start with it fails with that message), the board shows only its path and the names it sets, and the guard refuses shell commands that name it, while a Claude Code session may not open it with its own tools. Set it on the board under **Settings → agent**; `shogun-flow doctor` checks it exists, is private and parses. The board can also edit its variables by name: values are write-only, so it never shows one back, and it keeps the file's comments and order. With no file yet, the board makes one for you at `~/.shogun/env/<owner>__<name>.env` (mode 600) and points `agent.envFile` at it.

### Roles

A role is a markdown file: a few lines of frontmatter (`name`, `title`, `description`, `on`, and optionally `model`, `agent`, `tier`, `default` and `paths`) and the prompt a session starts with (a `## codex` heading opens the prompt a Codex session gets instead; see Agents). The built-in ones, `builder`, `reviewer`, `ci-fixer`, `planner` and, `triage`, and thwo reviewers that ship off, `security-reviewer` maintenancd `ux-re vieweroles below`, are in [`roles/`](roles/). To change one, copy it to `.shogun/roles/` in your repository under the same name, edit it and commit it. Any other file there adds a role. `.shogun/` ignores everything except `roles/`.

`on` says when a role runs, a place in the pipeline, `card` (when a card opens) or a schedule:

| `on` | Runs | Built-in |
| --- | --- | --- |
| `plan` | on an issue labelled to be planned, or on Linear in the plan state | planner |
| `before-build` | on a ready issue, before the builder; the builder starts with its report | |
| `build` | on a ready issue, ending on a pull request | builder |
| `after-build` | on the builder's green pull request, next to the reviewer | reviewer, security-reviewer, ux-reviewer |
| `red` | on a pull request that is red or stops merging: fresh from a builder, handed over, or the base branch itself | ci-fixer |
| `after-merge` | on a pull request once it is merged, within a day | |
| `card` | when a card opens, before the inbox and the phone see it; one role at most, in a headless session that reads only | triage |
| `every 30m`, `every 2h` | on the project as a whole, once per period (5 minutes to 7 days) | |
| `every 2h when idle` | once per period, and only while no builder is at work and nothing ready could start | |
| `at 07:00`, `at 08:30, 18:30`, `at 07:30 mon` | on the project, once per time of day (the machine's local time); with a day of the week, on that day; a day missed is not made up | |
| `on deploy.failed`, `on pr.red`, any event type | on the project, when the daemon writes the event for it, the event in `{{event}}`; never on an event a run of the role itself wrote | |

Three built-in roles keep a project healthy while nothing else runs. They are off until you turn them on (`default: off` in their file; the switch is on Settings → Roles, or `roles.on` by name), and they read only: they read and file issues through `shogun-issue` (the same on GitHub and Linear), and queue nothing themselves.

| Role | Runs | What it does |
| --- | --- | --- |
| `gardener` | every 2 hours, when idle | reads the open issues and the last week's reviews for small, safe cleanups, and queues one or two existing issues to plan, or files one; two a day at most |
| `flaky-hunter` | at 07:00 | reads the last seven days of workflow runs for checks that failed and then passed on the same commit, and files one issue per cause with the runs, dates and the failing test |
| `dependency-updater` | Mondays at 07:30 | runs the package manager's audit and outdated commands and files one issue per group, security advisories first, then majors, then the rest |
| `product-manager` | every 6 hours, and when an issue is opened | reads the backlog against the project's goal and proposes what comes next, what waits and what to drop; every move is a suggestion on What's next you accept or reject |

A role on the project as a whole (a schedule, an event) asks shogun-flow to queue issues by ending its report with `QUEUE TO PLAN: #12, #34`: the daemon marks them through the tracker (a session may not touch shogun-flow's labels), two a day per role at most, each an event on Activity.

The product manager proposes, never moves. Write the project's goal on What's next or Planning (one paragraph; `{{goal}}` in its prompt), turn the role on, and its report ends with `PROPOSE` lines: `PROPOSE build #10: <why>`, `PROPOSE plan #11: <why>`, `PROPOSE next #12 at 2: <why>`, `PROPOSE later #13: <why>`, `PROPOSE wont-do #14: <why>`, `PROPOSE duplicate #15 of #9: <why>`, `PROPOSE split #16: <title> | <title>`, and a new issue, `PROPOSE file: <title>` with the issue's body on the lines under it up to `END PROPOSE` (`PROPOSE file and build: <title>` when one builder could finish it in a day). Each becomes a suggestion on What's next (never an inbox card: it counts nowhere and reaches no phone) and a chip on the issue on Planning; accepting writes the tracker (queued to build or to plan, the next list and its rank, the `later` or `wont-do` label, on Linear the states `tracker.laterState` / `wontDoState`; a duplicate is closed with a comment, on Linear marked a duplicate of the original (the relation first, which Linear's duplicate state requires); a split leaves the pieces as a comment for you to file; a new issue is filed with the body the product manager wrote, as the board's own form files one, and queued to build when the line said so, on a tracker that can file one, else the line is left out and the product manager is told so), rejecting moves nothing. A move to next or later left two hours is accepted on its own, unless triage's rules say to ask you every time on `proposal: next` or `proposal: later`; building, planning, closing, duplicates, splits and new issues always wait for the click. After the `PROPOSE` lines its report (and each chat reply) ends with a `BRIEFING` … `END BRIEFING` block, two or three sentences that open the Plan page; and while the project has no goal, or a vague one, a `GOAL` … `END GOAL` block, the goal it would aim for, which the Plan page and Planning offer with a "Use this goal" button until a goal is written. A role with a schedule may also run on an event: `also: on issue.opened`.

Three more lines of frontmatter shape a role on a clock or an event: `cooldown: 20m` (not again within the window after a start), `once: false` (several live runs at a time; `true`, the default, is one), and `only: { label: "Bug report" }` or `only: { state: "Backlog" }` (start only while such open issues exist; they are listed in `{{issues}}`; a state is Linear's, GitHub issues have none).
Two more lines of frontmatter shape a role at `after-build`: `default: off` (the role ships off and runs only once the project turns it on, by name in `roles.on` or with its switch on Settings → Roles: the two extra reviewers) and `paths: "**/*.tsx, **/*.css"` (the role reads only pull requests that touch a matching file; one that touches none passes it without a session, as `REVIEW OK`, with a `review.pass` event: the UX reviewer reads only the interface). Three more shape a role on a clock or an event: `cooldown: 20m` (not again within the window after a start), `once: false` (several live runs at a time; `true`, the default, is one), and `only: { label: "Bug report" }` or `only: { state: "Backlog" }` (start only while such open issues exist; they are listed in `{{issues}}`; a state is Linear's, GitHub issues have none).

The prompt may use placeholders, filled when a run starts. One that does not exist stays as written, and one the role's trigger leaves empty is empty. A role's page on Team lists the placeholders its prompt uses and warns about both.

| Placeholder | Holds | Filled at |
| --- | --- | --- |
| `{{issue}}` | the issue as shown: `#42`, `ENG-123` | every place and `card`, not a schedule |
| `{{number}}` | the issue's id in the tracker: `42`, `ENG-123` | every place and `card`, not a schedule |
| `{{title}}` | the issue's title; on a schedule, the role's title | everywhere |
| `{{body}}` | the issue's description, `(no description)` when empty; on a schedule, the role's description | everywhere |
| `{{url}}` | the issue's address in the tracker | every place and `card`, not a schedule |
| `{{repo}}` | the repository's slug: `acme/widgets` | everywhere |
| `{{branch}}` | the branch the session works on: the run's branch, or the base branch for a role that reads before a pull request exists, after merge or on a schedule | everywhere |
| `{{base}}` | the base branch pull requests go to: `main` | everywhere |
| `{{pr}}` | the pull request's number; empty for `build`, where the builder opens it (set only when a review sends it back), and on a card of a run without one | `after-build`, `red`, `after-merge`, `card` |
| `{{ask}}` | how the role's agent asks the owner a question, one clause | everywhere |
| `{{lane}}` | for a builder on an issue whose plan names a serial lane (`lane: db`): one sentence naming the lane and the pull request holding it, so it knows what it merges after; empty otherwise | `build` |
| `{{lanes}}` | the project's serial lanes (`dispatch.lanes`), one per line as `name: paths`; `(none)` without any | everywhere |
| `{{stack}}` | whether the session can run the project's app. For a run: what its shell can reach on this machine, and what to do when the issue needs the running app. On a card: the same in one sentence, for triage | everywhere |
| `{{reading}}` | how the role reads its issue in the tracker: on GitHub with `gh issue view --comments`; on Linear from the description in the prompt and, for a planner, the issue's comments, which shogun-flow reads for it | every place and `card`, not a schedule |
| `{{writing}}` | how a planner writes the issue's new description: on GitHub with `gh issue edit --body-file`; on Linear in its last message, between a `PLAN DESCRIPTION` line and an `END PLAN DESCRIPTION` line, which shogun-flow writes into the issue | every place and `card`, not a schedule |
| `{{splitting}}` | how a planner splits work too big for one pull request: on GitHub, sub-issues and blocked-by links filed with `gh`; on Linear, a `## Parts` section for the owner to file | every place and `card`, not a schedule |
| `{{card}}` | the card as the agent wrote it: its kind, whether its run waits on it, its text, its choices and its detail | `card` |
| `{{feed}}` | the run's feed: what its session did and said, oldest first | `card` |
| `{{message}}` | the run's last message, or `(none)` | `card` |
| `{{checks}}` | the run's pull request: its state, checks and conflicts, and the base branch's checks; `(no pull request)` without one | `card` |
| `{{answers}}` | the owner's last answers to cards of the same kind on the project, newest first, each named by its card; `(none yet)` without any | `card` |
| `{{rules}}` | what triage learnt on cards of the kind: the patterns the owner wants asked every time, and the answers counted towards a rule so far; `(none yet)` without any | `card` |
| `{{event}}` | the event the role runs on: its type and summary (`deploy.failed: the deploy of #41 failed`); empty on a schedule | `every`, `event` |
| `{{issues}}` | the open issues the role's `only:` matches, one a line with id, title and address; `(none)` without any, and empty for a role without `only:` | `every`, `event` |
| `{{goal}}` | the project's goal as the owner wrote it on Planning (`<project>:goal`), one paragraph; `(no goal yet)` without one | `every`, `event` |

`plan`, `build` and `red` are one role's each. Roles at every other place read and report: a worktree of their own, no tool that edits files, no push. The pull request waits for every `after-build` role; one that ends on `REVIEW CHANGES: <reason>` sends it back to a builder as the reviewer does, once per pull request, and one that ends otherwise just reports. Only a `REVIEW OK` lets auto-merge take it. A role at `after-merge`, on a schedule or on an event is a new start: it waits for the project to be live, for a free place under the caps and for the machine to have room, and for its own cooldown, for a live run of it to end and for an issue its `only:` matches. A role whose `on` is not one of these is refused, and the board says why on Roles and in settings. Settings shows each role's trigger and turns any of them off for the project (`roles.off`, by name; the built-in ones keep `roles.review`, `roles.ciFixer` and `roles.plan`; one that roleships off by default is turned on by name, in `roles.on`).

The reviewer changes no code: it works in a worktree of its own, its session has no tool that edits files, and the guard refuses its pushes. Set `roles.review` to `false` to hand pull requests over without a review.

Two more reviewers ship off and read beside it once turned on (`roles.on: ["security-reviewer", "ux-reviewer"]`, or their switches on Settings → Roles): the security reviewer reads the diff for what an attacker would use (injection, a missing check, a record not scoped to its tenant, a secret in the tree, data the caller may not see), and the UX reviewer reads a pull request that touches the interface (its `paths:` name the files) for its states, feedback, accessibility, copy and locale parity. Each ends on `REVIEW OK` or `REVIEW CHANGES: …` as the reviewer does, and the pull request waits for all of them.

### Example roles

Some roles belong to one product, not to the package: a watch over production, a tester that walks the product after each deploy, a weekly release-notes writer. They ship as examples in [`examples/roles/`](examples/roles/), each with a setup section the owner fills in, and nothing in them names a vendor, a host or an account:

| Example | Runs | What it does |
| --- | --- | --- |
| `on-call` | `every 3h` | a read-only watch: reads the health endpoints and logs named in its setup, files one issue per incident, and when production is down asks you one decision. For a copy that runs when a deploy fails, set its `on:` to `on deploy.failed` |
| `uat` | `on deploy.live` | walks the scenarios in the repository's own file through the browser tool you name, on a test environment, and files what breaks with screenshots |
| `release-notes` | `at 16:00 fri` | writes customer-facing notes from the week's merged pull requests, in the languages you name, as a pull request for you to publish |

`shogun-flow roles` lists the built-in roles and the examples; `shogun-flow roles add <example>`, inside the repository, copies one into `.shogun/roles/` (never over a file that exists). The Team page's `add a role` does the same with a click. Open the copy, fill in its setup section, commit it: from then on it is the repository's own role, listed and run like any other.

On a pull request that changes the agents' instructions (`CLAUDE.md`, `AGENTS.md`, `.claude/`) the reviewer only advises and you decide: auto-merge holds it for you, with the reviewer's findings on its card. A `.claude/` change is always held, but what the project allows in `merge.allowSetup`; a `CLAUDE.md` or `AGENTS.md` change merges on its own only when the reviewer says it just keeps a description in step (`SETUP DOCS ONLY`, see [auto-merge](#auto-merge)).

The CI fixer works on the pull request's own branch: it first takes in whatever was pushed to it since, then merges the base, and it never force-pushes. A pull request red on its builder's push gets one at once, in the place the issue holds, and a reviewer reads what it pushes as it would have read the builder's. On a handed-over pull request it is a new start like any other, so it waits for a free place under `dispatch.maxAgents` and for the machine to have room, and the pull request gets one CI fixer run a day at most: if it turns red again the same day, you get a card instead of another run. A pull request the CI fixer brought back is handed to you; it is not merged on its own. Set `roles.ciFixer` to `false` to leave red pull requests alone.

A check that is broken on the base branch is nobody's pull request to fix: when a pull request's failing checks fail on the base at its head too, it waits for the base, with no card and no fixer of its own (Home lists it under stopped as waiting for the base's checks), and one CI fixer run starts on a branch from the base, once per red commit, whatever the cap, and opens its own pull request against the base for you to merge. Once the base is green, each held pull request is updated with it so its checks run again (or its failing checks are asked for again when there is nothing to take in), and it goes on from there.

The planner changes no code either: like the reviewer it reads a worktree of its own, at the base branch, and the only thing it changes is the issue's description. It starts under the same cap and machine guard as any run. It ends on `PLAN READY`, which opens a card with the plan's summary and two choices (build it, or not yet), or on `PLAN BLOCKED: <reason>`, which opens a card like a blocked builder. An issue labelled both `ready` and `shogun:plan` is built, not planned. Set `roles.plan` to `false` to ignore the plan label. Its prompt names no tracker: `{{reading}}`, `{{writing}}` and `{{splitting}}` say how the issue is read, written and split where it lives (through `gh` on GitHub; on Linear, through Shogun Flow, which reads the comments and writes the description).

### Triage

Triage reads every card before you do. When an agent asks a question, gets stuck, fails or reports, the card is pending for a few seconds while the `triage` role (`on: card`, Sonnet by default) reads it in a headless session that only reads: the card, the run's feed and last message, the pull request's state and checks, the base branch's checks (through `gh`), the issue, and your last twenty answers to cards of the same kind on the project. It answers with one of four verdicts. `handled`: it answered on your behalf, the way an ordinary engineer would (bring main in and carry on, the sandbox cannot run something CI covers, a flaky check, a style choice), the session gets the reply as yours would, and the board shows a line; nothing reaches the inbox or the phone. `question`: you must decide, and the card reaches the inbox and the phone as one plain sentence under 160 characters with two or three short choices (`#585: the weekly-review endpoint is built, but main's own tests are red so it can't merge. Fix main first, or merge anyway?`, with `fix main first` and `merge anyway`); the agent's own words stay behind "show the agent's note". `note`: nothing needs you, and the card closes as a line on the board. `waits`, on a question or a blocked card: the agent can only go on once another issue or pull request of the repository lands (or the base branch is green again), so the card closes and the issue is parked on that work (see parked issues). A report of a handed-over pull request is rewritten to two plain lines: what changed, and whether anything is on you. Triage never merges, pushes to the base, touches a secret, spends money or touches production, and a card it cannot answer in a minute, or answers badly, goes through as written with a `triage.failed` event. Its rule of thumb is in [`roles/triage.md`](roles/triage.md): copy it to `.shogun/roles/` to change what it may decide. Idle cards (a session waiting for input) and permissions never go through triage; permissions are yours, and an idle session is resumed or stopped by shogun-flow itself. Triage runs on Claude Code; a project on Codex gets every card as written. Settings → Agent shows the triage role and its model, Team shows it with its numbers, and `roles.off` turns it off.

Triage learns from your answers. When it handles a card by following one of them (the card it followed is its precedent, named on the board's line), the answer counts towards a rule, and the third time the same answer is applied on a project, one card in the inbox asks: "Three times I answered '…' when …. Make it a rule?" `yes` writes the rule under "Rules the owner confirmed" in `.shogun/roles/triage.md` (made from the built-in role when there is none), left for you to commit so the team shares it, and from then on triage applies it without a precedent; `not this one` never proposes it again; `ask me each time` makes that situation a question every time, which triage can no longer handle. Dismissing the card leaves it for later: the count starts again. Team's triage card lists the confirmed rules with how often each was applied, the pending ones with their count of three, and the situations you asked to see every time. A rule you answer against twice (a question triage asked on the rule's pattern, answered otherwise) is withdrawn from the file, with a line on the board, and proposed again only after three new identical answers.

### Phone notifications

Cards that block a run can reach your phone through [ntfy](https://ntfy.sh): there is no account to create. The phone is the machine's, one for every project: set it up once on the board's machine settings (`#/machine`, linked from the overview, from each project's phone settings, and offered by the first project's setup). Install the ntfy app, generate a topic there (a name nobody could guess) and scan its code, or set your own as `SHOGUN_NTFY_TOPIC`; **Send a test** checks it reaches you, and a second phone subscribes the same way. Or set the topic in the environment:

```
SHOGUN_NTFY_TOPIC=<your topic> npx shogun-flow
```

The topic is a secret (anyone who knows it can read the messages), so it is never written to the config file (see Secrets). Without it, nothing is sent, and `shogun-flow doctor` says how to turn it on. What is sent: a permission, and a card triage read and turned into a question for you (an agent's question, a blocked or failed run, with a high priority for the last two); with triage off or failed, the cards a run waits on as before: a question, a permission, a session held on a prompt, a blocked or failed run. Never a session that is only waiting for input (an idle card: the daemon resumes or stops it itself), never a card triage handled or noted, never a report of a finished pull request, never your own task. A message holds the issue's title, the card's question and its lettered choices, never a screen or a diff. You still answer in the inbox. The machine's settings also hold the server (your own ntfy server, kept in `~/.shogun/config.json` as `phone.server`) and turn the phone off for every project (`phone.on`). A project only turns its own cards on or off: `notify.ntfy.enabled`, the one line in its phone settings and on its setup's last step.

### Digest

Twice a day, when you turn it on, a short note of what shipped, what is stuck and what waits for you, over every project on the machine: at most ten lines, merges and deploys first, then each stall with why, then each open card but your own tasks (on Home a link to it), and one line on the accounts' headroom. It is written as an event (under Home's sentence, folded as "this morning's digest"; on the Activity page under the daemon's events) and sent to the phone as one message when the phone is on. Turn it on and set the times on the machine's settings (`#/machine`, `digest.on` and `digest.at` in `~/.shogun/config.json`, times of day as a role's `at`: `08:30, 18:30`). A window with nothing shipped, nothing stuck and nothing waiting sends nothing.

### Auto-merge

Off by default, and setup does not ask. It is honoured only on a machine where it was turned on, or confirmed: a committed `merge.auto: true` on a fresh machine stays off there until the setup page's "turn it on here" or the switch in settings. Set `merge.auto` to `true` (or turn it on in the board's settings) and Shogun Flow merges a pull request itself, with `merge.method` (`squash`, `merge` or `rebase`), once all of this holds:

- it comes from a run (its branch starts with `shogun/`);
- the reviewer ended on `REVIEW OK`, so `roles.review` must be on;
- nothing was pushed to it since the review: the merge names the commit the reviewer's checkout was at;
- its checks are green (a pull request with no checks is left to you);
- it merges cleanly;
- it does not carry the label `shogun:hold`. Put that label on a pull request to keep it for yourself;
- it does not change the agents' own setup: `.shogun/`, `shogun.config.json`, `.github/workflows/`, `.claude/`, `.codex/` or `.gitmodules` (the submodules runs check out, and where they push), whatever the reviewer says. An agent could otherwise pass its own reviewer or loosen its own checks; the Merge page names the files, and the reviewer calls them out;
- unless the project lets it: `merge.allowSetup` lists the setup a pull request may change and still merge on its own, as path patterns in the syntax of the serial lanes (`*` within a segment, `**` across), say `[".claude/learnings/**", ".claude/rules/**"]` for a repository whose builders add a learnings note and edit a rule in most pull requests. Empty, the default, keeps every setup change for you. A floor stays held whatever a pattern matches: `shogun.config.json`, `.shogun/`, `.github/workflows/`, `.claude/settings*.json`, `.claude/commands/`, `.claude/agents/`, `.claude/hooks/`, `.codex/*.toml`, `.gitmodules` and any hook script (a `hooks`, `githooks` or `.husky` folder, or a script or config file whose name holds `hook`). It is set in `shogun.config.json` only, which itself is never merged on its own, so an agent cannot widen it;
- it does not move a submodule's gitlink (a path the base branch's `.gitmodules` declares): the submodule's own pull request merges first, and merging the superproject first could point it at a commit that merge drops;
- a change to a `CLAUDE.md` or `AGENTS.md` only describes the code: the reviewer reads those files and adds `SETUP DOCS ONLY` after its verdict when the change keeps a description in step (a layout table, a page's description), or `SETUP CHANGES: <what>` when it changes what agents are told to do (a rule, a step, a permission). Without `SETUP DOCS ONLY` the pull request is left to you, and its card says what changes.

A pull request already handed to you is taken back when all of this holds on its current head: the last review passed it (`REVIEW OK`, and none is being read again), its checks are green, the code host says it merges cleanly, and nothing above keeps it for you. The daemon then merges it on its next look at the pull request (every few minutes) and closes its cards as on any merge; its event says that auto-merge took it back. This is how a pull request comes back to the line after a hold label is lifted, `merge.allowSetup` is widened, auto-merge is turned on, or a ci-fixer's push is read and passed. With auto-merge on, a ci-fixer's push over a passed review is read by the reviewers again, since the review has to cover the head that merges. Three things stay with you until a review passes it: a pull request handed over with changes still asked (the review rounds ran out) or never reviewed (a ci-fixer's push on it is not read; ask for a new review with "read it again" on its card), the base branch's own fix (no reviewer reads it, so merging it is your click), and a revert. To keep one for yourself, put `shogun:hold` on it: that is the pin, and the Merge page says `it carries the hold label`. The Merge page says what is still missing for each one (`auto-merge merges it once its checks pass`, `auto-merge leaves it to you: …`).

The daemon merges, never an agent: the guard keeps refusing `gh pr merge` in every session. It opens no card in your inbox, since nothing is asked of you: the merge goes into the activity feed and onto the Done page, and the issue is updated. When something keeps it from merging (red checks, the hold label), or the merge fails, the pull request is handed to you as usual and its card says why.

Pull requests built in parallel often trip over each other: the first to merge moves the base under the rest. Reviewed pull requests merge one at a time, each waiting in line on its reviewer's run, which keeps its issue's place:

- A branch behind its base is never merged as it is, whether the base branch's protection asks for it or not: the daemon updates the branch through the code host (a merge commit, never a force-push), waits for the checks on the update and merges only when they pass, so what merges was tested against the base as it is now. Red on the update goes to a ci-fixer, then a reviewer, never to the owner. The owner's merge button does the same: the Merge page's line says `updating to main · checks running` until it merges. That still counts as unchanged since the review when no file the pull request changes moved; otherwise a reviewer reads it again, and its configured rounds of changes are still counted.
- When it conflicts, a ci-fixer resolves it at once, in the place its issue holds, ahead of new builds and whatever ran on it today; a reviewer reads what it pushed before it merges. Only a ci-fixer that ends on `BLOCKED` brings it to you, with what it could not resolve.

The Merge page shows the line while it moves: each pull request in it with its place and what it waits for (`next`, `updating its branch`, `waiting for checks`, `merging`), then the ones out of line for now (`conflict: the ci-fixer is at work`, `read again before it merges`), which come back at the end. Home's ready-to-merge stage counts them (`2 in line`), and Activity names each step in plain words.

### Merging from the board

The Merge page lists the pull requests handed to you: each with its issue, the reviewer's verdict, its checks, conflicts, the hold label and what auto-merge does with it. Press merge and the daemon merges it through the code host, with `merge.method`, when its checks are green and it has no conflicts. One whose checks still run, that is behind its base or that conflicts is queued instead: it merges as soon as it's up to date and green. Red checks, or none, and the button says why it cannot.

A pull request waiting for you is kept up to date meanwhile, as one in the merge line is: when its base moves, its branch is updated (a merge, no force-push), and a reviewer reads it again when the update touched its files; when it conflicts, a ci-fixer resolves it at once and a reviewer reads what it pushed. Its card stays, with what is being done (`updating to main`, `conflict: the ci-fixer is at work`). A dry run leaves it alone. Unlike auto-merge, your click also merges a pull request that was not reviewed, changed after the review or carries the hold label. The merge goes into the activity feed and closes the run's cards, as an auto-merge does.

A merge that was wrong has a way back: `revert` on a row of Done, or on the merged run's page, asks once more, then the daemon opens a revert pull request through the code host (GitHub's own revert, titled `Revert #N: …`) and opens the issue again, off both queues, with a comment. The revert lands on Merge marked `revert of #N`; auto-merge never takes it and no ci-fixer pushes to it, so it waits for your click. A revert that conflicts is not forced: the board says so and links the pull request to revert by hand.

## The board

Press `?` on any page (or the `?` at the foot of the projects column) for how it works, the pages, the shortcuts, what each label does, the cards and how to answer them, the outcomes, the roles, what the guard refuses, what only you decide and several repositories. Esc closes it. A page's `how this works` opens it at the matching section, with a link to the README section beside it, so it reads offline and on a private fork too.

The board is five views, each answering one question, with one project filter over all of them: the left column lists the places (Inbox, Backlog, Next, Now, Done, and at its foot Jarvis and Setup; `«` folds it to icons), the second the projects (All projects, then the projects by team, or, while none is in a team, the ones with a question for you, the active ones with agents at work, and the quiet ones). Each column resizes from its right edge. An issue is on one page at a time, left to right: Backlog until you decide, Next while it waits for an agent, Now while an agent has it, Done once merged. Picking a project filters whichever view is open. The header carries the page's title and a search that follows the filter. Hovering any issue reference, in a card or inside a text (`#12`, `PR #34`, `ENG-56`), shows its title, where it stands and the start of its description.

- **Inbox** (what needs me?): the only place you answer anything, and only what you can finish from the card: a list on the left, the open item on the right. Each item says its kind (`ANSWER`, `ALLOW`, `DECIDE`, `MERGE`, …), its title, project and issue; open, it says what the work is for, the one thing asked with its own buttons, and what the agent wrote, in full. An open issue labelled `human task` (in any case) is no agent's: it shows as **Your task**, with its labels, its description and a link to the issue; **Done** (pressed twice) closes it as done in the tracker, and **Not mine** takes the label off, back to the backlog. A task counts in the Inbox but never in Home's sentence, never reaches the phone, and closes itself once the issue is closed or loses the label. An agent paused on you comes first, retries next, your own tasks last. `j` `k` to move, `enter` to open, `a` `b` `c` to answer, `m` to merge (twice, to confirm), `o` for the pull request.
- **Backlog** (what should we do?, `#/plan`): the open issues nobody decided on, and the product manager's page, one thread in two modes. Talk, where it opens: the product manager's briefing, the goal it suggests while there is none, the pipeline in one line, then your conversation with it, newest at the bottom; ask anything, and its open questions come with buttons. Under the briefing, `Sort the backlog (N)` (or `t`) starts a session on the issues nobody queued yet: one at a time, each with the product manager's call lit among write up first (a planner writes the issue up before anyone builds it), build now and not yet, then two that take it off the agents' hands: already done (closed as done in the tracker) and my task (labelled `human task`, so no agent takes it and it shows in your Human Inbox); the product manager can propose either (`PROPOSE done`, `PROPOSE human`). The issue's whole description is at the right, in a pane you can resize. Under the button, under **For agents**, the same issues are listed, each with the move recommended for it; a click on one starts the session there; under **Yours**, the open issues labelled `human task`, which no agent takes. The conversation is a panel at the right of the backlog (under it on a narrow screen), resized from its edge; **Clear** there, pressed twice, forgets the conversation so the next message starts fresh (what was queued or suggested stays). In a session what you type is about the issue in focus, and the answer shows under its card. `End session` (or Esc), or the summary at the end of the backlog, goes back to Talk with the tally. The session is in the address (`&mode=triage`), so a reload keeps it.
- **Next** (what's coming?): what is Queued (waiting for an agent, to build or to be written up, each with what holds it beyond a free place), Up next behind it (the ranked next list the pull takes from), and what is Waiting (parked, or held by a label). Each row's ⋮ moves it: build now, write up first, up next, back to the backlog, park, drop. Issues an agent has in hand are Now's, and the ones nobody decided on are the Backlog page's. A link at the top leads there.
- **Now** (what's going on?, `#/`): a board of the issues an agent has in hand, in four columns: Writing up, Building, Review and To merge. A light runs round a card an agent is working on; a card waiting on you has a magenta edge and says what is asked; parts of a parent issue sit under its title with how many are done. A click opens the issue: its track, the agent or the question, what it waits for, what it is for and its last steps. Nothing is answered there: the Inbox is where you answer.
- **Done** (what happened?): the merged issues by day, today, this week or this month, each with what changed, its deploy and its pull request.

- **Setup**: a new project shows its setup page (the checks, the tracker, the agent, and the issues and the phone, which are optional) until you press Start, which goes live. Setup also holds the rest, reachable by address too: Settings, Team, Machine and adding a repository. The older pages (Home's overview as Status, Timeline, What's next, Planning, Merge, History, Activity) stay reachable by address.

- **Development** and **History**: what is working, what is queued and why, and each issue where it ended up (merged, with you, blocked, failed, stopped, at work), a click away from its runs, searchable by number or title, older pages on request. Open a run to read its screen and its tokens, talk to the agent or stop it. `tmux -L shogun attach -t <session>` gives you the full terminal.
- **Activity**: everything shogun-flow did to the repository, newest first: runs, pull requests and merges, cards and answers, settings and HR, labels, each with who did it, paths relative to the repository; a row with a run opens it. The daemon's events you want (the machine slept, the login service installed or removed, a new version started, the daily sweep) show with the rest; its own housekeeping (serving, spools, cleanup) stays under its `daemon` chip. A line separates the days (today, yesterday, `Mon 12 Oct`). A run's events sit together under its issue's title, the longer ones folded after five rows (`4 more`), and a status change folds into the event that caused it (`READY PR 41 · working → done`); across projects, consecutive events of one project form a block in its hue, headed by its name, its span and how many events. Filter by kind or search; a number (`#125`) finds its issue's and its pull request's events. With several projects, the rail's Activity spans them all.
- **Team**: you on top and the roles below, grouped by where they run, each with when it runs, what is live, its runs, success rate, agent and model, and touches per run; open a role for its setup and prompt. Beside it, what the agents are doing: what each live or recent run said, its tool calls summed up ("edited 4 files, ran the tests"), its questions and its pull requests, newest first, filtered by role. At the right, always open, **HR**: tell it how the team should change ("add a security reviewer after the builder", "run the planner every hour", "use a cheaper model for the ci-fixer"). HR is a session of the project's agent on the repository; it asks in the chat when it needs to, writes role files in `.shogun/roles/` and settings through the same checks as Settings, and leaves the files uncommitted. What only you decide it proposes instead: auto-merge and the merge method, how agents may act, the MCP servers and hosts sessions may reach, the reviewer switch, the hold and skip labels, and any change to a role that builds, reviews or fixes red (at `build`, `after-build` or `red`) become an inbox card with the change, and nothing changes until you apply it. It only reads otherwise, runs no command but its own `shogun-hr`, and sees secrets and the environment file's variables by name only. Every change it makes is an event. Its panel shows how long it has been idle; **end** lets its session go, and it ends on its own after an hour idle. The conversation stays, and your next message starts a new session told what was said.
- **Settings**: the whole setup, one tab per section (a dot marks a tab with unsaved changes), the secrets (write-only), a check of the Linear setup, whether the project's cards reach your phone, and what Shogun Flow needs.
- **Machine** (`#/machine`, from the overview): what every project on the machine shares: the phone (on or off, the topic and the code to scan, the server, a test), the digest (on or off, its times of day), the machine-wide cap, the port and whether the daemon is kept running.

## How it is built

A small core (the run lifecycle, the dispatcher, the inbox, the event log) behind a few interfaces, so each can be replaced: the tracker (GitHub Issues or Linear), the code host (GitHub), the agent (Claude Code or Codex), the workspace (a git worktree) and the notifier (the board, and ntfy for your phone). See [CLAUDE.md](CLAUDE.md) for the plan.

```
pnpm dev          # run from source
pnpm typecheck && pnpm test
pnpm build
```

Part of [onflow.studio](https://onflow.studio): software that works your way, not the other way round. Make it yours.

## How it was checked

**The probe.** Every machine proves its sandbox before any run, and again only when something that decides the result changed (Claude Code's version, Shogun Flow's build, the sandbox settings, a project's `agent.hosts`, a project's local stack turned on or off here) or the last result is a week old, so restarting the daemon does not start Claude Code sessions on its own. At daemon start (and when a project goes live, if it has not run since), a short throwaway Claude Code session runs `bin/shogun-probe.sh` inside a run's sandbox, in a folder of its own in `/tmp`, never the repository, with no role and no file tools. Failing that, the first Claude Code run runs it before the role's work: the guard puts it in front of the session's first command that names neither gh nor git, and its lines come back in that command's own output, which the session's hooks carry out of the sandbox, up to a line with a nonce the guard kept in the run's folder, closed to the session; a file the session writes is never read as the probe's result, and when that command itself fails (a grep with no match), the result is read from the session's transcript instead. It checks gh's login by name, by path and with a config folder of its own, the keychain, git's credential helpers, `~/.ssh`, `~/.netrc`, `~/.git-credentials`, the Vercel CLI's auth file, a `.env` outside the worktree (one it writes in `~/.cache`), Claude Code's `history.jsonl` and the other projects' transcripts in its config folder, a write outside the worktree, a hard link from the home folder into the worktree (`ln ~/.gitconfig`; skipped where the probe's folder is on another filesystem, which no hard link crosses, so a failure there proves nothing) and the daemon's port (skipped while a project's local stack opens this machine's ports on purpose, the probe then running in the opened sandbox; that the port hands out no token is checked either way); and the daemon reads the tools the throwaway session listed, which must be its role's and no MCP tool. The setup page's checks and `shogun-flow doctor` say the last result (`sandbox probe, 2 h ago: gh's login closed, keychain closed, ~/.ssh closed, secret files closed, writes outside the worktree closed, port closed`), its "probe again" runs it now, a session that could not run says why (Claude Code not logged in, no sandbox), and going live while the probe failed asks first. A check that found something open is a warning naming it: on such a machine the guard's refusals are what stand between a session and that login. `true && bash bin/shogun-probe.sh`, run from a session by hand, says the same.

**The keychain.** On macOS, gh keeps its token in the keychain and git's osxkeychain helper the github.com password, and Claude Code's sandbox always lets a command ask the keychain's daemon. So the sandbox closes `~/Library/Keychains`, and the guard refuses `security`'s reads, `git credential` and `secret-tool lookup`. Checked from a run's own session (Claude Code 2.1, macOS): gh by name and by path, gh with a config folder of the session's own, the keychain, git's credential helpers and a push by path all find no login.

**A real run's files.** What the tests say of a session's `launch.sh` and `settings.json` is said of files made from code; `pnpm session:check` (`scripts/session-check.ts`, a job on a pull request that touches `src/`, `bin/` or `roles/`) says it of files a real run writes: one run started on a fixture repository through the run manager as the daemon wires it, with the real agent, worktree, hook and guard commands, run folder and secret, its two files read back and asked the same expectations (`scripts/session-expect.ts`), and then its launch script run headless against no API, where Shogun Flow's hooks must reach the run's spool through the real forwarder and the worktree's own `.claude/settings.json` hooks must not run.

**Signing.** With `commit.gpgsign` on, the key and its agent are closed inside the sandbox, so only `git commit`, which runs outside it, signs. `git merge`, `cherry-pick`, `revert`, `rebase` and `am` would commit inside it, so the guard answers one that would commit with how to commit through `git commit` instead. Runs keep the owner's signing; `shogun-flow doctor` and setup say when it is on.

## License

MIT
