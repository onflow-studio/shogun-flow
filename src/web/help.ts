// The help overlay's content and the status bar's shortcuts, from one list, so the two never disagree.
import type { View } from "./route.ts";

export { BOUNDARY, CLOSED_FILES, TRUST, TRUST_BREAKS } from "../trust.ts";

export interface Shortcut {
  keys: string;
  does: string;
}

/** A part of the help, named as the section of the docs that says more about it. */
export type HelpSection = "what-it-does" | "the-board" | "roles" | "merging-from-the-board" | "how-agents-may-act" | "several-repositories";

/** The file under `docs/` that holds each section. */
export const DOCS_FILE: Record<HelpSection, string> = {
  "what-it-does": "how-it-works.md",
  "the-board": "how-it-works.md",
  roles: "roles.md",
  "merging-from-the-board": "merging.md",
  "how-agents-may-act": "security.md",
  "several-repositories": "getting-started.md",
};

/** The docs on GitHub, at one of their sections: the second link, for when the help is not enough. */
export function docs(section: HelpSection): string {
  return `https://github.com/onflow-studio/shogun-flow/blob/main/docs/${DOCS_FILE[section]}#${section}`;
}

/** The event that opens the help at a section; the board listens for it. */
export const OPEN_HELP = "shogun:help";

/** Opens the help over the board, at `section`. */
export function openHelp(section: HelpSection): void {
  window.dispatchEvent(new CustomEvent<HelpSection>(OPEN_HELP, { detail: section }));
}

/** How an issue becomes a merged pull request, in steps. */
export const HOW_IT_WORKS: string[] = [
  "label an issue ready: a builder starts on it in a worktree and a branch of its own, when there is a free place",
  "it implements the issue, opens a pull request and waits for its checks; red checks send it back to fix them",
  "anything it needs from you becomes one card in the inbox",
  "a reviewer reads the green pull request and posts what it finds; one round of changes at most",
  "the pull request is handed to you on Merge; merging stays yours unless auto-merge is on",
  "while it waits, a ci-fixer brings it up to date and fixes it if its checks turn red",
  "a rough issue labelled shogun:plan is planned first; a card asks whether to build the plan",
];

/** Each page in one line. */
export const PAGES: Array<{ page: string; shows: string }> = [
  { page: "home", shows: "one sentence: moving, stalled and why, or how many questions wait for you; a row per project; more behind more" },
  { page: "inbox", shows: "what needs you, blocking first: the only place you answer anything" },
  { page: "timeline", shows: "a project's issues in motion, one line each, newest first; open a line for its steps, runs, cards and pull request" },
  { page: "plan", shows: "talk to the product manager: its briefing, then the chat; sort the backlog starts a session, one unqueued issue at a time, where what you ask is about the issue in focus" },
  { page: "what's next", shows: "the goal, the product manager's suggestions to accept or reject, what is lined up; the conversation is on plan" },
  { page: "planning", shows: "what waits to start, what is being planned, the issues not queued yet" },
  { page: "development", shows: "the runs at work and the queue; open one to read its screen or stop it" },
  { page: "merge", shows: "the pull requests handed to you, what stands before each merge, a merge button" },
  { page: "done", shows: "what merged, your touches and the tokens per merged pull request; revert" },
  { page: "history", shows: "each issue where it ended up, with its runs under it" },
  { page: "activity", shows: "everything shogun-flow did, newest first, by kind" },
  { page: "team", shows: "the roles, what the agents are doing, and hr to change the team" },
  { page: "settings", shows: "the whole setup, the secrets, and what shogun-flow needs" },
];

/** Where in the pipeline a role runs, by its `on:`. */
export const ROLE_PLACES: Array<{ on: string; runs: string }> = [
  { on: "plan", runs: "on an issue labelled to be planned (planner)" },
  { on: "before-build", runs: "on a ready issue, before the builder" },
  { on: "build", runs: "on a ready issue, ending on a pull request (builder)" },
  { on: "after-build", runs: "on the builder's green pull request (reviewer)" },
  { on: "red", runs: "on a handed-over pull request that turns red (ci-fixer)" },
  { on: "after-merge", runs: "on a pull request once it is merged" },
  { on: "card", runs: "when a card opens, before the inbox and the phone see it (triage)" },
  { on: "follow-up", runs: "when a merge leaves checks for you, run first on this machine (verifier)" },
  { on: "every 30m", runs: "on the project as a whole, once per period" },
];

/** Triage, in the help's words. */
export const TRIAGE = "triage reads every card before you do: a question, a blocked run, a report. it answers what an ordinary engineer would (bring main in and carry on, a flaky check, a style choice), and you see a board line; what needs you reaches the inbox as one plain question with two or three choices, the agent's own words behind show the agent's note; the rest is a note on the board. never a merge, a push to the base, a secret, spending or production. idle cards and permissions skip it. its rule of thumb is in roles/triage.md.";

/** Several repositories, one daemon. */
export const SEVERAL: string[] = [
  "one daemon serves every repository on the list, with one database and one inbox",
  "the menu shows one project's pages under its selector: pick another there and you stay on the same page",
  "add one from the board, or run shogun-flow inside it",
  "each keeps its own config, labels, roles, worktrees and mode; the machine's cap is shared, the quietest first",
];

/** `g` then a letter goes to a page; the overview and the projects only with more than one project. */
export function goShortcuts(many: boolean): Shortcut[] {
  return [
    ...(many
      ? [
          { keys: "g a", does: "now, every project's" },
          { keys: "[ ]", does: "the previous and next project, on the same page" },
        ]
      : []),
    { keys: "g h", does: "now: the issues in motion" },
    { keys: "g k", does: "Jarvis, when it is on: talk about every project. space talks and ends, m mutes" },
    { keys: "g u", does: "status: every project's stages, what stopped, recent, next, the machine" },
    { keys: "g l", does: "timeline" },
    { keys: "g w", does: "next: what is lined up, the backlog and what is waiting" },
    { keys: "g i", does: "inbox: every project's" },
    { keys: "g b", does: "human inbox: your own human-task cards, every project's" },
    { keys: "g c", does: "plan: talk to the product manager, and sort the intake backlog with it" },
    { keys: "g p", does: "planning" },
    { keys: "g d", does: "development" },
    { keys: "g r", does: "development (runs)" },
    { keys: "g m", does: "merge" },
    { keys: "g n", does: "done: what got merged" },
    { keys: "g y", does: "history" },
    { keys: "g v", does: "activity" },
    { keys: "g t", does: "team" },
    { keys: "g s", does: "settings" },
  ];
}

/** The keys that work on some pages only, each saying where. */
const PAGE_SHORTCUTS: Shortcut[] = [
  { keys: "j k", does: "move: inbox (items), history (issues)" },
  { keys: "enter", does: "open the item: inbox · show runs: history" },
  { keys: "a b c", does: "answer with that choice: inbox" },
  { keys: "m", does: "merge, then m again to confirm: inbox (merge items)" },
  { keys: "o", does: "open the pull request: inbox" },
  { keys: "z", does: "snooze the card for four hours: inbox" },
  { keys: "t", does: "sort the backlog, one issue at a time: plan" },
  { keys: "esc", does: "end the sorting session: plan" },
];

export const HELP_SHORTCUTS: Shortcut[] = [
  { keys: "?", does: "help" },
  { keys: "esc", does: "close help" },
];

/** Every shortcut the help lists. */
export function helpShortcuts(many: boolean): Shortcut[] {
  return [...HELP_SHORTCUTS, ...PAGE_SHORTCUTS, ...goShortcuts(many)];
}

export function labels(ready: string, hold: string): Array<{ label: string; does: string }> {
  return [
    { label: ready, does: "on an issue: build it, when there is a free place and nothing open blocks it" },
    { label: "shogun:plan", does: "on an issue: plan it first; a card then asks whether to build it" },
    { label: "shogun:working", does: "set by shogun-flow while a run works on the issue" },
    { label: "shogun:review", does: "set by shogun-flow when the pull request is handed to you" },
    { label: hold, does: "on a pull request: auto-merge leaves it to you" },
    { label: "skip labels", does: "the labels named in settings keep an issue from starting at all" },
  ];
}

export const CARDS: Array<{ kind: string; answer: string }> = [
  { kind: "question", answer: "the agent asks: pick a lettered choice, or type an answer" },
  { kind: "permission", answer: "with prompts on, a tool wants to run: allow or deny it" },
  { kind: "prompt on screen", answer: "the session waits on a prompt: pick what the screen offers" },
  { kind: "idle", answer: "the session stopped without an outcome: tell it what to do" },
  { kind: "blocked", answer: "the agent cannot go on: answer it, or acknowledge it" },
  { kind: "ready for review", answer: "a pull request handed to you: acknowledge it, merge it on Merge" },
  { kind: "plan ready", answer: "a planner wrote the plan: build it, or not yet" },
  { kind: "stuck", answer: "ready issues wait for issues nobody queued, one card for all of them: queue those too, plan them first, or skip the wait; or a run moved between accounts twice in an hour and hit its usage limit again: wait for the reset, or stop it" },
  { kind: "failed", answer: "the run failed: retry it, or leave it" },
  { kind: "your task", answer: "an open issue labelled human task, which no agent takes: do it, then Done closes it in the tracker; Not mine sends it back to the backlog" },
];

export const OUTCOMES: Array<{ line: string; means: string }> = [
  { line: "READY PR <n>", means: "a builder opened its pull request; the daemon waits for the checks, and a ci-fixer takes red ones" },
  { line: "FOLLOW-UP: <sentence>", means: "before the last line: a builder leaves a capture or check of the running app to you; the report lists it and auto-merge leaves the pull request to you" },
  { line: "BLOCKED: <reason>", means: "a builder or ci-fixer cannot go on; a card says why" },
  { line: "REVIEW OK", means: "a reviewer passed the pull request" },
  { line: "REVIEW CHANGES: <reason>", means: "a reviewer sends it back to a builder, once" },
  { line: "SETUP DOCS ONLY", means: "after the verdict: a change to CLAUDE.md or AGENTS.md only describes the code" },
  { line: "SETUP CHANGES: <what>", means: "after the verdict: it changes what agents are told; auto-merge leaves it to you" },
  { line: "PLAN READY", means: "a planner wrote the plan; a card asks to build it" },
  { line: "PLAN BLOCKED: <reason>", means: "a planner needs you; a card says why" },
];

/** The boundary below the guard: every session's shell runs in its agent's own sandbox. */
export const SANDBOX =
  "every shell command runs in the agent's own sandbox: writes only in the worktree, no reads of those paths, no network but github, the package registries and agent.hosts, never this machine (but its local ports, for a project whose local stack is turned on here). gh, git's remote commands and git commit run outside it, behind the guard.";

export const GUARD: string[] = [
  "merging or approving a pull request: gh pr merge, gh pr review --approve, or the same through gh api",
  "pushing anywhere but the run's own branch: the base branch, another branch, deleting one, force-pushing, pushing tags (--tags, --follow-tags, refs/tags/…), pushing from another checkout (git -C, but a Codex session's lone push from a submodule of the worktree), and in a submodule a push that does not name the run's branch outright (git push origin HEAD:shogun/…)",
  "adding or removing shogun-flow's own labels (ready, plan, working, review, hold) on an issue or a pull request, and editing or deleting labels",
  "every gh command but what gh may do (below): issue delete or transfer, repo set-default, sync or fork, run cancel, run watch and pr checks --watch (shogun-flow watches the checks), cache delete, workflow run, pr edit of more than its title and body, pr close of another run's pull request, pr create in another repository among them; gh api writes but to the endpoints below, and graphql sent from a file",
  "sudo and doas",
  "rm -r reaching outside the worktree, or on a path worked out when it runs ($(…), backticks, a variable)",
  "a hard link (ln without -s, cp -l, link) to a file outside the worktree, or to one worked out when it runs: a file tool's write to the link would reach the file outside",
  "reading credentials (~/.ssh, ~/.aws, gh's, Claude Code's and Codex's logins, the keychain, git's credential helpers), shogun-flow's secrets or the project's environment file",
  "reaching shogun-flow itself: its home, its daemon file, its port, its run folders, its tmux sessions, shogun-flow stop, uninstall or remove, its launchd or systemd service",
  "running a download: piped into a shell, or saved and then run with sh, bash, source or ./",
  "gh and git commands that run outside the sandbox running a program or reading a file there: one run anywhere but the run's own repository or a submodule it declares (a repository made inside the worktree among them, and a submodule whose git config holds what git does not write there), gh in a submodule acting on another repository than the submodule's, or in a submodule not on GitHub, git's --upload-pack, --receive-pack, --exec and its options before the subcommand (but -C on a Codex session's lone commit or push in a submodule of the worktree), a remote that is not a named one, gh alias, extension, config, clones and downloads, a file flag outside the worktree and the run's own temp folder, a variable, backticks, braces or wildcards bash would expand, a variable set for the command",
  "git commands that destroy work outside the run or change how git runs: worktree remove, branch -D, update-ref, reset --hard origin/…, clean -x, remote add or set-url, aliases (-c alias.…, config alias.…), config --global",
  "with commit signing on, a commit made inside the sandbox, where the key is closed: git merge, cherry-pick, revert, rebase or am that commits, and git commit on a line with others or $(…); each answered with how to commit through git commit instead",
];

/** What gh may do, the guard's allowlist: `GH_MAY` in bin/shogun-guard.mjs says the same, and README lists it. */
export const GH_MAY: string[] = [
  "gh pr create (in the run's own repository), view, list, status, checks (not --watch), diff, comment, edit (title and body only), ready, review --comment, and close of the run's own",
  "gh issue view, list, status, comment, create, and edit (no labels)",
  "gh run view, list, and rerun of a run on the run's own branch",
  "gh auth status (without --show-token), repo view, label list, search, status, browse (no --), help and version",
  "gh api: reads (GET, HEAD) anywhere; writes only to issue comments, pull request comments, reviews that only comment, sub-issues and blocked-by in the run's own repository; graphql queries, and of the mutations addComment, addSubIssue and addBlockedBy only",
];

/** How to stop things, and what keeps going. */
export const STOPPING: Array<{ what: string; how: string }> = [
  { what: "shogun-flow stop", how: "stops the daemon and the board; agent sessions go on in tmux, and shogun-flow start watches them again" },
  { what: "shogun-flow status", how: "whether the daemon runs, on which port, and what it serves" },
  { what: "a run", how: "stop it from its panel on development" },
  { what: "hr", how: "end on its panel; it ends on its own after an hour idle, and the conversation stays" },
];
