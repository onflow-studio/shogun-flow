// The help overlay's content and the status bar's shortcuts, from one list, so the two never disagree.
import type { View } from "./route.ts";

export interface Shortcut {
  keys: string;
  does: string;
}

/** The README on GitHub, at one of its sections. */
export function docs(section: "what-it-does" | "the-board" | "roles" | "merging-from-the-board" | "how-agents-may-act" | "several-repositories"): string {
  return `https://github.com/onflow-studio/shogun-flow#${section}`;
}

/** `g` then a letter goes to a page; the overview only with more than one project. */
export function goShortcuts(many: boolean): Shortcut[] {
  return [
    ...(many ? [{ keys: "g a", does: "overview" }] : []),
    { keys: "g h", does: "home" },
    { keys: "g i", does: "inbox" },
    { keys: "g p", does: "planning" },
    { keys: "g d", does: "development" },
    { keys: "g r", does: "development (runs)" },
    { keys: "g m", does: "merge" },
    { keys: "g n", does: "done" },
    { keys: "g y", does: "history" },
    { keys: "g v", does: "activity" },
    { keys: "g t", does: "team" },
    { keys: "g s", does: "settings" },
  ];
}

export const INBOX_SHORTCUTS: Shortcut[] = [
  { keys: "j k", does: "move" },
  { keys: "a b c", does: "answer" },
  { keys: "enter", does: "show runs" },
];

export const HISTORY_SHORTCUTS: Shortcut[] = [
  { keys: "j k", does: "move" },
  { keys: "enter", does: "open run" },
];

/** The keys that work on some pages only, each saying where. */
const PAGE_SHORTCUTS: Shortcut[] = [
  { keys: "j k", does: "move: inbox (cards), history (issues)" },
  { keys: "a b c", does: "answer: inbox" },
  { keys: "enter", does: "open run: inbox · show runs: history" },
];

export const HELP_SHORTCUTS: Shortcut[] = [
  { keys: "?", does: "help" },
  { keys: "esc", does: "close help" },
];

/** What the status bar shows: the inbox's keys while it has cards, History's on History, then every page's. `g r` is left to the help, the same page as `g d`. */
export function statusShortcuts(view: View, needs: number, many: boolean): Shortcut[] {
  return [...(view === "inbox" && needs ? INBOX_SHORTCUTS : []), ...(view === "history" ? HISTORY_SHORTCUTS : []), ...goShortcuts(many).filter((s) => s.keys !== "g r")];
}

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
  { kind: "failed", answer: "the run failed: retry it, or leave it" },
];

export const OUTCOMES: Array<{ line: string; means: string }> = [
  { line: "READY PR <n>", means: "a builder opened a green pull request" },
  { line: "BLOCKED: <reason>", means: "a builder or ci-fixer cannot go on; a card says why" },
  { line: "REVIEW OK", means: "a reviewer passed the pull request" },
  { line: "REVIEW CHANGES: <reason>", means: "a reviewer sends it back to a builder, once" },
  { line: "PLAN READY", means: "a planner wrote the plan; a card asks to build it" },
  { line: "PLAN BLOCKED: <reason>", means: "a planner needs you; a card says why" },
];

export const GUARD: string[] = [
  "merging a pull request (gh pr merge)",
  "force-pushing, and pushing to the base branch",
  "gh commands that change the repository or read credentials",
  "sudo, and rm reaching outside the worktree",
  "reading credentials, shogun-flow's secrets or the environment file",
  "piping a download into a shell",
  "git commands that destroy work outside the run",
];

/** How to stop things, and what keeps going. */
export const STOPPING: Array<{ what: string; how: string }> = [
  { what: "shogun-flow stop", how: "stops the daemon and the board; agent sessions go on in tmux, and shogun-flow start watches them again" },
  { what: "shogun-flow status", how: "whether the daemon runs, on which port, and what it serves" },
  { what: "a run", how: "stop it from its panel on development" },
  { what: "hr", how: "end on its panel; it ends on its own after an hour idle, and the conversation stays" },
];
