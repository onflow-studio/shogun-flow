// A resumed talk's history (pure, no node imports: the board reads it too, and the rest of `jarvis.ts` pulls node in).

/** What a resumed talk starts with, in place of the salute. */
export const RESUME_GREETING = "Where were we?";

/** A transcript line the history is made of. */
export interface TalkLine {
  who: "you" | "jarvis";
  text: string;
}
/** The history a resumed talk is told is at most this many lines, the latest. */
export const HISTORY_LINES = 40;

/** The talk so far, for a resumed talk's `{{history}}`: the latest lines, oldest first. */
export function historyText(lines: TalkLine[]): string {
  const last = lines.slice(-HISTORY_LINES);
  if (!last.length) return "Nothing yet: this is a new conversation.";
  return ["The owner paused the conversation and came back. Pick up where it left off; do not greet again.", "", ...last.map((l) => `${l.who === "you" ? "Owner" : "You"}: ${l.text}`)].join("\n");
}
