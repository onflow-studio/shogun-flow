// What a run's final message and screen say. The final message is the primary signal; the
// screen is read only for what an agent cannot report itself (a dialog it is held on).
import type { Choice } from "./types.ts";

export type Outcome = { kind: "ready"; pr: number } | { kind: "blocked"; reason: string } | { kind: "none" };

/** A builder ends on `READY PR <n>` or `BLOCKED: <reason>`; the last one in the message wins. */
export function classifyMessage(text: string): Outcome {
  const ready = [...text.matchAll(/^\W*READY PR\s*#?(\d+)/gm)].at(-1);
  const blocked = [...text.matchAll(/^\W*BLOCKED:\s*(.+)$/gm)].at(-1);
  if (blocked && (!ready || blocked.index > ready.index)) return { kind: "blocked", reason: blocked[1]!.trim() };
  if (ready) return { kind: "ready", pr: Number(ready[1]) };
  return { kind: "none" };
}

export function findPr(text: string): number | null {
  const m = [...text.matchAll(/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g)].at(-1);
  return m ? Number(m[1]) : null;
}

export function firstLine(text: string, max = 200): string {
  return (text.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, max);
}

/** The numbered list at the bottom of a screen, when the session is held on one (`❯ 1. Yes`). */
export function screenChoices(screen: string): Choice[] {
  const lines = screen.split("\n").map((l) => l.replace(/[│|]/g, " ").trimEnd());
  const choices: Choice[] = [];
  let sawCursor = false;
  for (let i = lines.length - 1; i >= 0 && lines.length - i <= 25; i--) {
    const m = lines[i]!.match(/^\s*(❯|>)?\s*(\d+)\.\s+(\S.*)$/);
    if (!m) {
      if (choices.length) break;
      continue;
    }
    if (m[1]) sawCursor = true;
    choices.unshift({ label: m[3]!.trim() });
    if (m[2] === "1") break;
  }
  return sawCursor && choices.length >= 2 ? choices : [];
}

/** The lines of a screen worth showing on a card. */
export function screenExcerpt(screen: string, lines = 18): string {
  return screen
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .slice(-lines)
    .join("\n");
}

export function slug(title: string, max = 40): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
}

export function branchFor(issue: number, title: string): string {
  const s = slug(title);
  return `shogun/${issue}${s ? `-${s}` : ""}`;
}
