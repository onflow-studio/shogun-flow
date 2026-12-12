// What a run's final message and screen say. The final message is the primary signal; the
// screen is read only for what an agent cannot report itself (a dialog it is held on).
import type { AskQuestion, Choice, Run } from "./types.ts";

export type Outcome = { kind: "ready"; pr: number } | { kind: "blocked"; reason: string } | { kind: "done"; note: string } | { kind: "none" };

/** How the issue of a run on a schedule begins: it works on the project, not on an issue. */
export const SCHEDULED = "schedule-";

/**
 * A builder ends on `READY PR <n>`, `BLOCKED: <reason>`, or `DONE: <sentence>` when its issue asked for no
 * change to the code (a spike, an investigation); the last one in the message wins.
 */
export function classifyMessage(text: string): Outcome {
  const ready = [...text.matchAll(/^\W*READY PR\s*#?(\d+)/gm)].at(-1);
  const blocked = [...text.matchAll(/^\W*BLOCKED:\s*(.+)$/gm)].at(-1);
  const done = [...text.matchAll(/^\W*DONE:\s*(.+)$/gm)].at(-1);
  const last = Math.max(ready?.index ?? -1, blocked?.index ?? -1, done?.index ?? -1);
  if (last < 0) return { kind: "none" };
  if (blocked?.index === last) return { kind: "blocked", reason: blocked[1]!.trim() };
  if (done?.index === last) return { kind: "done", note: done[1]!.replace(/[\s*_`]+$/, "") };
  return { kind: "ready", pr: Number(ready![1]) };
}

/** How many follow-ups a message names at most, and how long each is kept. */
const FOLLOW_UPS_MAX = 3;
const FOLLOW_UP_MAX = 240;

/**
 * What a builder leaves to the owner: the `FOLLOW-UP: <sentence>` lines of its message, trimmed, each
 * once, at most three, each cut at 240 characters. They never decide the outcome (`classifyMessage`).
 */
export function followUps(text: string): string[] {
  const lines = [...text.matchAll(/^\W*FOLLOW-UP:[ \t]*(.+)$/gm)].map((m) => m[1]!.replace(/[\s*_`]+$/, "").trim().slice(0, FOLLOW_UP_MAX).trim()).filter(Boolean);
  return [...new Set(lines)].slice(0, FOLLOW_UPS_MAX);
}

/** What opens the detail of the report card a merge leaves for the owner (`RunManager.finishMerged`). */
export const FOLLOW_UP_HEAD = "Follow-up for you:";

/** The detail of the card a merge leaves: each check the builders could not make, a line. */
export function followUpDetail(left: string[]): string {
  return `${FOLLOW_UP_HEAD}\n${left.map((f) => `- ${f}`).join("\n")}`;
}

/**
 * Whether a report card is the one a merge leaves for the owner (a check only they can make): it has no
 * choices and its detail, as written before triage read it, opens with `FOLLOW_UP_HEAD`. Such a card is
 * about what comes after the merge, so the merge never closes it: only the owner's answer does.
 */
export function leftForOwner(card: { kind: string; detail: string | null; choices: unknown[]; before?: { detail: string | null; choices: unknown[] } | null }): boolean {
  const written = card.before ?? card;
  return card.kind === "report" && !written.choices.length && (written.detail ?? "").startsWith(FOLLOW_UP_HEAD);
}

export type Review = { kind: "ok" } | { kind: "changes"; reason: string };

/** A reviewer ends on `REVIEW OK` or `REVIEW CHANGES: <reason>`; the last one in the message wins. */
export function classifyReview(text: string): Review | null {
  const m = [...text.matchAll(/^\W*REVIEW (?:(OK)\b|CHANGES:\s*(.+))$/gm)].at(-1);
  if (!m) return null;
  return m[1] ? { kind: "ok" } : { kind: "changes", reason: m[2]!.replace(/[\s*_`]+$/, "") };
}

export type SetupDocs = { kind: "docs" } | { kind: "changes"; reason: string };

/**
 * What a reviewer said of the instruction files (`CLAUDE.md`, `AGENTS.md`) a pull request touches:
 * `SETUP DOCS ONLY` when it only describes the code, `SETUP CHANGES: <reason>` when what agents are
 * told to do changes; the last one in the message wins, null without one.
 */
export function classifySetup(text: string): SetupDocs | null {
  const m = [...text.matchAll(/^\W*SETUP (?:(DOCS ONLY)\b|CHANGES:\s*(.+))$/gm)].at(-1);
  if (!m) return null;
  return m[1] ? { kind: "docs" } : { kind: "changes", reason: m[2]!.replace(/[\s*_`]+$/, "") };
}

export type Plan = { kind: "ready" } | { kind: "blocked"; reason: string };

/** A planner ends on `PLAN READY` or `PLAN BLOCKED: <reason>`; the last one in the message wins. */
export function classifyPlan(text: string): Plan | null {
  const m = [...text.matchAll(/^\W*PLAN (?:(READY)\b|BLOCKED:\s*(.+))$/gm)].at(-1);
  if (!m) return null;
  return m[1] ? { kind: "ready" } : { kind: "blocked", reason: m[2]!.replace(/[\s*_`]+$/, "") };
}

/** The lines around the issue's new description in a planner's last message, for a tracker its session cannot write. */
export const PLAN_DESCRIPTION = "PLAN DESCRIPTION";
export const END_PLAN_DESCRIPTION = "END PLAN DESCRIPTION";

/**
 * The issue's new description a planner gave between a `PLAN DESCRIPTION` line and an `END PLAN
 * DESCRIPTION` line (the last such block wins; a code fence around it is dropped); null when there
 * is none, it is never closed, or it is empty.
 */
export function planDescription(text: string): string | null {
  const lines = text.split("\n");
  const marker = (line: string, word: string) => line.replace(/^[\W_]+|[\W_]+$/g, "") === word;
  const end = lines.findLastIndex((l) => marker(l, END_PLAN_DESCRIPTION));
  if (end < 0) return null;
  const start = lines.slice(0, end).findLastIndex((l) => marker(l, PLAN_DESCRIPTION));
  if (start < 0) return null;
  let body = lines.slice(start + 1, end);
  while (body.length && !body[0]!.trim()) body.shift();
  while (body.length && !body.at(-1)!.trim()) body.pop();
  if (body.length >= 2 && /^\s*(`{3,}|~{3,})[\w-]*\s*$/.test(body[0]!) && /^\s*(`{3,}|~{3,})\s*$/.test(body.at(-1)!)) body = body.slice(1, -1);
  const description = body.join("\n").trim();
  return description || null;
}

/** How an ended run ended, in the one vocabulary History's rows, its filter, a run's header and the Team feed share. */
export const ENDINGS = ["handed over", "merged", "review ok", "changes asked", "to ci-fixer", "blocked", "failed", "stopped", "lost"] as const;
export type Ending = (typeof ENDINGS)[number];

/** How the outcome of a run stopped because its issue was parked on other work begins: it waited, it did not fail. */
export const PARKED = "parked: ";

/**
 * An ended run's ending; null while it is live. Lost is a run whose session died under it; blocked, one
 * stopped while it was held on `BLOCKED:` (but one stopped because its issue was parked on other work,
 * which is stopped); a role that only reported or planned hands its word over.
 */
export function endingOf(run: Pick<Run, "status" | "outcome" | "merged_at" | "last_message">): Ending | null {
  if (run.merged_at) return "merged";
  if (run.status === "failed") return /^the session (is gone|ended)/.test(run.outcome ?? "") ? "lost" : "failed";
  if (run.status === "stopped") {
    if (run.outcome?.startsWith(PARKED)) return "stopped";
    const said = run.last_message ?? "";
    return classifyMessage(said).kind === "blocked" || classifyPlan(said)?.kind === "blocked" ? "blocked" : "stopped";
  }
  if (run.status !== "done") return null;
  if (run.outcome === "changes") return "changes asked";
  if (run.outcome === "ok") return "review ok";
  if (run.outcome === "fix") return "to ci-fixer";
  return "handed over";
}

export function findPr(text: string): number | null {
  const m = [...text.matchAll(/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g)].at(-1);
  return m ? Number(m[1]) : null;
}

export function firstLine(text: string, max = 200): string {
  return (text.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, max);
}

/** The menu at the bottom of a screen, when the session is held on one: a numbered list
 * (`❯ 1. Yes`, Codex's `› 1. Yes`), or an unnumbered one whose cursor is on its first item (`❯ No, exit`). */
/**
 * A message's end for a card: the whole message when it fits in `max`, else its last paragraphs that do (or its last
 * lines, when even the last paragraph is longer), so that what is kept starts where a paragraph or a line does.
 */
export function messageTail(text: string, max = 1500): string {
  if (text.length <= max) return text;
  for (const sep of ["\n\n", "\n"]) {
    const parts = text.split(sep);
    let kept = "";
    for (let i = parts.length - 1; i >= 0; i--) {
      const next = kept ? `${parts[i]}${sep}${kept}` : parts[i]!;
      if (next.length > max) break;
      kept = next;
    }
    if (kept.trim()) return `…\n\n${kept.trim()}`;
  }
  return `…${text.slice(-max)}`;
}

export function screenChoices(screen: string): Choice[] {
  const lines = screen.split("\n").map((l) => l.replace(/[│|]/g, " ").trimEnd());
  // A full-screen dialog sits at the top of a tall pane: the blank rows under it are not the screen's end.
  while (lines.length && !lines.at(-1)) lines.pop();
  return numberedChoices(lines) ?? menuChoices(lines);
}

function numberedChoices(lines: string[]): Choice[] | null {
  const choices: Choice[] = [];
  let sawCursor = false;
  for (let i = lines.length - 1; i >= 0 && lines.length - i <= 25; i--) {
    const m = lines[i]!.match(/^\s*(❯|›|>)?\s*(\d+)\.\s+(\S.*)$/);
    if (!m) {
      if (choices.length) break;
      continue;
    }
    if (m[1]) sawCursor = true;
    choices.unshift({ label: m[3]!.trim() });
    if (m[2] === "1") break;
  }
  return sawCursor && choices.length >= 2 ? choices : null;
}

/** A horizontal rule across the screen: the input box's top and bottom border. */
const RULE = /^\s*─{3,}/;

/**
 * The items of an unnumbered menu start in the cursor line's text column, one per line, below it. Text typed
 * into the input box (`❯ ` with its wrapped lines, closed by a rule) is no menu.
 */
function menuChoices(lines: string[]): Choice[] {
  for (let i = lines.length - 1; i >= 0 && lines.length - i <= 25; i--) {
    const m = lines[i]!.match(/^(\s*❯\s+)(\S.*)$/);
    if (!m) continue;
    const choices: Choice[] = [{ label: m[2]!.trim() }];
    let end = i + 1;
    for (const line of lines.slice(i + 1)) {
      const item = line.match(/^(\s*)(\S.*)$/);
      if (!item || item[1]!.length !== m[1]!.length) break;
      choices.push({ label: item[2]!.trim() });
      end++;
    }
    if (RULE.test(lines[end] ?? "")) return [];
    return choices.length >= 2 ? choices : [];
  }
  return [];
}

/** An option on a line of its own: `A) label`, `(B) label`, `- C. label`, `**A)** label`. */
const LETTERED = /^(?:[-*]\s+)?\**(?:\(([A-Z])\)|([A-Z])[).:])\**\s+(\S.*)$/i;

/**
 * The question a turn ended on, asked in text (Codex's way to ask): the question, then two or more
 * options on lines of their own, lettered `A)`, `B)`… in order. Null when the message does not end so.
 */
export function textQuestion(text: string): AskQuestion | null {
  const lines = text.trimEnd().split("\n");
  const options: string[] = [];
  let i = lines.length - 1;
  for (; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line) {
      if (options.length) continue;
      break;
    }
    const m = line.match(LETTERED);
    if (!m) break;
    options.unshift(m[3]!.replace(/\*\*/g, "").trim());
    const letter = (m[1] ?? m[2])!.toUpperCase();
    if (letter === "A") {
      i--;
      break;
    }
  }
  if (options.length < 2) return null;
  // The letters must run A, B, C… from the first option on: anything else is not a question with choices.
  const letters = lines.slice(i + 1).map((l) => l.trim().match(LETTERED)).filter((m) => m !== null).map((m) => (m[1] ?? m[2])!.toUpperCase());
  if (letters.some((l, n) => l !== String.fromCharCode(65 + n))) return null;
  // The question is the paragraph just above the options.
  const above: string[] = [];
  for (; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line) {
      if (above.length) break;
      continue;
    }
    above.unshift(line);
  }
  const question = above.join(" ").replace(/\*\*/g, "").trim() || "the agent asks a question";
  return { question, options: options.map((label) => ({ label })) };
}

/**
 * An API error that passes on its own: the provider overloaded or briefly down (a 5xx, 429 or 529 status,
 * "overloaded", "temporary"), as opposed to one about the request itself (a 400, a refused key).
 */
export function transientApiError(error: string): boolean {
  return /\b(5\d\d|429)\b|overloaded|temporar|unable to process|unavailable|timed out|ECONNRESET/i.test(error);
}

const TRUST_QUESTION = /\b(do you trust|trust (the files in )?this (folder|directory)|trust the contents of this|i trust this folder|one you trust)\b/i;

/** The choices only a folder-trust dialog offers: Claude Code's `Yes, proceed` / `No, exit` or `Yes, I trust this folder`, Codex's `Yes, continue` / `No, quit` or `Yes, allow Codex to work in this folder…`. */
const TRUST_CHOICE = /^(yes,? (proceed|continue)|no,? (exit|quit)|yes,? i trust this folder|yes,? allow codex to work in this folder\b.*|no,? ask me to approve\b.*)$/i;

/** A line of a diff or of code the agent shows: a line number with or without `+` / `-`, a `+` / `-` line, a hunk header, a tool result's `⎿`. */
const CODE_LINE = /^\s*(\d+\s*[+-]?\s|[+-]{1,3}\s|@@|⎿)/;

/** How far above its choices a dialog's question sits. */
const DIALOG_ABOVE = 12;

/**
 * A screen asking whether to trust a folder: Claude Code's and Codex's first-run question about where they were
 * started. Only the dialog itself counts: its menu at the screen's end offers a trust dialog's choices, and its
 * question sits in the lines just above them, never in a diff or code line the agent showed there.
 */
export function trustPrompt(screen: string): boolean {
  const choices = screenChoices(screen);
  if (!choices.some((c) => TRUST_CHOICE.test(c.label))) return false;
  const lines = screen.split("\n").map((l) => l.replace(/[│|]/g, " ").trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  let first = lines.length - 1;
  for (let i = lines.length - 1; i >= 0 && lines.length - i <= 25; i--) {
    if (lines[i]!.includes(choices[0]!.label)) {
      first = i;
      break;
    }
  }
  const dialog = lines.slice(Math.max(0, first - DIALOG_ABOVE)).filter((l) => !CODE_LINE.test(l));
  return TRUST_QUESTION.test(dialog.join("\n"));
}

/** The lines of a screen worth showing on a card. */
export function screenExcerpt(screen: string, lines = 18): string {
  return screen
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .slice(-lines)
    .join("\n");
}

export function slug(title: string, max = 40): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
}

/** Every run's branch starts with it, which is how a pull request from a run is told from any other. */
export const RUN_BRANCH = "shogun/";

export function branchFor(issue: string, title: string): string {
  const s = slug(title);
  return `${RUN_BRANCH}${slug(issue)}${s ? `-${s}` : ""}`;
}

/** How an issue is named where it is shown: `#42` for a number, the key itself otherwise (`ENG-123`). */
export function issueRef(id: string | number): string {
  return /^\d+$/.test(String(id)) ? `#${id}` : String(id);
}

/** Oldest first: by the number an id ends with (a tracker counts up), then by the id. */
export function issueOrder(a: string, b: string): number {
  const n = (id: string) => Number(id.match(/(\d+)$/)?.[1] ?? Number.MAX_SAFE_INTEGER);
  return n(a) - n(b) || a.localeCompare(b);
}
