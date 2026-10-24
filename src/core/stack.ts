// What a run is told about the project's app (pure): whether its shell can start the app and reach
// localhost, and what to do when the issue needs the running app.

/** Whether the project's local stack is open to runs, and the machine it would run on. */
export interface Stack {
  on: boolean;
  platform: NodeJS.Platform;
}

/** The line a builder ends with to leave a part of the issue to the owner (`FOLLOW-UP: <one sentence>`). */
export const FOLLOW_UP = "FOLLOW-UP:";

/** The heading in the pull request's description under which a builder leaves that part. */
export const FOLLOW_UP_HEADING = "## Follow-up for the owner";

/** What a session is told (`session`) or what triage reads on a card (`card`) about running the app. */
export function stackText(stack: Stack, who: "session" | "card"): string {
  if (who === "card") return "The project's local stack is off: a run cannot start the app or reach localhost, so a capture or a check against the running app is the owner's follow-up.";
  return `Your shell cannot start the app or reach localhost: this project has not opened its local stack to runs. When the issue needs the running app (a screenshot, a recording, a check in a browser), do everything else, then leave that part to the owner. Put it under \`${FOLLOW_UP_HEADING}\` in the pull request's description (what to capture or check, with what data, and where the result goes), and write one line \`${FOLLOW_UP} <one sentence>\` just before your last line. Never end \`BLOCKED\` on it, and never ask the owner for it.`;
}
