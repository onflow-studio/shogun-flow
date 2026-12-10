// The pull requests nobody watches (pure): an open pull request of a run's branch whose issue is
// closed, with no live run and no open card on it, would stay open and silent. The project says so
// once, on one card listing them; nothing closes one on its own.
import { issueRef } from "./outcome.ts";

/** One such pull request. */
export interface LeftPr {
  pr: number;
  url: string;
  issue: string;
  title: string;
  /** Whether it no longer merges into its base; null while the code host does not know. */
  mergeable: boolean | null;
}

/** What a run's pull request needs to be told left: its issue closed, and nothing of shogun-flow's on it. */
export interface LeftInput {
  /** The pull request is open on the code host. */
  open: boolean;
  /** Its branch is one a run made (`RUN_BRANCH`). */
  runBranch: boolean;
  /** The tracker confirmed its issue closed. */
  issueClosed: boolean;
  /** A run is live on the pull request or its issue. */
  live: boolean;
  /** A card is open on a run of the pull request or of its issue (pending, held, queued or snoozed too). */
  card: boolean;
}

/** Whether nobody watches the pull request: open on a run's branch, its issue closed, no live run and no open card. */
export function isLeft(i: LeftInput): boolean {
  return i.open && i.runBranch && i.issueClosed && !i.live && !i.card;
}

/**
 * The project's one card for them, lowest first: the first line is its title, the second what it says,
 * and the detail names each with its issue and address. It has no choices: closing or reopening is the owner's.
 */
export function leftPrsCardText(left: LeftPr[]): { question: string; detail: string } {
  const prs = [...left].sort((a, b) => a.pr - b.pr);
  const many = prs.length > 1;
  const list = prs.map((p) => `#${p.pr}`).join(", ");
  return {
    question: `Pull request${many ? "s" : ""} ${list} ${many ? "are" : "is"} open on ${many ? "closed issues" : "a closed issue"}\nNo run and no card covers ${many ? "them" : "it"}, so nothing here will merge, fix or close ${many ? "them" : "it"}. Close ${many ? "each" : "it"} on the code host, or open its issue again to have it picked up.`.slice(0, 600),
    detail: prs.map((p) => `pull request #${p.pr} (${issueRef(p.issue)} ${p.title}, closed)${p.mergeable === false ? ": conflicts with its base" : ""}\n${p.url}`).join("\n\n"),
  };
}
