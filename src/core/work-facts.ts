// What the daemon gathers for a session that reads a card (triage, the CTO) before it starts, so
// the facts are in the prompt whatever the session's own reads come to: where the pull request's
// head is and when it was made, the commits since the review the card is about, the failing checks
// by name, the last comments, and what checkout the session stands in. Pure: the run manager reads
// the code host and the workspace, this turns what they said into the lines of `{{checks}}`.
import { span } from "./clock.ts";
import type { PrComment, PrCommit, PrState } from "./types.ts";

/** The commits listed after a review, at most. */
export const COMMITS_SHOWN = 10;
/** The comments read and shown, at most. */
export const COMMENTS_SHOWN = 3;
/** A comment's text in the prompt, at most. */
const COMMENT_MAX = 400;

/** The review a card is about: who read the pull request, at which commit, from when. */
export interface ReviewRead {
  role: string;
  /** The commit it read; null when that was not kept. */
  head: string | null;
  /** When it started reading. */
  startedAt: number;
}

/** Where the session reads the code. */
export type Checkout =
  | { kind: "run" }
  | { kind: "reading"; at: string | null; wanted: boolean; of: string }
  | { kind: "none" };

const short = (sha: string) => sha.slice(0, 9);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const when = (at: number | null) => (at === null ? "time unknown" : new Date(at).toISOString().slice(0, 16).replace("T", " "));

/**
 * The commits a pull request got after a review read it: those listed after the commit it read, or,
 * when that commit is not in the list (not kept, or rewritten away), those made after it started.
 * Null when the code host listed no commits: nothing can be said.
 */
export function commitsSince(commits: PrCommit[] | undefined, review: ReviewRead): PrCommit[] | null {
  if (!commits) return null;
  const at = review.head ? commits.findLastIndex((c) => c.sha === review.head) : -1;
  if (at >= 0) return commits.slice(at + 1);
  return commits.filter((c) => c.at !== null && c.at > review.startedAt);
}

/** `{{checks}}`' lines on the review the card is about: what was read, and every commit since, which the verdict never saw. */
export function sinceReviewText(pr: PrState, review: ReviewRead | null): string[] {
  if (!review) return [];
  const since = commitsSince(pr.commits, review);
  const read = review.head ? `the ${review.role} read ${short(review.head)}` : `the ${review.role} started reading at ${when(review.startedAt)}`;
  if (since === null) return [`${read}; the commits since are not listed: compare with the head above`];
  if (!since.length) return [`${read}, the current head: 0 commits since the ${review.role}'s verdict`];
  const shown = since.slice(-COMMITS_SHOWN);
  return [
    `${since.length} ${since.length === 1 ? "commit" : "commits"} since the ${review.role}'s verdict (${read}): what it asked for may be done already. Read ${since.length === 1 ? "it" : "them"} before deciding; when ${since.length === 1 ? "it answers" : "they answer"} the findings, the card's "read it again" is the answer, not another builder.`,
    ...(since.length > shown.length ? [`- … ${since.length - shown.length} earlier`] : []),
    ...shown.map((c) => `- ${short(c.sha)} ${when(c.at)} ${oneLine(c.subject).slice(0, 120)}`),
  ];
}

/** The line saying where the session stands, so it knows what its `git log` and its files show. */
export function checkoutText(checkout: Checkout, pr: Pick<PrState, "head" | "number"> | null): string {
  if (checkout.kind === "run") return "your checkout: the run's own worktree, as the run left it";
  if (checkout.kind === "none") return "your checkout: none, an empty folder. The code is not here: read it through gh (`gh pr diff`, `gh api` GETs), each command alone on its line";
  const at = checkout.at ? short(checkout.at) : "an unknown commit";
  if (pr && checkout.at && checkout.at !== pr.head) return `your checkout: read-only, of ${checkout.of} at ${at}, which is NOT pull request #${pr.number}'s head (${short(pr.head)} could not be fetched): read the newer commits with \`gh pr diff ${pr.number}\``;
  return `your checkout: read-only, of ${checkout.of} at ${at}${checkout.wanted ? "" : " (what was asked for could not be fetched)"}; nothing is installed in it`;
}

/**
 * The gathered facts under `checksText`'s lines: the head and when it was made, the failing checks
 * by name, the review the card is about against the commits since, the last comments, the checkout.
 */
export function workText(o: { pr: PrState | null; review: ReviewRead | null; comments: PrComment[] | null; checkout: Checkout; now: number; baseFailing?: string[] }): string {
  const lines: string[] = [];
  const { pr } = o;
  if (pr) {
    if (pr.headAt != null) lines.push(`its head ${short(pr.head)} was made ${when(pr.headAt)} UTC, ${span(Math.max(0, o.now - pr.headAt))} ago`);
    if (pr.failed?.length) lines.push(`failing checks: ${pr.failed.join(", ")}`);
    lines.push(...sinceReviewText(pr, o.review));
    if (o.comments?.length) lines.push("its last comments, oldest first:", ...o.comments.slice(-COMMENTS_SHOWN).map((c) => `- ${c.by}, ${when(c.at)}: ${oneLine(c.text).slice(0, COMMENT_MAX)}`));
  }
  if (o.baseFailing?.length) lines.push(`the base branch's failing checks, as shogun-flow last read them: ${o.baseFailing.join(", ")}`);
  lines.push(checkoutText(o.checkout, pr));
  return lines.join("\n");
}

/**
 * Why a decision made on the pull request as it was shown no longer stands, or null: its head moved
 * while the session read. One that merged or closed meanwhile is the answer's own to find moot.
 */
export function headMoved(shown: Pick<PrState, "number" | "head"> | null, now: Pick<PrState, "head" | "state"> | null): string | null {
  if (!shown || !now || now.state !== "open" || now.head === shown.head) return null;
  return `pull request #${shown.number} moved from ${short(shown.head)} to ${short(now.head)} while the CTO read it: its decision rests on a commit that is no longer the head`;
}
