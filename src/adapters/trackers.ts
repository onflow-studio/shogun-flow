// The tracker and the code host a repository's config names. Pull requests are always on GitHub;
// issues come from GitHub Issues or from Linear.
import type { Config } from "../config.ts";
import type { CodeHost, Tracker } from "../core/types.ts";
import { GithubCodeHost, GithubTracker } from "./github.ts";
import { LINEAR_API_KEY_ENV, LINEAR_STATES, LinearTracker } from "./linear.ts";

export function makeCodeHost(repo: string, config: Config): CodeHost {
  return new GithubCodeHost(repo, () => config.tracker.holdLabel);
}

/** Reads the config each time it is asked, so a setting changed on the board applies at once. */
export function makeTracker(repo: string, config: Config, env: NodeJS.ProcessEnv = process.env): Tracker {
  const t = () => config.tracker;
  if (t().kind === "linear") {
    const key = env[LINEAR_API_KEY_ENV];
    if (!key) throw new Error(`${LINEAR_API_KEY_ENV} is not set: create a personal API key in Linear and export it`);
    return new LinearTracker(key, () => ({
      team: t().team!,
      ready: t().readyState ? { state: t().readyState! } : { label: t().readyLabel },
      states: { working: t().workingState ?? LINEAR_STATES.working, review: t().reviewState ?? LINEAR_STATES.review },
      comments: t().comment,
    }));
  }
  return new GithubTracker(repo, () => ({ ready: t().readyLabel, plan: t().planLabel, working: t().workingLabel, review: t().reviewLabel }), () => t().comment);
}
