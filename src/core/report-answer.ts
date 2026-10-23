import type { Choice } from "./types.ts";

/** What the owner can ask of a pull request handed over in a report card. */
export type ReportAction = "back" | "reread" | "merge";

/** A report card's choices (on a hand-over with a pull request); the run manager acts on them through `parseReportAnswer`, so the labels are what it understands. Each starts a run or merges, so the inbox asks a second press before it acts (`confirm`). */
export const REPORT_CHOICES: Choice[] = [
  { label: "send it back to a builder", description: "A builder works on the pull request's branch again", confirm: true },
  { label: "read it again", description: "The after-build roles read the pull request as it is now", confirm: true },
  { label: "merge once green", description: "Merges once it is up to date and its checks pass", confirm: true },
];

const BACK = /\bsend\s+(?:it|this|the\s+(?:pr|pull\s+request))\s+back\b|\bback\s+to\s+(?:a|the)\s+builder\b/i;
const REREAD = /\bre-?review\b|\bre-?read\b|\b(?:read|review|look\s+at|check)\s+(?:it|this|the\s+(?:pr|pull\s+request))\s+again\b/i;
// "merge" as an instruction, not as a word in a fix ("fix the merge conflict handling").
const MERGE = /(?:^|[.;,:!]\s*|\b(?:and|then|also|please)\s+)merge\b(?!\s+(?:conflicts?|commits?|queue|line|base|logic|strategy|method|button|order))|\bmerge\s+(?:it|this|the\s+(?:pr|pull\s+request))\b/i;
const NOT_MERGE = /\b(?:do\s*n['’]?t|do\s+not|never|not)\s+(?:yet\s+)?merge\b/i;
// Work asked of a builder, as an instruction at the start of a clause ("Add a test", "then fix the typo"), not a report of work done ("Fix is in abc1234").
const WORK = /(?:^|[.;,:!]\s*|\b(?:and|then|also|please|first)\s+)(?:fix|add|change|update|remove|rename|write|make|use|correct|handle|require|extend|rework|refactor|delete|drop|move|replace|cover|include|restore)\b(?!\s+(?:is|was|has|are|had|landed|pushed|done)\b)/i;

/**
 * What the owner's answer to a report card asks, in the order to do it: `send it back to a builder`
 * (the words are the builder's note), `read it again` (`re-review`), `merge once green`; words that
 * ask both a re-review and a merge do both, the re-review first. Words that also ask for work
 * ("add a test, then merge it") go back to a builder: merging or reading the pull request as it is
 * would drop the work. Words that match none are a builder's note too, so an answer never vanishes.
 */
export function parseReportAnswer(text: string): ReportAction[] {
  if (BACK.test(text)) return ["back"];
  const actions: ReportAction[] = [];
  if (REREAD.test(text)) actions.push("reread");
  if (MERGE.test(text) && !NOT_MERGE.test(text)) actions.push("merge");
  return actions.length && !WORK.test(text) ? actions : ["back"];
}
