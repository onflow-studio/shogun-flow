// What each of the board's numbers means, in one line: shown on hover, and once under Done's heading.
import type { StageKey } from "../pipeline.ts";

/** What counts as a touch: the owner's events in `TOUCH` (db.ts), a report closed by shogun-flow left out. */
export const TOUCH = "a touch is a time you stepped in on a run: an answer or a reply to a card, a card dismissed, keys sent to its screen, or a stop";

/** The tokens' "in" is what the agent's transcript counts as input, without the cache. */
export const TOKENS = "in = uncached input · cache read and written shown apart";

/** A role's success on Team: `done / finished` in team.ts. */
export const SUCCESS = "runs that ended on a pull request, a review verdict or a plan, out of the runs that ended";

/** A role's runs on Team: every run of it, live ones too. */
export const RUNS = "every run of this role, live ones too; click for the ended ones on History";

export const TOUCHES_PER_RUN = "your touches per run of this role";

/** What each stage counts, on Home's strip and the overview's. */
export const STAGE_MEANS: Record<StageKey, string> = {
  waiting: "issues queued that no agent has started",
  planning: "issues being planned, and plans waiting for your build it",
  building: "runs at work on an issue",
  reviewing: "runs reviewing a pull request or fixing its checks",
  ready: "pull requests handed over to you to merge",
  merged: "pull requests merged in the last 7 days, and while deploys are followed only those not live yet",
  live: "merged pull requests whose deploy went live in the last 7 days",
};
