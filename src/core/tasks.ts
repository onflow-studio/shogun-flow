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

/** The card's words: the issue on the first line, what it is on the second; the issue's address, then its description. */
export function taskText(issue: Pick<Issue, "id" | "title" | "body" | "url">): { question: string; detail: string } {
  const question = `${issueRef(issue.id)} ${issue.title}\nis yours: an issue labelled ${HUMAN_TASK}, which no agent takes.`.slice(0, 600);
  const body = issue.body.trim();
  const cut = body.length > TASK_BODY_MAX ? `${body.slice(0, TASK_BODY_MAX)}…` : body;
  return { question, detail: cut ? `${issue.url}\n\n${cut}` : issue.url };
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
export function taskSync(issues: Issue[], cards: Card[]): TaskSync {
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
    const text = taskText(issue);
    if (text.question !== card.question || text.detail !== card.detail) update.push({ card: card.id, ...text });
  }
  return { open: [...tasks.values()].filter((i) => !carded.has(i.id)), update, gone };
}
