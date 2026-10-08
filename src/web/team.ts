// The Team page's feed: which runs show under the role chips, what each update is called, and
// whether the feed is shown, kept in this browser.
import type { FeedRun } from "../team.ts";

const FEED_KEY = "shogun.team.feed";

/** The feed's runs of the picked roles; none picked is every role. */
export function filterFeed(feed: FeedRun[], picked: string[]): FeedRun[] {
  return picked.length ? feed.filter((f) => picked.includes(f.run.role)) : feed;
}

/** Picking a role chip again takes it off. */
export function togglePick(picked: string[], role: string): string[] {
  return picked.includes(role) ? picked.filter((r) => r !== role) : [...picked, role];
}

/** What an update is, in the feed's words. */
export function updateKind(type: string): string {
  return ({ tool: "tool", note: "note", prompt: "prompt", card: "question", answer: "answer", reply: "reply", pr: "pull request", "turn.end": "said", "pr.merged": "merged", "pr.red": "red", "pr.green": "green", status: "status" } as Record<string, string>)[type] ?? type;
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
