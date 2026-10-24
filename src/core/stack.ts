// What a run is told about the project's app (pure): whether its shell can start the app and reach
// localhost, and what to do when the issue needs the running app.

/** Whether the project's local stack is open to the run, the machine it would run on, and the run's own ports (`42010-42019`) when it is. */
export interface Stack {
  on: boolean;
  platform: NodeJS.Platform;
  ports?: string;
}

/** The line a builder ends with to leave a part of the issue to the owner (`FOLLOW-UP: <one sentence>`). */
export const FOLLOW_UP = "FOLLOW-UP:";

/** The heading in the pull request's description under which a builder leaves that part. */
export const FOLLOW_UP_HEADING = "## Follow-up for the owner";

/** What a session is told (`session`) or what triage reads on a card (`card`) about running the app. */
export function stackText(stack: Stack, who: "session" | "card"): string {
  if (stack.on) {
    if (who === "card") return "The project's local stack is open: the run can start the app on its own ports, so a missing capture is the run's to make.";
    const ports = stack.ports ? `${stack.ports}; ` : "";
    const open = `This project's local stack is open to you: your shell may start the app on the ports in SHOGUN_PORTS (${ports}PORT holds the first) and reach it on this machine. The owner keeps the project's Docker services up on their usual ports. Docker itself is closed to you, so never start, stop or reset those services. Capture what the issue needs against the app, and stop every server you started before your last message.`;
    return stack.platform === "linux" ? `${open} On this machine each shell command has its own network: start the app and capture it in one command. The owner's services are out of reach.` : open;
  }
  if (who === "card") return "The project's local stack is off: a run cannot start the app or reach localhost, so a capture or a check against the running app is the owner's follow-up.";
  return `Your shell cannot start the app or reach localhost: this project has not opened its local stack to runs. When the issue needs the running app (a screenshot, a recording, a check in a browser), do everything else, then leave that part to the owner. Put it under \`${FOLLOW_UP_HEADING}\` in the pull request's description (what to capture or check, with what data, and where the result goes), and write one line \`${FOLLOW_UP} <one sentence>\` just before your last line. Never end \`BLOCKED\` on it, and never ask the owner for it.`;
}
