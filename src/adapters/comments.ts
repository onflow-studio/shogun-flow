// An issue's comments as a session reads them (a Linear planner's prompt, `shogun-issue view`), one
// cut for every tracker: the last few, each with its author and day, oldest first.

/** What is given of an issue's comments: the last 20, at most 8000 characters. */
export const COMMENTS_MAX = 20;
export const COMMENTS_CHARS = 8000;

/** One comment as a tracker reads it: who wrote it (null when the tracker does not say), when (ISO), and its text. */
export interface IssueComment {
  author: string | null;
  createdAt: string;
  body: string;
}

/**
 * The comments oldest first: the last `COMMENTS_MAX`, each with its author and day, cut to
 * `COMMENTS_CHARS` from the oldest end; `(no comments)` without any.
 */
export function commentsText(comments: IssueComment[]): string {
  const all = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const kept = all.slice(-COMMENTS_MAX).map((c) => `${c.author ?? "someone"}, ${c.createdAt.slice(0, 10)}:\n${c.body.trim()}`);
  while (kept.length > 1 && kept.join("\n\n").length > COMMENTS_CHARS) kept.shift();
  if (!kept.length) return "(no comments)";
  const left = all.length - kept.length;
  const text = kept.join("\n\n");
  return `${left ? `(${left} older comment${left === 1 ? "" : "s"} left out)\n\n` : ""}${text.length > COMMENTS_CHARS ? `${text.slice(0, COMMENTS_CHARS)}…` : text}`;
}
