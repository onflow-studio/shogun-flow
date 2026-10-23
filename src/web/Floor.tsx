import { type BoardCard, type ProjectRow } from "./api.ts";

/** A project's pulse: the dot's hue and whether it breathes, from its own sentence and state. */
export function pulseOf(row: Pick<ProjectRow, "started" | "mode" | "runs" | "pulse">): { hue: string; ring: boolean; live: boolean; label: string } {
  if (!row.started) return { hue: "var(--color-warning)", ring: true, live: false, label: "setting up" };
  const s = row.pulse.sentence.kind;
  if (s === "questions") return { hue: "var(--color-signal)", ring: false, live: true, label: "questions for you" };
  if (s === "stalled") return { hue: "var(--color-warning)", ring: false, live: false, label: "stalled" };
  if (row.mode !== "live") return { hue: "var(--color-warning)", ring: true, live: false, label: "off" };
  return { hue: "var(--color-accent)", ring: false, live: row.runs > 0, label: "moving" };
}

/** The address that opens a card in the Inbox. */
export const cardLink = (card: Pick<BoardCard, "id">) => `#/inbox/${card.id}`;
