# Shogun Flow

A local control plane for coding agents: issues marked ready become pull requests, and every question an agent has lands in one inbox. Repo `shogun-flow`, app name "Shogun Flow". Its look comes from email-flow's DESIGN.md; read this project's DESIGN.md before any UI work.

Status: phase 1 is built (one repository, GitHub Issues, Claude Code, worktrees, the inbox), and from phase 3 the reviewer, the CI fixer and opt-in auto-merge. Not on npm yet.

## Shape

One npm package, run as `npx shogun-flow` inside a git repository. One daemon per machine (Hono + SQLite) serves every repository on the user's list, the board and its API on 127.0.0.1. Agent sessions live in tmux, so restarting the daemon never kills a run. The daemon's state lives in `~/.shogun/` (or `$SHOGUN_HOME`): `daemon.json` (port, pid, token; mode 600), `port.json` (the port alone, for the hook forwarder), `token`, `shogun.db`, and `config.json` (the list of projects, the machine's `maxAgents`, the port). A repository's own state (worktrees, run directories, roles) lives in its `.shogun/`; its `.gitignore` keeps everything in it local except `roles/`.

The core owns what is the same for everyone: the run lifecycle, the dispatcher, the inbox, the event log and the roles. Everything else sits behind these interfaces:

| Interface | What it answers | First | Later |
| --- | --- | --- | --- |
| Tracker | where work comes from, where status goes | GitHub Issues through the `gh` CLI; Linear through its GraphQL API (`LINEAR_API_KEY`) | Jira |
| CodeHost | where pull requests live: find, read, merge | GitHub through the `gh` CLI | others |
| Agent | who does the work, how it reports | Claude Code and Codex, through their hooks | others |
| Workspace | where a run happens | one git worktree per issue | container, remote machine |
| Notifier | how the owner is reached | the board's inbox, ntfy on the phone | Telegram, Slack |

The core never names a tracker, a code host, an agent or a vendor. Issues are named by a string id (GitHub's number as text, Linear's `ENG-123`), shown with `issueRef` (`#42`, `ENG-123`). Every run, card and event carries its project (the repository's slug), and every read of the database by a project's `RunManager` is scoped to it. Per project: tracker, code host, workspace, roles, run manager, dispatch mode (setting `<project>:mode`). Shared: the database, the tmux socket, the machine guard and the machine's cap (`shareCap`: the project holding the fewest places starts first).

## Layout

| Path | What |
| --- | --- |
| `src/core/types.ts` | The interfaces (Tracker, CodeHost, Agent, Workspace, Notifier), plus Sessions, and the Run / Card / signal types |
| `src/core/runs.ts` | `RunManager`: start, what the agent reports (`onSignal`), cards, answers, the monitor, the review (one round of changes at most), the hand-over, the opt-in merge (`keptForOwner`) through the merge line (`land`: one at a time per project, the deciding reviewer run kept live in `checking`; a base that moved is updated with `CodeHost.updateBranch` and read again when it touched the diff, a conflict goes to a ci-fixer at once and back to a reviewer; `mergeLineView`: each one's place and state in plain words, for the Merge page and Home), the owner's merge from the Merge page (`mergeQueue`, `mergeByOwner`, `mergeRefused`: green and no conflicts), the owner's revert of a merged pull request (`revert`: `CodeHost.revert`, `Tracker.reopen`, a run of the `revert` role that only the owner's click merges), the ci-fixer for a handed-over pull request that turns red (one run a day at most, and only when there is a free place; a reviewed one waiting to auto-merge is the merge line's), the planner and its build-it card, the daily sweep (`sweep`: run folders older than `dispatch.keepRunsDays`, events older than 180 days but merges, reverts and settings; rows stay), the roles on a trigger (`before-build` before the builder, every `after-build` role next to the reviewer with the pull request waiting for all of them, `after-merge` and schedules from the monitor, through `mayStart`) |
| `src/core/dispatcher.ts` | `planDispatch` (pure): which ready issues, and issues to plan, take the free places under the cap, holding an issue an open one blocks or one with open sub-issues (`waitsFor`); `shareCap` (pure): the machine's cap shared fairly between the projects' plans |
| `src/core/outcome.ts` | The final message (`READY PR n`, `BLOCKED: …`, `REVIEW OK`, `REVIEW CHANGES: …`, `PLAN READY`, `PLAN BLOCKED: …`), the choices on a screen, branch names, how issue ids are shown and ordered |
| `src/core/clock.ts` | Spans in words (`span`) and the machine's sleeps: `SleepWatch` on the monitor loop (fired more than twice its interval late: the machine slept), then `RunManager.woke` writes one `machine.slept` event, reads pull requests again at once and holds every quiet card for `WAKE_GRACE_MS` (3 min); the status line says `slept 6 h · looking now` meanwhile |
| `src/core/roles.ts`, `roles/*.md` | Roles (`builder`, `reviewer`, `ci-fixer`, `planner`, and any in `.shogun/roles/`): frontmatter and prompt; the content hash is the version. `on:` says when a role runs: a place (`plan`, `before-build`, `build`, `after-build`, `red`, `after-merge`) or a schedule (`every 30m`); one it does not know is refused (`Role.error`). `PLACEHOLDERS`: the prompt's `{{…}}`, what each holds and at which triggers it is filled, the one list the run manager fills, README's table matches and Team's role page warns from (`placeholderWarnings`). The run manager finds a role by its place, never by its name; roles at a place other than `build` and `red` read only |
| `src/core/db.ts` | SQLite (`node:sqlite`): runs, events, cards, settings, the touch counts, the tokens per run (`run_usage`, one row per transcript), the one-time import of a repository's own database |
| `src/adapters/` | `github.ts` (the GitHub tracker and code host, through `gh`), `linear.ts` (the Linear tracker), `trackers.ts` (picks them from the config), `claude.ts` and `codex.ts` (launch script, hooks to signals, tokens from the transcript; `agents.ts` names them for the config and the roles' `agent:`), `worktree.ts`, `tmux.ts`, `ntfy.ts` (phone notifications for cards that block a run) |
| `src/server/daemon.ts` | Wiring: the projects on the list, the dispatch and monitor loops, reloading the list |
| `src/server/api.ts` | The API and its guard, scoped by project (`/api/projects`, `/api/p/:project/...`, `/api/inbox`, `/api/overview`), adding a repository (`/api/github/...`, `/api/projects/add`), the Merge page (`GET /api/p/:project/merge`, `POST /api/p/:project/merge/:pr`), the Done page (`GET /api/p/:project/done`: merged counts, touches and tokens per merged pull request, `Db.mergedPrs`), the built board |
| `src/setup.ts` | `setupView` (pure): the setup page a project shows until it is started (checks, tracker, agent, issues, phone; the blockers; what starting would do), from the checks, the config, the plan, the live runs and the secrets; `isStarted`: the setting `<project>:started`, or, without it, having gone live before. `/api/p/:project/setup` gathers the inputs, `setup/start` goes live, `setup/again` goes back to setup |
| `src/pipeline.ts` | `pipelineView` (pure): which stage each piece of a project's work is in (waiting, planning, building, reviewing, ready to merge, merged), from the dispatch plan, the live runs, the open cards and the handed-over and merged pull requests; each stage with a count, one line and a state (empty, moving, held). `GET /api/p/:project/pipeline` |
| `src/attention.ts` | `attentionView` (pure): Home's headline, what needs the owner (open cards, handed-over pull requests) and what has stopped and why (a ready issue that cannot start, a stuck one waiting for an issue nobody queued, with `queue` and `plan` for it in place, a place idle for 30 minutes while issues wait, a pull request red for an hour, a quiet run without an outcome), from the pipeline view, the cards, the live runs and when each handed-over pull request turned red (its `pr.red` / `pr.green` events); and recent (the last five pull requests merged or handed over) and next (what the next pass would start, or why nothing would). `GET /api/p/:project/home` answers it with the stages; `combinePipelines` adds every project's up for the overview, recent across projects (`GET /api/overview`'s `pipeline`, and each row's own) |
| `src/activity.ts` | The Activity page's kinds (runs, pull requests and merges, cards and answers, settings and HR, labels, `daemon`: the daemon's events, of which "everything" leaves out the plumbing (`PLUMBING`) and keeps `DAEMON_SHOWN`: the machine slept, the service, a new version (`noteStart` in `daemon.ts`), a sweep; and `merges` alone, where Home's merged tile goes) by event type, `who` did it (an agent by its run's role), and `summaryOf` (paths relative to the repository, a status change named by its role). `Db.activity` reads a project's events, or every served project's, newest first with each run's issue, by kind, search (a number, `#125`, matches its issue and pull request whole) and `before`; `dayLabel` names the line between days: `GET /api/p/:project/activity`, `GET /api/activity`. Tracker writes (labels, states) are events (`tracker`) too |
| `src/team.ts` | `teamView` (pure): the Team page's org chart, the owner and the roles grouped by where they run, each with its numbers from `Db.roleStats` (live, runs, success, touches per run, agent and model); `whenText`: when a role runs in plain words; `feedView`: each live or recent run's lines as a person reads them (`Db.runFeed`, the event types in `FEED_TYPES`; `feedItems` sums consecutive tool calls up and leaves out the plumbing). `GET /api/p/:project/team` |
| `src/core/hr.ts`, `prompts/hr.md`, `bin/shogun-hr.mjs` | HR, the chat on the Team page (`HrChat`): a session of the project's agent on the repository, started by the owner's first message, with the `hr` prompt (not a role). It reads only (no file tools that write; the guard, with `SHOGUN_HR=1`, lets it run `shogun-hr` and nothing else) and changes the team through `shogun-hr`, which asks the daemon (`/api/hr/:id/...`): role files checked by `checkRole` and written to `.shogun/roles/`, settings through the config endpoint's own checks (`applyConfig`). What only the owner decides (`OWNERS_SETTINGS`, and a role at `OWNERS_PLACES`: `build`, `after-build`, `red`) HR only proposes: a `proposal` card in the inbox with the diff, the change kept in the setting `<project>:hr.proposal:<card>`, applied by the owner's click (`hr.proposal.applied`). Secrets and the environment file by name only. Its questions and answers stay in the chat (`hr_messages`), each change is an event and a chat line. A session that waits on the owner for an hour is let go (`endIfIdle`, from the monitor loop; an `hr.idle-end` event); the chat stays. `GET/POST /api/p/:project/hr`, `hr/answer`, `hr/end` |
| `src/audit.ts` | `auditIssues` (pure): the issues audit, every open issue's state for shogun-flow, what it waits for, its flags (no "done when", large, parent) and the findings (nothing queued, labels that look like a hold, vague or large issues). `GET /api/p/:project/issues/audit` reads `Tracker.open()` (kept 30 s), `POST /api/p/:project/issues/mark` queues issues to build or to plan, or takes them off both queues, through `Tracker.mark()` (an event each: `issues.mark`, `issues.unmark`) |
| `src/uncommitted.ts` | What is not committed: the settings in `shogun.config.json` that differ from `HEAD`'s (`configDrift`, pure) and the role files in `.shogun/roles/` git does not have, for the line on Settings (`GET /api/p/:project/uncommitted`); `branchExists`, the check a new `workspace.baseBranch` passes |
| `src/windows.ts` | Windows of time kept honest (pure): a window longer than the project's life (`Db.since`, its first event or run) says `since the project started, 3 days`, and the longer ones are left out; Done's tiles and the merged stage |
| `src/service.ts` | Keeping the daemon running (`shogun-flow install`, `uninstall`): a launchd agent or a systemd user unit that runs `start --no-open` at login and after a crash (a clean exit stays stopped), logging to `~/.shogun/daemon.log`; `serviceLine`, the line `status` and Settings (`GET /api/service`) say |
| `src/home.ts` | `~/.shogun/`: the list of projects and the machine's settings |
| `src/repos.ts` | Adding a repository from the board: the search across every owner gh can see (`searchRepos`, a page at a time; a pasted URL or a full `owner/name` picks one), the clones on this machine (found by reading `.git/config` under the usual folders, no shell), where one may be added from (inside the home directory) |
| `src/secrets.ts` | The known secrets and their store, `~/.shogun/secrets.json` (mode 600, refused otherwise); the environment wins |
| `src/envfile.ts` | A project's environment file (`agent.envFile`): its path, the checks (outside the repository, mode 600, parses), the view the board gets (names, never values), and the board's edits by key (`POST /api/p/:project/env`: values go in, never out; lines kept in place; made at `~/.shogun/env/` when there is none) |
| `src/main.ts`, `src/checks.ts`, `src/config.ts` | The commands (`stop` signals the daemon named in `daemon.json`; `status` reads it; `install` hands a terminal's daemon over to the service), the prerequisite checks, `shogun.config.json` |
| `bin/shogun-hook.mjs`, `bin/shogun-guard.mjs`, `bin/shogun-secret.mjs`, `bin/shogun-env.mjs` | Plain scripts a session runs: the hook forwarder (what the daemon did not take waits in the run's `spool.jsonl`), the command guard, the reader a Codex launch script gets `OPENAI_API_KEY` from, and the reader every launch script gets the project's environment file from |
| `scripts/pack-check.mjs`, `scripts/clean-install.sh` | Ready to publish (CI, never publishing): the files `npm pack` would ship and nothing else (`pnpm pack:check`), and the packed tarball installed with README's line (`npm install -g <tarball>`) in a fresh repository with gh logged out: `--version`, `doctor`, the board on its port, `stop`. `.github/workflows/release.yml`: a version tag the owner pushes attaches the tarball to a GitHub release (`releases/latest/download/shogun-flow.tgz`); `workflow_dispatch` is a dry run. `CHANGELOG.md` has the release notes; README's Start section keeps the `npx shogun-flow` version in a comment until it is published |
| `src/web/` | The board (React, Tailwind v4; tokens in `index.css` from DESIGN.md). Every poller goes through `poll.ts` (one read at a time, a failed or changed-shape answer backs off 2 s to 30 s), and every read gives up after 15 s (`get`). A time on screen ticks in its own span (`Ago`, `Elapsed` in `ui.tsx`, on `useNow`'s one shared timer per pace), never a page's; development builds log every main-thread block over 100 ms (`longtasks.ts`). The rail's width (`rail.ts`; dragged from its edge, `RailEdge` in `App.tsx`) is `--rail-w` on the root, with `data-rail-icons` when folded, which the `folded:` variant answers to as it does a narrow screen. Planning (`Planning.tsx`, its rows from `planningView` in `queue.ts`): what waits, what is being planned, and the issues not queued yet with the audit. With more than one project: the overview, the rail's project groups (`rail.ts`), the switcher, every project's inbox, a project's pages under `#/p/<owner>/<name>/...` |

After a change: `pnpm typecheck && pnpm test`, and `pnpm build` before running `dist/cli.js`. The dispatch mode (dry run or live) is local state in the database, never in the committed config, so cloning a repository never starts agents.

## Onboarding

The first run must work with no file written by hand:

1. Check what is needed (`git`, `gh` logged in, `tmux`, the agent's CLI) and say exactly what to install or run when something is missing.
2. Set the repository up: create the labels, write `shogun.config.json`, make `.shogun/`.
3. Ask how agents may act (see Permissions). There is no default.
4. Open the board on the project's setup page (checks, tracker, agent, phone), a dry run that starts nothing: Start goes live once nothing blocks it, and going live any other way is refused until then. Settings can send the project back to setup.

The board can add another repository the same way (`POST /api/projects/add`): the owner finds the repository by typing its name or `owner/name` (any owner gh can see) or pastes its URL, a clone on this machine is found by its origin or `gh` clones it into a folder inside the home directory, and it is set up as above without the question, so its setup page asks how agents may act.

`shogun-flow doctor` runs the checks again at any time.

## Configuration

Three layers, each optional:

1. Defaults that work with no file.
2. `shogun.config.json` in the repository, committed, so a team shares one setup: the tracker (`github` or `linear` with its team and states), the trigger label, the labels that keep an issue from starting (`tracker.skipLabels`), how many agents at once, which roles run, the agent (`claude` or `codex`; a role may name its own) and its model, the permission mode, the environment file sessions start with (`agent.envFile`, mode 600, outside the repository), the roles turned off (`roles.off`), phone notifications (`notify.ntfy`; the topic comes from `SHOGUN_NTFY_TOPIC`).
3. `.shogun/roles/*.md` to override or add roles. The built-in ones ship in the package.

Secrets (`LINEAR_API_KEY`, `SHOGUN_NTFY_TOPIC`, `OPENAI_API_KEY`) come from the environment or the store the board writes, `~/.shogun/secrets.json`, never from the config file; what uses one reads it at each use, so a change applies without a restart. The API never returns a value, and no event, error, log line or card holds one. A setting changed on the board is written back to the config file, so the two never disagree.

## Permissions

Setup asks which mode agents run in and explains the trade, on every machine: the committed config's answer is only a suggestion until it is chosen there (`<project>:permissions`, local state like the mode; `permissionsHere` in `src/setup.ts`). Auto-merge likewise acts only once turned on or confirmed on the machine (`<project>:merge.auto`, `autoMergeHere`). A project that went live before this was asked per machine keeps what its config says. Going live is refused while an open issue carries the working label that no run of this machine took (`otherDaemon`, `Tracker.working`).

- Prompts off: agents act on their own inside their worktree, behind a guard that refuses dangerous commands. This is the mode the product is built for.
- Prompts on: every permission request becomes an inbox card.

## Rules

- Bind to 127.0.0.1 only, keep the guard on the API (the daemon's token on every request: the board's page carries it, the CLI reads it from `daemon.json`, a session gets only its run's secret, good on its own `/api/hooks/<run>/*` and HR's `/api/hr/<id>/*`; `src/token.ts`), same-origin and JSON-only, and never add an endpoint that runs arbitrary commands.
- Everything that changes the world writes an event, so the activity feed is complete.
- Prefer hook payloads and worktree state to reading the screen.
- The inbox is the only place the owner answers anything, but for HR's questions: they belong to the chat on the Team page.
- Only the daemon merges: on its own when the owner turned `merge.auto` on (a run's pull request the reviewer passed, unchanged since the review, green, without conflicts, without the hold label, not changing the agents' own setup: `agentSetupFiles`), or when the owner clicks merge on the Merge page (green, without conflicts). Agents never merge.
- No personal info in code, docs, commits or images: no real names other than the LICENSE copyright, no real email addresses, company names or production URLs. Screenshots and tests use fictional sample data (example.com, `acme/widgets`).
- Sentence case, no hype. Add files to git by path, never `git add .`.

## Phases

1. One repository: dispatch, watch, inbox, a green PR handed to the owner. No auto-merge.
2. Trust: the cap and a resource guard, crash resume, red CI sent back to the builder, touches per merged PR on the home view.
3. Roles and the pipeline: reviewer and CI fixer, opt-in auto-merge, phone notifications for urgent cards.
4. Beyond one repository: several projects, planning, more trackers (Linear) and agents, optional spend and vendor plugins.
