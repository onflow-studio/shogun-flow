# Changelog

## 0.1.0 (unreleased)

The first release: a local control plane for coding agents. Issues marked ready become pull requests, and every question an agent has lands in one inbox.

### Run it

- `npx shogun-flow` inside a git repository checks what it needs (git, gh logged in, tmux, the agent's CLI) and says exactly what to install or run, asks how agents may act, creates the labels, writes `shogun.config.json` and opens the board on the repository's setup page. Nothing starts until you press Start.
- Without npm or pnpm: each release carries the packed package, and `npm install -g <its URL>` installs it in one line.
- One daemon per machine (127.0.0.1 only) serves every repository on your list; `start`, `stop`, `status`, `add`, `remove`, `list` and `doctor` manage it.
- `shogun-flow install` keeps the daemon running with a launchd agent (macOS) or a systemd user unit (Linux).
- The daemon's log, `~/.shogun/daemon.log`, says what each pass decided: what started and why nothing did, each run's start and end, reviews, merges, ci-fixers and hand-overs, every error with its stack, the sweep and the machine sleeping. `shogun-flow status` shows its last lines.
- Agent sessions live in tmux, so stopping or restarting the daemon never stops a run.
- macOS and Linux (WSL on Windows); `doctor` on Windows says it is not supported and to use WSL. The README says how to upgrade and how to remove it, with what stays behind.

### The work

- Dispatch: ready issues start under a cap per machine, shared fairly between repositories; an issue another open one blocks, or one with open sub-issues, waits.
- Each run gets its own git worktree and branch, and ends with a pull request handed to you, or a question.
- Roles: builder, reviewer (one round of changes at most), CI fixer for a red pull request, planner for an issue too large to build at once, and your own in `.shogun/roles/`, each run at a place in the pipeline or on a schedule.
- Working with others: how agents may act and auto-merge are confirmed on each machine, whatever the committed config says, and a daemon refuses to go live on a repository another one works.
- Opt-in auto-merge through a merge line, one pull request at a time; or merge from the Merge page. Only the daemon merges, never an agent. A merged pull request can be reverted from the board.
- Trackers: GitHub Issues, and Linear. Agents: Claude Code and Codex.
- Agents' shell commands run in the agent's own OS sandbox: writes only in the worktree, no reads of credentials or Shogun Flow's home, no network but GitHub, the package registries and the hosts a project adds (`agent.hosts`), never the daemon's port. Claude Code stops at start where its sandbox cannot run. The command guard stays as a second layer, and a session's environment holds no secret.
- A Claude Code session gets exactly its role's tools, as an allowlist: the shell, the reading tools and the questions for a role that reads, the file tools besides for one that builds, so a tool a newer Claude Code adds never appears unannounced. The tools that run commands or act on the machine in Claude Code's own process under another name than Bash, which the sandbox and the guard never see (`Monitor`, `EnterWorktree`, `Workflow`, the artifacts, cron, scheduling, messaging and notification tools), are denied by name too, the guard refuses `Monitor`, and the probe warns when a session lists a tool outside its role's.
- The keychain is closed too: closing gh's config folder was not enough on macOS, where gh keeps its token in the keychain, git's osxkeychain helper the github.com password, and Claude Code's sandbox lets a command ask the keychain's daemon. Tested from a session, `security find-generic-password -s gh:github.com -w` printed gh's token and `/usr/bin/git push --dry-run` authenticated. So the sandbox closes `~/Library/Keychains`, and the guard refuses `security`'s reads, `git credential` and `secret-tool lookup`.
- One trust text everywhere: the terminal's setup question, the setup page, Settings, the help and the README say what you trust in the same words, and the README's "What you trust" reads in two minutes, with how it was checked in an appendix.
- A reviewer can run the test suite in the background: a session has what a background shell needs (`TaskStop` to end one; its output is read with `Read`), the probe says when it lists none of them, and an after-build role whose turn ends without a verdict first waits on what runs behind it, is nudged once to finish, and only then has its pull request handed over as `no verdict from reviewer`, never as reviewed.
- Hard links cannot carry a write outside the worktree: a file tool's write to a hard-linked file is refused (the allowlist sees a plain file in the worktree, but its other name may be `~/.gitconfig`), the guard refuses `ln` without `-s`, `cp -l` and `link` to a file outside the worktree, and the probe checks the sandbox refuses the link.
- The sandbox is proved before any run: at daemon start a short throwaway session runs the probe in a run's sandbox, setup shows the verdict before Start (`sandbox proven 2 min ago`), going live with a failed probe asks first, and a session that could not run says why (not logged in, no sandbox).
- The sandbox is proved on each machine: the first Claude Code run after the daemon starts, or after Claude Code changes version, runs a probe inside its sandbox (gh's login by name and by path, the keychain, `~/.ssh`, a write outside the worktree, the daemon's port). The setup page and `doctor` show the last result, and anything it found open is a warning that names it.
- Other sessions' transcripts are closed: a session could read every project's transcripts in Claude Code's config folder (`projects/`, with whatever your own sessions printed, tokens included), the prompts typed (`history.jsonl`), the todos and the copies of changed files. The sandbox, the `Read` rules and the hook on the tools that read close them, the run's own project folder aside (Claude Code keeps a long tool output there), the shell snapshots to the file tools alone, and the probe checks `history.jsonl` and the other projects' transcripts stay closed.

### The board

- One inbox for what needs you and nothing else, as a list and the open item: each says what is needed (answer, allow, decide, apply, merge, retry, unblock) in one sentence, with its facts and its own actions, blocking first; a pull request can be merged from it. Phone notifications through ntfy for the ones that block a run: the phone is set up once per machine, for every project, and each project turns its own cards on or off.
- Triage reads every card before you do: a `triage` role (`on: card`, Sonnet by default) in a headless read-only session answers what an ordinary engineer would and the board shows a line; what needs you reaches the inbox and the phone as one plain sentence with two or three choices, the agent's own words behind "show the agent's note"; the rest is a note on the board. Reports are rewritten to two plain lines. Idle cards and permissions skip it; a card it cannot answer in a minute goes through as written.
- Home says what needs you and what has stopped and why; the pipeline shows every piece of work by stage.
- Planning, Development, Merge, Done (touches and tokens per merged pull request), Activity (every event), Team (the roles and their numbers, and HR, a chat that changes the team) and Settings, which writes back to `shogun.config.json`.
- The menu on the left resizes from its edge (by dragging or the arrow keys), folds to its icons when dragged narrow, and keeps its width in the browser; a double click sets it back. With several repositories, the menu shows what spans them (Overview, Inbox, Activity), a project selector and one set of pages for the project picked: switching keeps the page, `[` and `]` step through the projects and `g j` opens the selector to type a name. In its list the repositories move by drag and drop or Alt+arrows; the daemon keeps the order, and each repository keeps its colour.
- Secrets live in the environment or `~/.shogun/secrets.json` (mode 600) and never leave it through the API.
