# Shogun Flow

A local control plane for coding agents: issues marked ready become pull requests, and every question an agent has lands in one inbox. Repo `shogun-flow`, app name "Shogun Flow". Its look comes from email-flow's DESIGN.md; read this project's DESIGN.md before any UI work.

Status: phase 1 is built (one repository, GitHub Issues, Claude Code, worktrees, the inbox), and from phase 3 the reviewer, the CI fixer and opt-in auto-merge. From phase 4: several repositories, Linear, Codex, planning, triage, the verifier, and, off by default, the CTO and the merge train. On npm since 0.1.0 (2026-12-01).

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

This table is a map: one line per row, never more. How each file works (its functions, settings, events and edge cases) is in `docs/internals/<area>.md`, under a heading with the same paths. Read the area's file before changing its code, and when a change adds or alters behaviour, write the detail there, not here; add a row here only for a new file.

| Path | What |
| --- | --- |
| `src/core/types.ts` | The interfaces (Tracker, CodeHost, Agent, Workspace, Notifier, Sessions) and the Run / Card / signal types. → `docs/internals/runs.md` |
| `src/core/hosts.ts` | Refused network hosts and the allow choices (pure); `RunManager.noteRefused`, `allowHost`. → `docs/internals/cards.md` |
| `src/core/grants.ts`, `src/grants.ts`, `bin/shogun-grant.mjs` | A secret granted to one blocked run or to the project: `NEEDS SECRET`, do it for me / I'll do it, the scrub. → `docs/internals/cards.md` |
| `src/core/runs.ts` | `RunManager`: the run lifecycle, cards and answers, the review, the hand-over, the merge line, the owner's merges, the monitor, the sweep. → `docs/internals/runs.md` |
| `src/core/dispatcher.ts` | `planDispatch` (pure): which issues take the free places and why each other one waits (`Wait`, `waitWords`); `stuckOn`, `partsOn`, `shareCap`. → `docs/internals/dispatch.md` |
| `src/core/pull.ts` | The backlog pull (pure): keeps the queue topped up from the next list. → `docs/internals/dispatch.md` |
| `src/core/lanes.ts` | Serial lanes (pure): `dispatch.lanes`, one pull request at a time per lane. → `docs/internals/dispatch.md` |
| `src/core/areas.ts`, `src/apart.ts`, `src/adapters/touched.ts` | Builders kept apart by area (`dispatch.apart`). → `docs/internals/dispatch.md` |
| `src/core/tiers.ts` | An issue's tier (pure): picks a run's model and effort. → `docs/internals/dispatch.md` |
| `src/core/auto.ts` | `agent: auto`: a run may take an account of any agent's kind; `Agent.ready`. → `docs/internals/accounts.md` |
| `src/core/park.ts` | A parked issue (pure): `parseWait`, the probes, a builder's watch on other work. → `docs/internals/dispatch.md` |
| `src/core/proposals.ts`, `roles/product-manager.md` | The product manager's `PROPOSE` lines, suggestion cards, accept / reject / auto-accept, the goal. → `docs/internals/roles.md` |
| `src/core/outcome.ts` | The final message (`READY PR n`, `BLOCKED:`, `DONE:`, `REVIEW …`, `PLAN …`), the choices on a screen, transient API errors. → `docs/internals/runs.md` |
| `src/core/plan-words.ts` | How a planner reads and writes its issue in its tracker's words (`{{reading}}`, `{{writing}}`, `{{splitting}}`). → `docs/internals/runs.md` |
| `src/core/deploys.ts` | The deploys (pure): where each merge stands, the failed-deploy card, the hold on auto-merge. → `docs/internals/merging.md` |
| `src/core/base.ts` | The red base branch (pure): `failsOnBase`, the base fixer, the project's one base card. → `docs/internals/merging.md` |
| `src/core/train.ts`, `src/core/trains.ts`, `src/adapters/train-yard.ts` | The merge train, off by default (`merge.train`). → `docs/internals/merging.md` |
| `src/core/stack.ts` | What a run is told about the project's app (`{{stack}}`), and `FOLLOW-UP:` lines. → `docs/internals/sandbox.md` |
| `src/core/ports.ts` | A run's port range under the local stack. → `docs/internals/sandbox.md` |
| `src/adapters/machine.ts`, `src/core/workers.ts` | The machine guard's readings (CPU, memory) and each session's share of the cores. → `docs/internals/dispatch.md` |
| `src/core/clock.ts` | Spans in words and the machine's sleeps (`SleepWatch`, `RunManager.woke`). → `docs/internals/runs.md` |
| `src/core/limit.ts` | A session stopped on its agent's usage limit; the pool of accounts, the pace-aware pick, re-homing, the Machine page's accounts. → `docs/internals/accounts.md` |
| `src/core/roles.ts`, `roles/*.md`, `src/examples.ts`, `examples/roles/*.md` | Roles: frontmatter and prompt, `on:` (places, card, escalation, follow-up, clocks, events), `paths:`, `PLACEHOLDERS`, the examples. → `docs/internals/roles.md` |
| `src/core/role-models.ts` | A role's model set from config without copying its file (`modelOf`). → `docs/internals/roles.md` |
| `src/core/tasks.ts` | The owner's own tasks: `human task` issues as `task` cards. → `docs/internals/cards.md` |
| `src/core/triage.ts`, `roles/triage.md` | Triage: the role on cards reads each card before the owner (`handled`, `question`, `note`, `waits`). → `docs/internals/cards.md` |
| `src/core/rules.ts`, `src/core/learn.ts` | Triage learns: rules proposed after three precedents, overrides, the recommended choice taken after an hour. → `docs/internals/cards.md` |
| `src/core/cto.ts`, `roles/cto.md`, `src/web/Decided.tsx` | The CTO, a second stage above triage, off by default; "Decided for you"; the reading checkouts. → `docs/internals/cards.md` |
| `src/core/verifier.ts`, `src/core/verifying.ts`, `roles/verifier.md` | The verifier: runs the checks a merge leaves for the owner. → `docs/internals/cards.md` |
| `src/core/db.ts` | SQLite (`node:sqlite`): runs, events, cards, settings, usage, metrics, the indexes. → `docs/internals/runs.md` |
| `src/adapters/` | `github.ts` (with `gh-backoff.ts`), `linear.ts`, `trackers.ts`, `claude.ts`, `codex.ts`, `worktree.ts` (submodules, lent deps), `tmux.ts`, `ntfy.ts`. → `docs/internals/adapters.md` |
| `src/server/daemon.ts` | Wiring: the projects, the dispatch and monitor loops and their watchdog (`LoopHealth`, `Pass`), samples, the digest. → `docs/internals/runs.md` |
| `src/core/orphans.ts`, `src/adapters/processes.ts` | What runs leave behind: orphaned processes and worktrees (`housekeep`). → `docs/internals/runs.md` |
| `src/core/scorecard.ts`, `src/scorecard.ts`, `src/web/Scorecard.tsx` | The scorecard: the last days' cards, waits, pull request lives, places. → `docs/internals/views.md` |
| `src/digest.ts` | The digest (pure): at most a few lines, at the machine's times. → `docs/internals/server.md` |
| `src/server/api.ts` | The API and its guard, scoped by project; a run's `shogun-issue` endpoints; What's next. → `docs/internals/server.md` |
| `src/setup.ts` | `setupView` (pure): the setup page a project shows until it is started. → `docs/internals/server.md` |
| `src/pipeline.ts` | `pipelineView` (pure): which stage each piece of work is in. → `docs/internals/views.md` |
| `src/timeline.ts` | `timelineView` (pure): a project's first page, one line per issue in motion. → `docs/internals/views.md` |
| `src/attention.ts` | Home's sentence, each project's pulse, and `attentionView`: what needs the owner, what stopped and why. → `docs/internals/views.md` |
| `src/inbox.ts` | `inboxView` (pure): the inbox's items, verbs and groups; held, queued and snoozed cards. → `docs/internals/cards.md` |
| `src/activity.ts` | The Activity page's kinds, `who` and `summaryOf`. → `docs/internals/views.md` |
| `src/team.ts` | `teamView` (pure): the Team page's org chart and feed. → `docs/internals/roles.md` |
| `src/core/hr.ts`, `prompts/hr.md`, `prompts/pm.md`, `bin/shogun-hr.mjs` | The chats with an agent (`Chat`): HR on Team, the product manager on Plan; `shogun-hr`. → `docs/internals/roles.md` |
| `src/jarvis.ts`, `src/web/Jarvis.tsx` | Jarvis, an experiment, off by default: a voice above Home (ElevenLabs agent, brief, alerts, catch-up, memory, the orb). → `docs/internals/jarvis.md` |
| `src/jarvis-tools/` | Jarvis's tools, one file per power; an acting tool runs only after the owner's spoken yes. → `docs/internals/jarvis.md` |
| `src/audit.ts` | `auditIssues` (pure): every open issue's state, flags and findings; `issues/mark`, `issues/new`. → `docs/internals/views.md` |
| `src/trust.ts` | What the owner trusts, said once; `test/trust.test.ts` keeps docs/security.md equal. → `docs/internals/sandbox.md` |
| `src/uncommitted.ts` | Settings and role files that differ from `HEAD`; `branchExists`. → `docs/internals/server.md` |
| `src/windows.ts` | Windows of time kept honest (`since the project started`). → `docs/internals/views.md` |
| `src/log.ts` | The daemon's log, `~/.shogun/daemon.log`, and its rotation (`src/log-rotate.ts`). → `docs/internals/server.md` |
| `src/remote.ts` | Remote access over a private network (pure): `remoteAllowed`; the daemon still binds 127.0.0.1 only. → `docs/internals/server.md` |
| `src/service.ts` | `shogun-flow install` / `uninstall`: a launchd agent or systemd user unit. → `docs/internals/server.md` |
| `src/home.ts`, `src/hues.ts` | `~/.shogun/config.json`: the projects in order, hues, teams, accounts, the machine's settings. → `docs/internals/server.md` |
| `src/repos.ts` | Adding a repository from the board: search through gh, clones on this machine. → `docs/internals/server.md` |
| `src/secretfiles.ts` | Files named like secrets (`SECRET_NAMES`), closed to sessions. → `docs/internals/sandbox.md` |
| `src/secrets.ts` | The known secrets and their store, `~/.shogun/secrets.json` (mode 600); the environment wins. → `docs/internals/sandbox.md` |
| `src/envfile.ts` | A project's environment file (`agent.envFile`): checks, names only, the board's edits. → `docs/internals/sandbox.md` |
| `src/main.ts`, `src/checks.ts`, `src/config.ts` | The commands, the prerequisite checks, `shogun.config.json`. → `docs/internals/server.md` |
| `bin/shogun-hook.mjs`, `bin/shogun-guard.mjs`, `bin/shogun-secret.mjs`, `bin/shogun-env.mjs`, `bin/shogun-issue.mjs` | Plain scripts a session runs: the hook forwarder, the command guard, `shogun-issue`, the secret and env readers. → `docs/internals/sandbox.md` |
| `bin/shogun-probe.sh`, `src/probe.ts` | The sandbox probe: whether a session's sandbox keeps logins, other sessions and the daemon's port closed. → `docs/internals/sandbox.md` |
| `scripts/pack-check.mjs`, `scripts/clean-install.sh` | Ready to publish: `pnpm pack:check`, the clean install, `release.yml`. → `docs/internals/scripts.md` |
| `scripts/session-check.ts`, `scripts/session-expect.ts` | `pnpm session:check`: a real run's launch files checked. → `docs/internals/scripts.md` |
| `scripts/cycle-board.ts`, `scripts/board-fixture.ts` | `pnpm cycle`: the built board cycled in headless Chromium over fixture data. → `docs/internals/scripts.md` |
| `src/web/orb.ts`, `src/web/Orb.tsx` | The orb (pure canvas): `drawOrb`, its states, one shared clock. → `docs/internals/board.md` |
| `src/web/Shell.tsx`, `NowView.tsx`, `NextView.tsx`, `InboxView.tsx`, `DoneView.tsx`, `IssuePanel.tsx`, `IssueHover.tsx`, `cards.tsx` | The redesigned board: Inbox, Backlog, Next, Now, Done; `answering.ts`; issue cards, panel and hover. → `docs/internals/board.md` |
| `src/web/` | The board (React, Tailwind v4): Home, Status, the timeline, the rail, `poll.ts`, `reads.ts`, `CHIPS`, panel widths. → `docs/internals/board.md` |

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
2. `shogun.config.json` in the repository, committed, so a team shares one setup: the tracker (`github` or `linear` with its team and states), the trigger label, the labels that keep an issue from starting (`tracker.skipLabels`), the label or Linear state a parked issue carries (`tracker.waitingLabel`, `waitingState`), the "next" list's label or Linear state (`tracker.nextLabel`, `nextState`) and how far ahead the pull keeps the queue (`dispatch.pull`), how many agents at once, when the machine is too busy to start more (`dispatch.maxCpuBusy`, the CPU's busy share over the last minute, and `dispatch.minFreeMemory`; `dispatch.maxLoadPerCore` only where the CPU's times cannot be read), the serial lanes (`dispatch.lanes`: pull requests touching a lane's paths one at a time), builders kept apart by area (`dispatch.apart`, on by default), the merge train (`merge.train`, off by default: reviewed pull requests merged together and checked once), which roles run, the agent (`claude` or `codex`; a role may name its own) and its model, the permission mode, the environment file sessions start with (`agent.envFile`, mode 600, outside the repository), the hosts a session's shell may reach beyond GitHub and the registries (`agent.hosts`), whether runs may start the app on ports of their own (`agent.localStack`, acting only once turned on on the machine), the MCP servers a session may use (`agent.mcpServers`, none by default: every launch passes `--strict-mcp-config`, or, on Codex, which merges a `-c mcp_servers` into its lower layers, every server its layers name turned off by the launch script (`bin/shogun-codex-mcp.mjs`, `MCP_BIN`: `mcpValue` over `codex mcp list --json`), with `--disable plugins`, so the owner's never load; their tools run outside the sandbox and the guard, which Settings → agent warns of), the roles turned off (`roles.off`), a role's model without copying its file (`roles.overrides.<name>.model`; `roles.<name>.model` in `~/.shogun/config.json` for every project on the machine), whether the project's cards reach the phone (`notify.ntfy.enabled`). The agents' accounts are the machine's too: `accounts` in `~/.shogun/config.json` (name, agent, the folder its login lives in), managed on the Machine page; none configured, each agent runs on the owner's own login. The CTO's switch is the machine's as well (`cto.on` and `cto.digest` in `~/.shogun/config.json`, off by default, on the Machine page; a project opts out with the `cto` role in `roles.off`). The phone itself is the machine's, one for every project: `phone` (`on`, `server`) in `~/.shogun/config.json` and the topic `SHOGUN_NTFY_TOPIC`, set up on the board's Machine page (`#/machine`, `src/web/Machine.tsx`; `GET/POST /api/machine`, `POST /api/machine/phone/test`); a project's setup asks for it only while the machine has none (`SetupView.phone`).
3. `.shogun/roles/*.md` to override or add roles. The built-in ones ship in the package.

Secrets (`LINEAR_API_KEY`, `SHOGUN_NTFY_TOPIC`, `OPENAI_API_KEY`) come from the environment or the store the board writes, `~/.shogun/secrets.json`, never from the config file; what uses one reads it at each use, so a change applies without a restart. The API never returns a value, and no event, error, log line or card holds one. A setting changed on the board is written back to the config file, so the two never disagree.

## Permissions

Setup asks which mode agents run in and explains the trade, on every machine: the committed config's answer is only a suggestion until it is chosen there (`<project>:permissions`, local state like the mode; `permissionsHere` in `src/setup.ts`). Auto-merge likewise acts only once turned on or confirmed on the machine (`<project>:merge.auto`, `autoMergeHere`); with no branch protection on the base (the check warns, `unprotected`), turning it on asks once more, on the setup page and in Settings, and the yes is kept per machine too (`<project>:merge.unprotected`, `unprotectedAcknowledged`). A project that went live before this was asked per machine keeps what its config says. The local stack (`agent.localStack`) acts only once turned on on the machine too (`<project>:localStack`, `localStackHere`, set from Settings → Agent or `setup/local-stack`, a `settings` event `on this machine: local stack on`), and nothing is grandfathered: cloning a repository never loosens a sandbox. Going live is refused while an open issue carries the working label that no run of this machine took (`otherDaemon`, `Tracker.working`).

- Prompts off: agents act on their own inside their worktree, behind a guard that refuses dangerous commands. This is the mode the product is built for.
- Prompts on: every permission request becomes an inbox card.
- Either way, a session's shell commands run in the agent's own OS sandbox, the boundary the guard is not (`sandboxSettings` in `claude.ts`, `permissionsConfig` in `codex.ts`): writes in the worktree, what a commit changes in its git folder (not its config, hooks or the worktree's pointers; the same in each submodule the daemon checked out, whose config, pointers, hooks, `info/` and `.git` in the worktree are closed, `gitSetup`), the temp folders and the caches, never a run's folder (a deny wins over an allow, and every run's is closed); the closed paths unreadable, and with Claude Code on macOS the keychains (`KEYCHAINS`: its sandbox always lets a command ask securityd, which would hand it gh's token); network to GitHub, the registries and `agent.hosts`, never this machine, but for a run with its project's local stack: its shell may bind and reach local ports directly (`allowLocalBinding`, which on macOS opens every local port, the daemon's among them, made safe by its token; Codex's `allow_local_binding`), while the proxy still refuses this machine (`LOOPBACK`, so `agent.hosts` never names it) and Docker's socket stays closed; the sandbox probe then skips its `port` check (`SHOGUN_LOCAL_STACK`, from the guard) and still asks `port-token`, in the opened sandbox (`sandboxFingerprint`'s `localStack`, `SandboxProbe.want` taking only a run with the stack). Claude Code fails at start rather than run unsandboxed (`failIfUnavailable`); gh, git's remote commands and `git commit` run outside it (Claude Code: only a line that is one of them alone), behind the guard, which refuses what they could run or read there and lets them run only in the run's own repository or a submodule the base declares that the daemon checked out (`submoduleAt` in the guard: its git folder under the worktree's own `modules/`, its url in the shared config, its own config as git writes it, `submoduleConfigRefusal`; a session `cd`s into it, `-C` staying refused, a push there names the run's branch outright, `git push origin HEAD:<branch>`, and gh acts on the submodule's GitHub repository only), with git's hooks pinned to the git folder's own and no file system monitor or submodule check (`GIT_SAFE`, the daemon's own git in a worktree too). The run's secret is a file in its directory (mode 600, `SECRET_FILE`), never in the environment.

## Rules

- Bind to 127.0.0.1 only (remote access, `src/remote.ts`, is a proxy the owner runs; the guard then also wants the host on the list and an allowed identity in the proxy's header), keep the guard on the API (the daemon's token on every request: the board carries it in a cookie set only through a one-time key, never for a request's navigation headers alone, locally or through the proxy (`BoardKeys` in `src/token.ts`: minted by `POST /api/board/key` for the daemon's token alone, never a run's or HR's secret, kept in memory, good once within `BOARD_KEY_MS`; `GET /?key=` swaps it for the cookie, `BOARD_COOKIE_DAYS` long and set again on each use, writes a `board.linked` event and answers 303 to `/`; `shogun-flow open [--print]`, `start`, and the Machine page's "link another browser" mint one), the CLI reads it from `daemon.json`, a session gets only its run's secret, good on its own `/api/hooks/<run>/*` and HR's `/api/hr/<id>/*`; `src/token.ts`; kept in a file in the run's folder, never in its launch script or environment, every run's folder closed to every session: `src/core/rundir.ts`, older ones closed on start and in the sweep, `closeRunDirs`; a run's or HR session's secret refused once it ended, after `ENDED_GRACE_MS`), same-origin and JSON-only, and never add an endpoint that runs arbitrary commands.
- Everything that changes the world writes an event, so the activity feed is complete.
- Prefer hook payloads and worktree state to reading the screen.
- The inbox is the only place the owner answers anything, but for HR's questions, which belong to the chat on the Team page, and the product manager's questions, which belong to its chat on Plan, and its suggestions, which belong to What's next.
- Only the daemon merges: on its own when the owner turned `merge.auto` on (a run's pull request the reviewer passed, unchanged since the review, green, without conflicts, without the hold label, not changing the agents' own setup: `agentSetupFiles`, but what `merge.allowSetup` allows above its floor (`neverAllowed`), and a `CLAUDE.md` or `AGENTS.md` the reviewer said only describes the code, `SETUP DOCS ONLY`), or when the owner clicks merge on the Merge page (green, without conflicts, at once or once queued). Agents never merge.
- No personal info in code, docs, commits or images: no real names other than the LICENSE copyright, no real email addresses, company names or production URLs. Screenshots and tests use fictional sample data (example.com, `acme/widgets`).
- Sentence case, no hype. Add files to git by path, never `git add .`.

## Phases

1. One repository: dispatch, watch, inbox, a green PR handed to the owner. No auto-merge.
2. Trust: the cap and a resource guard, crash resume, red CI sent back to the builder, touches per merged PR on the home view.
3. Roles and the pipeline: reviewer and CI fixer, opt-in auto-merge, phone notifications for urgent cards.
4. Beyond one repository: several projects, planning, more trackers (Linear) and agents, optional spend and vendor plugins.
