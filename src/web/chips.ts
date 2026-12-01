// What every chip on the board means: one dictionary next to the chips' definitions, read by the popover a chip opens on hover, focus or a tap.
import type { Ending } from "../core/outcome.ts";
import type { LineState } from "../core/runs.ts";
import type { Verb } from "../inbox.ts";
import type { StageKey } from "../pipeline.ts";
import type { AuditIssue } from "../audit.ts";
import type { Move } from "../core/proposals.ts";
import { STAGE_MEANS } from "./define.ts";
import type { HelpSection } from "./help.ts";
import type { IssueState } from "./history.ts";
import type { Run } from "../core/types.ts";
import type { Verdict } from "../core/accounts.ts";
import type { NowStage } from "../whatsnext.ts";

/** A project's pulse, by name: the same strings `PULSES` in ProjectsStrip.tsx lists. */
type Pulse = "moving" | "working" | "questions" | "stalled" | "off" | "setting-up";

/** What a chip says about itself: its meaning in a sentence, what happens next (and whether the owner is needed), and the help section that says more. */
export interface ChipMeaning {
  means: string;
  next: string;
  help: HelpSection;
}

type Checks = "green" | "red" | "pending" | "none" | "unknown";
type Review = "ok" | "changes" | "none" | "reread" | "updated" | "changed";

/** Every kind of chip the board can render. */
export type ChipKind =
  | `checks:${Checks}`
  | `review:${Review}`
  | "conflicts:yes"
  | "conflicts:no"
  | "conflicts:unknown"
  | "files"
  | "hold-label"
  | "draft"
  | "held"
  | "doing"
  | "paused"
  | "revert"
  | "example"
  | "held-by-you"
  | "auto-merge"
  | "merged:auto"
  | "live"
  | "touches"
  | "tokens"
  | "trigger-label"
  | `line:${LineState}`
  | `ending:${Ending}`
  | `state:${IssueState}`
  | `verb:${Verb}`
  | `stage:${StageKey}`
  | `now:${NowStage}`
  | `status:${Run["status"]}`
  | `flag:${AuditIssue["flags"][number]}`
  | `audit:${Exclude<AuditIssue["state"], "open">}`
  | `proposal:${Move}`
  | `pulse:${Pulse}`
  | `verdict:${Verdict}`
  | `window:5h`
  | `window:7d`
  | "pace"
  | "score"
  | "weight"
  | "pinned"
  | "live-runs";

/** A line as a sentence: capitalised, with its full stop. */
const sentence = (line: string) => `${line[0]!.toUpperCase()}${line.slice(1)}.`;

const NOTHING = "Nothing to do: ";
const YOURS = "Your call: ";

export const CHIPS: Record<ChipKind, ChipMeaning> = {
  "checks:green": { means: "The pull request's checks all passed on the code host.", next: `${NOTHING}with a review and no conflicts it can merge.`, help: "merging-from-the-board" },
  "checks:red": { means: "At least one of the pull request's checks failed on the code host.", next: "Nothing merges it while it is red: a ci-fixer takes it when there is a free place, or fix it yourself.", help: "merging-from-the-board" },
  "checks:pending": { means: "The pull request's checks are still running on the code host. Auto-merge waits for them to pass.", next: `${NOTHING}it merges once they're green.`, help: "merging-from-the-board" },
  "checks:none": { means: "The code host reports no checks on this pull request, so nothing has tested it.", next: `${YOURS}read it closely before you merge; auto-merge never merges one without checks.`, help: "merging-from-the-board" },
  "checks:unknown": { means: "The code host did not say how the checks stand, for now.", next: `${NOTHING}shogun-flow asks again on its next look.`, help: "merging-from-the-board" },

  "review:ok": { means: "A reviewer read the pull request and passed it.", next: `${NOTHING}it merges once green, or on your click with auto-merge off.`, help: "roles" },
  "review:changes": { means: "A reviewer asked for changes; a builder makes them, once.", next: `${YOURS}wait for the builder, merge it anyway, or reply to the reviewer on the pull request.`, help: "roles" },
  "review:none": { means: "No reviewer has read this pull request.", next: `${YOURS}auto-merge never merges it unreviewed; your click on merge can.`, help: "roles" },
  "review:reread": { means: "An update to the base touched the files the reviewer read, so a reviewer reads it again before it merges.", next: `${NOTHING}the earlier verdict stands until the new one.`, help: "roles" },
  "review:updated": { means: "The base was merged into the branch after the review; the update did not touch what the reviewer read, so the review holds.", next: `${NOTHING}it merges once green.`, help: "roles" },
  "review:changed": { means: "The branch changed after the review in a way the reviewer did not read.", next: `${YOURS}read what changed before you merge.`, help: "roles" },

  "conflicts:yes": { means: "The branch conflicts with its base and cannot merge as it is.", next: `${NOTHING}a ci-fixer resolves it when there is a free place, then a reviewer reads it again.`, help: "merging-from-the-board" },
  "conflicts:no": { means: "The branch merges into its base without conflicts.", next: "Nothing to do.", help: "merging-from-the-board" },
  "conflicts:unknown": { means: "The code host has not worked out yet whether the branch conflicts with its base.", next: `${NOTHING}shogun-flow asks again on its next look.`, help: "merging-from-the-board" },

  files: { means: "How many files the pull request changes, as the code host counts them.", next: "Nothing to do: a measure of how much there is to read.", help: "merging-from-the-board" },
  "hold-label": { means: "The pull request carries the hold label: auto-merge leaves it to you.", next: `${YOURS}merge it on Merge, or take the label off to let auto-merge take it.`, help: "merging-from-the-board" },
  draft: { means: "The pull request is still a draft, which the code host will not merge.", next: `${NOTHING}shogun-flow marks it ready for review just before it merges it, and your merge button does too.`, help: "merging-from-the-board" },
  held: { means: "Auto-merge held this pull request back instead of merging it on its own, like one that changes the agents' own setup.", next: `${YOURS}read it, then merge it from here or on Merge.`, help: "merging-from-the-board" },
  doing: { means: "What shogun-flow is doing with the pull request right now, like bringing it up to date with its base.", next: `${NOTHING}it says when it is done.`, help: "merging-from-the-board" },
  paused: { means: "The run is paused on this card: its agent waits for your answer and does nothing meanwhile.", next: `${YOURS}answer it here; the run goes on at once.`, help: "the-board" },
  revert: { means: "This pull request undoes a merged one, made at your request.", next: `${YOURS}only your click merges a revert.`, help: "merging-from-the-board" },
  example: { means: "An example card, to show what one looks like. It is counted nowhere and its buttons send nothing.", next: "Nothing to do: close it when you've seen it.", help: "the-board" },
  "auto-merge": { means: "Auto-merge is on for this project: a pull request the reviewer passed, green and without conflicts, merges with no one in the loop.", next: `${YOURS}Settings, Roles turns it off.`, help: "merging-from-the-board" },
  "merged:auto": { means: "Auto-merge merged this pull request on its own, with no one in the loop: the reviewer passed it, it was green and without conflicts.", next: `${YOURS}revert it here if it should not have gone in.`, help: "merging-from-the-board" },
  live: { means: "The merge is live: the deploy workflow's run that carried it finished green on the base branch.", next: "Nothing to do.", help: "the-board" },
  touches: { means: "How often you stepped in on the runs behind this pull request: an answer or a reply to a card, a card dismissed, keys sent to a screen, or a stop.", next: `${NOTHING}fewer is better; it counts what a run could not do alone.`, help: "the-board" },
  tokens: { means: "The tokens every run that led to this pull request used: in is the uncached input, out the output; the cache is counted apart.", next: `${NOTHING}it tells what the pull request cost.`, help: "the-board" },
  "trigger-label": { means: "The label that queues an issue to build: an issue that carries it starts once there is a free place.", next: `${YOURS}put it on an issue that says when it is done.`, help: "the-board" },
  "held-by-you": { means: "Issues kept from starting by a label you put on them, like a skip label.", next: `${YOURS}take the label off when you want them to start; nothing happens until then.`, help: "the-board" },

  "line:merging": { means: "shogun-flow is merging this pull request now.", next: "Nothing to do.", help: "merging-from-the-board" },
  "line:updating": { means: "Its branch is being brought up to date with its base before it merges.", next: `${NOTHING}its checks run again, then it merges once green.`, help: "merging-from-the-board" },
  "line:checks": { means: "It is up to date and waits for its checks before it merges.", next: `${NOTHING}it merges once they're green.`, help: "merging-from-the-board" },
  "line:next": { means: "It is next in the merge line; pull requests merge one at a time.", next: `${NOTHING}it merges when the one before it is done.`, help: "merging-from-the-board" },
  "line:waiting": { means: "It waits for its place in the merge line.", next: `${NOTHING}the line moves one pull request at a time.`, help: "merging-from-the-board" },
  "line:conflict": { means: "Updating it with its base gave a conflict; a ci-fixer is at work on it.", next: `${NOTHING}a reviewer reads it again once the conflict is resolved.`, help: "merging-from-the-board" },
  "line:red": { means: "Its checks turned red; a ci-fixer is at work on it.", next: `${NOTHING}it comes back to the line once green.`, help: "merging-from-the-board" },
  "line:reread": { means: "An update touched what the reviewer read, so a reviewer reads it again.", next: `${NOTHING}it goes back in line once the reviewer passes it.`, help: "merging-from-the-board" },

  "ending:handed over": { means: "The run ended on a green pull request, handed over to you.", next: `${YOURS}merge it on Merge, unless auto-merge takes it.`, help: "what-it-does" },
  "ending:merged": { means: "The pull request this run worked on is merged.", next: "Nothing to do.", help: "what-it-does" },
  "ending:review ok": { means: "A reviewer passed the pull request.", next: `${NOTHING}it moves on to merge.`, help: "roles" },
  "ending:changes asked": { means: "A reviewer asked for changes; a builder takes them, once.", next: `${NOTHING}a builder starts on them when there is a free place.`, help: "roles" },
  "ending:to ci-fixer": { means: "The pull request was red on the builder's push; a ci-fixer took it at once.", next: `${NOTHING}a reviewer reads what the ci-fixer pushes.`, help: "roles" },
  "ending:blocked": { means: "The agent could not go on and said why; a card holds its reason.", next: `${YOURS}answer it in the inbox.`, help: "the-board" },
  "ending:failed": { means: "The run failed before it reached an outcome.", next: `${YOURS}retry it from its card, or leave it.`, help: "the-board" },
  "ending:stopped": { means: "The run was stopped before it ended on its own; its branch is kept.", next: "Nothing to do, unless you want it started again.", help: "the-board" },
  "ending:lost": { means: "The run's session died under it, without an outcome.", next: `${YOURS}retry it from its card, or leave it.`, help: "the-board" },

  "state:merged": { means: "The issue's pull request is merged.", next: "Nothing to do.", help: "what-it-does" },
  "state:with you": { means: "The issue ended on something handed to you: a pull request or a plan.", next: `${YOURS}merge it, or answer its card.`, help: "what-it-does" },
  "state:blocked": { means: "The issue's last run could not go on and said why.", next: `${YOURS}answer its card in the inbox.`, help: "the-board" },
  "state:failed": { means: "The issue's last run failed or was lost.", next: `${YOURS}retry it, or leave it.`, help: "the-board" },
  "state:stopped": { means: "The issue's last run was stopped.", next: "Nothing to do, unless you want it started again.", help: "the-board" },
  "state:at work": { means: "A run is at work on the issue now.", next: `${NOTHING}anything it needs from you lands in the inbox.`, help: "the-board" },

  "verb:ANSWER": { means: "An agent asks you something, and its run waits for the answer.", next: `${YOURS}pick a choice, or type an answer.`, help: "the-board" },
  "verb:ALLOW": { means: "With prompts on, a tool wants to run and waits for your permission.", next: `${YOURS}allow or deny it.`, help: "how-agents-may-act" },
  "verb:UNBLOCK": { means: "An agent cannot go on and says why.", next: `${YOURS}answer it, or acknowledge it.`, help: "the-board" },
  "verb:DECIDE": { means: "A planner wrote a plan, a ready issue is stuck on an issue nobody queued, or a run moved between accounts twice in an hour and hit its usage limit again, and waits for you to decide.", next: `${YOURS}build the plan or not yet; queue what the issue waits for, plan it first, skip the wait, or type what to wait for (a date, a page, a package version, an issue or pull request elsewhere) and shogun-flow probes it for you; on a run that moved too often, wait for the reset or stop it.`, help: "roles" },
  "verb:APPLY": { means: "HR proposes a change to the team only you can make, or a rule triage learnt from three answers of yours.", next: `${YOURS}apply it or dismiss it; for a rule, make it one, not this one, or ask me each time.`, help: "roles" },
  "verb:MERGE": { means: "A pull request is handed over to you to merge.", next: `${YOURS}merge it, or reply to the reviewer.`, help: "merging-from-the-board" },
  "verb:RETRY": { means: "A run failed or was lost.", next: `${YOURS}retry it, or leave it.`, help: "the-board" },
  "verb:DO": { means: "An open issue labelled human task: yours to do, never an agent's.", next: `${YOURS}do it, then Done closes it in the tracker; Not mine takes the label off, back to the backlog.`, help: "the-board" },

  "stage:waiting": { means: sentence(STAGE_MEANS.waiting), next: `${NOTHING}they start when a place is free and nothing blocks them.`, help: "what-it-does" },
  "stage:planning": { means: sentence(STAGE_MEANS.planning), next: "A plan that is ready waits for you in the inbox.", help: "what-it-does" },
  "stage:building": { means: sentence(STAGE_MEANS.building), next: `${NOTHING}anything they need from you lands in the inbox.`, help: "what-it-does" },
  "stage:reviewing": { means: sentence(STAGE_MEANS.reviewing), next: `${NOTHING}a passed one moves to ready to merge.`, help: "roles" },
  "stage:ready": { means: sentence(STAGE_MEANS.ready), next: `${YOURS}merge them on Merge, unless auto-merge takes them.`, help: "merging-from-the-board" },
  "stage:merged": { means: sentence(STAGE_MEANS.merged), next: "Nothing to do.", help: "the-board" },
  "stage:live": { means: sentence(STAGE_MEANS.live), next: "Nothing to do.", help: "the-board" },

  // What's next's "now" block: where a live run is, in the pipeline's words.
  "now:planning": { means: "A planner is writing the issue up.", next: "Its plan waits for you in the inbox when it is ready.", help: "roles" },
  "now:building": { means: "A builder is at work on the issue in its worktree.", next: `${NOTHING}anything it needs from you lands in the inbox.`, help: "what-it-does" },
  "now:reviewing": { means: "A reviewer is reading the issue's pull request.", next: `${NOTHING}a passed one moves to ready to merge.`, help: "roles" },
  "now:checks": { means: "The pull request is open and its checks are running.", next: `${NOTHING}green goes to review, red to a ci-fixer.`, help: "the-board" },
  "now:fixing": { means: "A ci-fixer is at work on the pull request's red checks.", next: `${NOTHING}a reviewer reads what it pushes.`, help: "roles" },
  "now:line": { means: "The pull request passed review and waits in the merge line, which merges one at a time.", next: `${NOTHING}it merges when its turn comes and it is green.`, help: "merging-from-the-board" },

  "status:starting": { means: "The run's session is starting in its worktree.", next: `${NOTHING}it gets to work in a moment.`, help: "the-board" },
  "status:working": { means: "The agent is at work on the issue.", next: `${NOTHING}anything it needs from you lands in the inbox.`, help: "the-board" },
  "status:checking": { means: "The run opened its pull request and waits for its checks.", next: `${NOTHING}red checks send it back to fix them.`, help: "the-board" },
  "status:waiting": { means: "The run is paused on a card: its agent waits for you.", next: `${YOURS}answer its card in the inbox.`, help: "the-board" },
  "status:idle": { means: "The session went quiet without an outcome.", next: `${YOURS}tell it what to do from its card, or stop it.`, help: "the-board" },
  "status:done": { means: "The run ended on an outcome.", next: "Nothing to do.", help: "the-board" },
  "status:stopped": { means: "The run was stopped; its branch is kept.", next: "Nothing to do.", help: "the-board" },
  "status:failed": { means: "The run failed before it reached an outcome.", next: `${YOURS}retry it from its card, or leave it.`, help: "the-board" },

  "flag:no-done-when": { means: "The issue does not say when it is done, so an agent has to guess.", next: `${YOURS}add a \"done when\" before it is queued.`, help: "what-it-does" },
  "flag:large": { means: "The issue looks large for one run.", next: `${YOURS}split it, or queue it to plan first.`, help: "what-it-does" },
  "flag:parent": { means: "The issue has sub-issues; it waits until they are closed.", next: `${NOTHING}queue its sub-issues instead.`, help: "what-it-does" },
  "audit:ready": { means: "The issue carries the ready label: a builder starts on it when there is a free place.", next: `${NOTHING}it starts on its own.`, help: "what-it-does" },
  "audit:plan": { means: "The issue is queued to plan: a planner writes it up first.", next: `${NOTHING}a card asks you to build the plan.`, help: "what-it-does" },
  "proposal:build": { means: "The product manager proposes to queue the issue to build now.", next: `${YOURS}accept or reject it on What's next; it waits for your click.`, help: "the-board" },
  "proposal:plan": { means: "The product manager proposes to queue the issue to plan: a planner writes it up first.", next: `${YOURS}accept or reject it on What's next; it waits for your click.`, help: "the-board" },
  "proposal:next": { means: "The product manager proposes to put the issue on the next list, at a rank.", next: `${YOURS}accept or reject it on What's next; left two hours, it is accepted on its own.`, help: "the-board" },
  "proposal:later": { means: "The product manager proposes to leave the issue for a later batch.", next: `${YOURS}accept or reject it on What's next; left two hours, it is accepted on its own.`, help: "the-board" },
  "proposal:wont-do": { means: "The product manager proposes not to do the issue.", next: `${YOURS}accept or reject it on What's next; it waits for your click.`, help: "the-board" },
  "proposal:done": { means: "The product manager proposes to close the issue as done: the work is already there.", next: `${YOURS}accept or reject it on What's next; it waits for your click.`, help: "the-board" },
  "proposal:human": { means: "The product manager proposes the issue as your own task: no agent can do it (a real device, an account, a decision).", next: `${YOURS}accept or reject it on What's next; accepted, it is a task in the Human Inbox.`, help: "the-board" },
  "proposal:duplicate": { means: "The product manager proposes to close the issue as a duplicate of another.", next: `${YOURS}accept or reject it on What's next; it waits for your click.`, help: "the-board" },
  "proposal:split": { means: "The product manager proposes to split the issue into smaller ones, named with it.", next: `${YOURS}accept or reject it on What's next; accepted, the pieces are a comment for you to file.`, help: "the-board" },
  "proposal:file": { means: "The product manager proposes a new issue, written out with a title, the what and why and a done-when line.", next: `${YOURS}accept or reject it on What's next; accepted, it is filed on the tracker as written, and queued to build when the proposal says so. It waits for your click.`, help: "the-board" },
  "audit:next": { means: "The issue is on the next list: the pull queues it when the queue runs short, in the order you rank it on Planning.", next: `${NOTHING}with pull on, it joins the queue on its own.`, help: "what-it-does" },
  "audit:working": { means: "A run is at work on the issue.", next: `${NOTHING}anything it needs from you lands in the inbox.`, help: "the-board" },
  "audit:review": { means: "The issue's pull request is handed over to you.", next: `${YOURS}merge it on Merge.`, help: "merging-from-the-board" },
  "audit:skipped": { means: "A skip label keeps the issue from starting at all.", next: `${YOURS}take the label off to let it be queued.`, help: "the-board" },
  "pulse:moving": { means: "The project moves: something worked in the last 30 minutes and nothing waits on you.", next: "Nothing to do.", help: "several-repositories" },
  "pulse:working": { means: "Agents are at work in the project right now; the number is how many.", next: "Nothing to do: Home shows what each one is doing.", help: "several-repositories" },
  "pulse:questions": { means: "The project has cards open for you; the number is how many.", next: `${YOURS}answer them in the inbox.`, help: "several-repositories" },
  "pulse:stalled": { means: "The project stopped: nothing worked in the last 30 minutes, or something holds it.", next: "Home names the reason under the project.", help: "several-repositories" },
  "pulse:off": { means: "The project is off: nothing new starts there.", next: `${YOURS}go live from its header switch.`, help: "several-repositories" },
  "pulse:setting-up": { means: "The project was added but not started yet.", next: `${YOURS}finish its setup.`, help: "several-repositories" },

  "verdict:ok": { means: "The account is open: a new run of its agent may take it, and the one with the lowest score does.", next: "Nothing to do.", help: "several-repositories" },
  "verdict:spend": { means: "Bedrock credit would expire unused at its current pace, so new runs spend it first.", next: "Nothing to do.", help: "several-repositories" },
  "verdict:pacing": { means: "The account is spending its week faster than an even pace, so it is the last resort: a new run takes it only when no account is ok.", next: `${NOTHING}it is ok again once the week catches up, or at the weekly reset.`, help: "several-repositories" },
  "verdict:full": { means: "The account's five-hour window would be near its limit two hours into a new run, or its week is near the limit already, so no new run takes it.", next: `${NOTHING}runs on it go on; it opens again at its reset.`, help: "several-repositories" },
  "verdict:busy": { means: "The account has as many live runs as its weight allows, so no new run takes it until one ends.", next: `${YOURS}raise its weight to let it take more at once; nothing has stalled.`, help: "several-repositories" },
  "verdict:held": { means: "The account hit its usage limit: nothing starts on it, and a run that was on it moved to another account, until the time shown.", next: `${NOTHING}it opens again at its reset; the status line says when.`, help: "several-repositories" },
  "window:5h": { means: "The five-hour window: how much of it the account has used, read from the agent's own words after each turn, and when it resets.", next: `${NOTHING}the daemon projects where it will be two hours into a new run before picking the account.`, help: "several-repositories" },
  "window:7d": { means: "The weekly window: how much of it the account has used, and when it resets.", next: `${NOTHING}an account spending its week ahead of pace is the last one picked.`, help: "several-repositories" },
  pace: { means: "How far the weekly window is ahead of or behind an even spend: at mid-week an even account is at 50%.", next: `${NOTHING}ahead by more than the pacing threshold makes the account the last resort.`, help: "several-repositories" },
  score: { means: "The number the pick ranks accounts by: the five-hour % projected two hours into a new run, or the week's % plus how far it is ahead of pace, whichever is higher, plus ten points per live run. Lowest wins.", next: `${NOTHING}the run's start event says which account it took and why.`, help: "several-repositories" },
  weight: { means: "How many live runs the account takes at once, in units of the pool's cap: ×2 takes twice as many before it reads as busy.", next: `${YOURS}change it here; it saves to the machine's config.`, help: "several-repositories" },
  pinned: { means: "Pinned: every run of its agent takes this account while it is ok; the others are taken only when it is not.", next: `${YOURS}unpin it to let the pool pick by score again.`, help: "several-repositories" },
  "live-runs": { means: "The runs on the account right now, each with its tier, over every project on this machine.", next: `${NOTHING}each one adds ten points to the account's score while it runs.`, help: "several-repositories" },
};

/** The checks' chip kind; null when the code host did not say. */
export const checksKind = (checks: string | null): ChipKind => (checks && `checks:${checks}` in CHIPS ? (`checks:${checks}` as ChipKind) : "checks:unknown");

/** The review's chip kind, by what its label says: re-read, changes asked, none, updated or changed since, or passed. */
export function reviewKind(review: { verdict: "ok" | "changes" | "none"; reread?: boolean; updated?: string | null; changed?: string | null }): ChipKind {
  if (review.reread) return "review:reread";
  if (review.verdict === "changes") return "review:changes";
  if (review.verdict === "none") return "review:none";
  if (review.updated) return "review:updated";
  if (review.changed) return "review:changed";
  return "review:ok";
}

/** The conflicts' chip kind. */
export const conflictsKind = (mergeable: boolean | null): ChipKind => (mergeable === false ? "conflicts:yes" : mergeable ? "conflicts:no" : "conflicts:unknown");

/** The facts behind a review chip: what the reviewer said, and what changed since. */
export function reviewFacts(review: { reason: string | null; updated?: string | null; changed?: string | null }): string[] {
  return [review.reason && `the reviewer: ${review.reason}`, review.updated && `updated to ${review.updated} since the review`, review.changed && `since the review: ${review.changed}`].filter((s): s is string => !!s);
}
