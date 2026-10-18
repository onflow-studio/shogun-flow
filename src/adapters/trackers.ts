// The tracker and the code host a repository's config names. Pull requests are always on GitHub;
// issues come from GitHub Issues or from Linear.
import type { Config } from "../config.ts";
import type { CodeHost, Tracker } from "../core/types.ts";
import { secretStore, type Secrets } from "../secrets.ts";
import type { ExecResult } from "./exec.ts";
import { GithubCodeHost, GithubTracker } from "./github.ts";
import { LINEAR_API_KEY_ENV, LINEAR_STATES, LinearTracker } from "./linear.ts";

/** `run` runs gh; tests pass a fake. */
type GhRun = (args: string[], cwd: string) => Promise<ExecResult>;

export function makeCodeHost(repo: string, config: Config, run?: GhRun): CodeHost {
  return new GithubCodeHost(repo, () => config.tracker.holdLabel, run);
}

/**
 * Reads the config and the key each time it is asked, so a setting or a key changed on the board
 * applies at once. A missing key does not stop the project from being served: the tracker says so
 * when it is used, and the board is where the key gets set.
 */
export function makeTracker(repo: string, config: Config, secrets: Secrets = secretStore(), run?: GhRun): Tracker {
  const t = () => config.tracker;
  if (t().kind === "linear") {
    return new LinearTracker(() => secrets.get(LINEAR_API_KEY_ENV), () => ({
      team: t().team!,
      ready: t().readyState ? { state: t().readyState! } : { label: t().readyLabel },
      states: { working: t().workingState ?? LINEAR_STATES.working, review: t().reviewState ?? LINEAR_STATES.review },
      waiting: t().waitingState ? { state: t().waitingState! } : { label: t().waitingLabel },
      comments: t().comment,
      plan: t().planLabel,
      ...(t().planState ? { planState: t().planState } : {}),
      ...(t().plannedState ? { plannedState: t().plannedState } : {}),
      ...(t().needsInputState ? { needsInputState: t().needsInputState } : {}),
      next: t().nextState ? { state: t().nextState! } : { label: t().nextLabel },
      later: t().laterState ? { state: t().laterState! } : { label: t().laterLabel },
      wontDo: t().wontDoState ? { state: t().wontDoState! } : { label: t().wontDoLabel },
    }));
  }
  return new GithubTracker(repo, () => ({ ready: t().readyLabel, plan: t().planLabel, working: t().workingLabel, review: t().reviewLabel, waiting: t().waitingLabel, next: t().nextLabel, later: t().laterLabel, wontDo: t().wontDoLabel }), () => t().comment, run);
}
