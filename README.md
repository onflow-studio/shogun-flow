# shogun-flow

[![Shogun Flow: issues in, pull requests out. Every question, one inbox.](https://onflow.studio/shogun-flow/opengraph-image)](https://onflow.studio/shogun-flow)

[![npm](https://img.shields.io/npm/v/shogun-flow?color=00e1ff&labelColor=030507)](https://www.npmjs.com/package/shogun-flow)
[![license](https://img.shields.io/badge/license-MIT-8c9eff?labelColor=030507)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A522.13-7fb2c2?labelColor=030507)](https://nodejs.org)

**[Website](https://onflow.studio/shogun-flow)** · **[Docs](docs/getting-started.md)** · **[Changelog](CHANGELOG.md)**

**Command an army of coding agents from one inbox.**

Label an issue `ready`. Shogun Flow starts a coding agent on it in a worktree of its own, waits for the checks, has a second agent review the pull request, and hands you a green one. Every question an agent has, from any repository, lands in one inbox you answer with a key.

You are the shogun: you give the orders and answer what only you can answer. The ninjas do the rest.

```
cd your-repo
npx shogun-flow
```

<p align="center">
  <img src="https://raw.githubusercontent.com/onflow-studio/shogun-flow/main/docs/images/inbox.png" width="100%" alt="The inbox: five cards from the agents at work, each with what it needs (answer, allow, merge), and the first open: an agent asks whether to fix a flaky search test in its pull request or file it, answered with one click.">
  <br><sub>The inbox: every agent's question, from every repository, answered with a click or a key.</sub>
</p>

## Why

Running one coding agent is easy. Running five is a full-time job: tabs to watch, sessions waiting on a question you never saw, red CI nobody noticed, pull requests that collide. Shogun Flow does that job.

- **Parallel by default.** One agent per issue, each in its own git worktree and branch, up to the cap you set. Builders are kept apart by area, a run waiting on you holds no place, and nothing new starts while the CPU or the memory is short.
- **One inbox.** A question, a permission, a dead end: each becomes one card with lettered choices. Nothing else asks for your attention.
- **It looks after the pull request.** Red checks go to a CI fixer, a reviewer reads the code before you do, a branch that falls behind is brought up to date.
- **Routine questions never reach you.** A triage role answers the cards your past answers already cover. Turn the CTO on (`cto.on`, off by default) and a second reader decides the routine ones left, each listed under **Decided for you** with its reason, yours to overrule. Checks a merge leaves for you go to a verifier first; what it cannot run reaches you with what was missing and what it could read.
- **Rough issues get planned first.** Label one `shogun:plan` and a planner reads the code, asks what only you can answer and writes the plan into the issue.
- **Your machine, your logins.** It runs locally, binds to 127.0.0.1, and keeps every agent in a sandbox and its own worktree.
- **Nothing is lost on a restart.** Sessions live in tmux. Close the board or restart the daemon: the runs carry on.

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/onflow-studio/shogun-flow/main/docs/images/how-a-run-moves.svg" width="100%" alt="How a run moves: ready issues go to agents, one per worktree, three at a time while a fourth waits. One agent's question lights the inbox and your answer goes back to it. Another agent's pull request has green checks and goes to you to review and merge.">
</p>

1. You label a GitHub (or Linear) issue `ready`.
2. A Claude Code or Codex session implements it and opens a pull request.
3. Shogun Flow waits for the checks; red goes to a CI fixer on the same branch.
4. A reviewer reads the green pull request and asks for one round of changes at most.
5. The pull request is yours to merge, or the daemon merges it when you turn auto-merge on, one at a time or several on a merge train checked once. While the last release's check failed after it went live, auto-merge waits, so nothing more lands on a broken production; your own merge click is never held. Agents never merge.

More in [How it works](docs/how-it-works.md).

## Quick start

You need Node 22.13 or newer, `git`, `tmux`, the [GitHub CLI](https://cli.github.com) logged in, and [Claude Code](https://claude.com/claude-code) or OpenAI's [Codex CLI](https://github.com/openai/codex) logged in. On a Mac:

```
brew install node git tmux gh
```

Then, inside the repository you want it to work on:

```
npx shogun-flow
```

The first time, it checks what is missing and says exactly what to run, asks how agents may act, creates its labels and opens the board on the project's setup page. Nothing starts until you press **Start**. There is no token to create: it acts as whoever `gh` is logged in as.

Install it once instead with `npm install -g shogun-flow`, then run `shogun-flow`. Upgrading, removing it and running from source are in [Getting started](docs/getting-started.md).

## The board

Five views, one question each, over every repository on your list.

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/onflow-studio/shogun-flow/main/docs/images/now.png" alt="Now: the issues agents have in hand, in four columns: writing up, building, review and to merge. Cards that need you are marked in pink."><br><b>Now</b>: what's going on. Every issue an agent has in hand, from writing up to merge.</td>
    <td width="50%"><img src="https://raw.githubusercontent.com/onflow-studio/shogun-flow/main/docs/images/next.png" alt="Next: the queue, with each issue's reason to wait: to build, waits for #51, waits for its sub-issues, waiting until a date."><br><b>Next</b>: what's coming. The queue, and what each issue waits for.</td>
  </tr>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/onflow-studio/shogun-flow/main/docs/images/backlog.png" alt="Backlog: the product manager's briefing over the issues nobody decided on, each flagged (no done-when, big, has sub-issues), and a chat with the product manager."><br><b>Backlog</b>: what should we do. The issues nobody decided on, and a product manager to sort them with.</td>
    <td width="50%"><img src="https://raw.githubusercontent.com/onflow-studio/shogun-flow/main/docs/images/done.png" alt="Done: 41 pull requests merged today across two repositories, each with its deploy, and the median time from merge to live."><br><b>Done</b>: what happened. Merged work by day, with its deploy.</td>
  </tr>
</table>

In the **Inbox**, `j` `k` move between cards, `a` `b` `c` answer, `m` merges. Press `?` on any page for the shortcuts and how each part works. The **Status** page keeps a scorecard of the last seven days: what reached you and what was settled without you, how long you were waited for, and how fast work merges.

## Safe by default

Agents run in Claude Code's (or Codex's) own OS sandbox, where gh and git have no login and the board's port is closed. Only bare gh and git lines run outside it, behind a guard that allows only what a run needs in its own repository. You choose, per machine, whether agents act on their own (prompts off, the mode it is built for) or ask before every command. Read [Security](docs/security.md) for what you trust and the five things that break it.

## Under the hood

<p align="center">
  <img src="https://raw.githubusercontent.com/onflow-studio/shogun-flow/main/docs/images/stack.png" width="80%" alt="shogun-flow --stack: TypeScript on Node 22, Hono, SQLite, React 19, Tailwind 4 and Vite; it drives Claude Code or Codex through their hooks, tmux and git worktrees; talks to GitHub through gh and to Linear; stores runs, events and cards in SQLite in ~/.shogun; runs on your machine on 127.0.0.1 only, with no account and no telemetry.">
</p>

## Learn more

| Guide | What is in it |
| --- | --- |
| [Getting started](docs/getting-started.md) | Requirements, start, upgrade, remove, several repositories, keeping the daemon running |
| [How it works](docs/how-it-works.md) | The full lifecycle, every page of the board, how it is built and checked |
| [Security](docs/security.md) | Permission modes, what you trust, the guard, the sandbox, MCP servers, remote access, working with others |
| [Configuration](docs/configuration.md) | `shogun.config.json`, secrets, Linear, the cap and the machine's gate, lanes and builders kept apart, the daemon's log, agents and models, tiers, accounts, phone notifications, the CTO's switch, the digest |
| [Roles](docs/roles.md) | Builder, reviewer, CI fixer, planner, triage, the verifier, the CTO and your own roles, on a place, a clock or an event; a role's model set from a config |
| [Merging](docs/merging.md) | Auto-merge, the merge line, the merge train and merging from the board |
| [Changelog](CHANGELOG.md) | What each release changed |

## Status

Early. Phase one (one repository, GitHub Issues, Claude Code, worktrees, the inbox) and the reviewer, CI fixer and opt-in auto-merge are done; several repositories, Linear, Codex, planning, triage, the verifier, the opt-in CTO and the opt-in merge train are in. Issues and pull requests are welcome.

Part of [onflow.studio](https://onflow.studio): software that works your way, not the other way round. Make it yours.

## License

MIT
