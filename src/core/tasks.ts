// The owner's own tasks (pure): an open issue labelled `human task` is no agent's, so it is an inbox card of its own
// (`task`, on no run), opened from the tracker's open issues, kept in step with the issue and closed once it is not one.

import { issueRef } from "./outcome.ts";
import type { Card, Choice, Issue } from "./types.ts";

/** The label a task for a person carries: such an issue is the owner's, never an agent's. */
export const HUMAN_TASK = "human task";

/** How much of the issue's description a task card keeps. */
export const TASK_BODY_MAX = 20_000;

/** Whether an issue's labels make it the owner's own task, in any case. */
export function isHumanTask(labels: readonly string[] | null | undefined): boolean {
  return !!labels?.some((l) => l.trim().toLowerCase() === HUMAN_TASK);
}

/** The setting that keeps what a builder left the owner on an issue it made their task (`FOLLOW-UP:` lines, a JSON list). */
export const taskLeftKey = (project: string, issue: string) => `${project}:task.left:${issue}`;

/**
 * The card's words: the issue on the first line, what it is on the second; the issue's address, what a builder
 * left the owner on it (`left`), then its description.
 */
export function taskText(issue: Pick<Issue, "id" | "title" | "body" | "url">, left: string[] = []): { question: string; detail: string } {
  const why = left.length ? "the code is done; a check of the running app is left for you." : `an issue labelled ${HUMAN_TASK}, which no agent takes.`;
  const question = `${issueRef(issue.id)} ${issue.title}\nis yours: ${why}`.slice(0, 600);
  const body = issue.body.trim();
  const cut = body.length > TASK_BODY_MAX ? `${body.slice(0, TASK_BODY_MAX)}…` : body;
  const parts = [issue.url, ...(left.length ? [`Left for you by the builder:\n${left.map((l) => `- ${l}`).join("\n")}`] : []), ...(cut ? [cut] : [])];
  return { question, detail: parts.join("\n\n") };
}

/** Done, while the tracker can close an issue as done; Not mine, while it can take a label off. Done asks for a second press. */
export function taskChoices(issue: Pick<Issue, "id">, can: { complete: boolean; unlabel: boolean }): Choice[] {
  const ref = issueRef(issue.id);
  return [
    ...(can.complete ? [{ label: "Done", description: `closes ${ref} as done in the tracker, with a comment`, confirm: true }] : []),
    ...(can.unlabel ? [{ label: "Not mine", description: `takes the ${HUMAN_TASK} label off ${ref}: back to the backlog` }] : []),
  ];
}

export interface TaskSync {
  /** The open labelled issues with no card yet. */
  open: Issue[];
  /** Cards whose issue was edited: their words again. */
  update: Array<{ card: number; question: string; detail: string }>;
  /** Cards whose issue is not an open labelled one in the list: closed, unlabelled, or past the list's end. */
  gone: Card[];
}

/** What the open `task` cards (snoozed ones too) need, against the tracker's open issues. */
export function taskSync(issues: Issue[], cards: Card[], leftOn: (issue: string) => string[] = () => []): TaskSync {
  const tasks = new Map(issues.filter((i) => !i.closed && isHumanTask(i.labels)).map((i) => [i.id, i]));
  const carded = new Set(cards.map((c) => c.issue));
  const update: TaskSync["update"] = [];
  const gone: Card[] = [];
  for (const card of cards) {
    const issue = card.issue ? tasks.get(card.issue) : undefined;
    if (!issue) {
      gone.push(card);
      continue;
    }
    const text = taskText(issue, leftOn(issue.id));
    if (text.question !== card.question || text.detail !== card.detail) update.push({ card: card.id, ...text });
  }
  return { open: [...tasks.values()].filter((i) => !carded.has(i.id)), update, gone };
}
