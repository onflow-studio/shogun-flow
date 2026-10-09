// The Team page's feed: which runs show under the role chips, how a run's lines fold, and
// whether the feed is shown, kept in this browser.
import type { FeedItem, FeedRun } from "../team.ts";

const FEED_KEY = "shogun.team.feed";

/** The feed's runs of the picked roles; none picked is every role. */
export function filterFeed(feed: FeedRun[], picked: string[]): FeedRun[] {
  return picked.length ? feed.filter((f) => picked.includes(f.run.role)) : feed;
}

/** Picking a role chip again takes it off. */
export function togglePick(picked: string[], role: string): string[] {
  return picked.includes(role) ? picked.filter((r) => r !== role) : [...picked, role];
}

/** How many of a run's lines show before "N earlier updates" folds the rest. */
export const FEED_SHOWN = 3;

/** A run's lines: the newest shown, the rest folded until opened. */
export function foldItems<T>(items: T[], open: boolean, shown = FEED_SHOWN): { shown: T[]; folded: number } {
  return open || items.length <= shown ? { shown: items, folded: 0 } : { shown: items.slice(0, shown), folded: items.length - shown };
}

/** The color a line's kind takes: questions call for the owner, a merge is done, a review speaks in info, pull requests are the work. */
export function kindClass(kind: FeedItem["kind"]): string {
  if (kind === "asked") return "text-signal";
  if (kind === "merged") return "text-stage-merged";
  if (kind === "sent back") return "text-info";
  if (kind === "opened" || kind === "handed over" || kind === "passed") return "text-accent";
  return "text-muted";
}

/** Whether the feed is shown: yes until the owner hides it in this browser. */
export function readFeedShown(): boolean {
  try {
    return localStorage.getItem(FEED_KEY) !== "hidden";
  } catch {
    return true;
  }
}

export function writeFeedShown(shown: boolean): void {
  try {
    localStorage.setItem(FEED_KEY, shown ? "shown" : "hidden");
  } catch {}
}
