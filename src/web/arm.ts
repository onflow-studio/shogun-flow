// A choice that acts only on a second press (`Choice.confirm`: the report card's, which start a run or merge).
// The first press, by its letter or its button, arms it; the same press again acts; another choice, another
// item or "not yet" disarms it. The merge button keeps its own arm (`m`). Pure: the inbox pages hold the state.

import type { Choice } from "../core/types.ts";

/** What pressing choice `i` does while `armed` is the armed choice (or null): post the answer now, or arm it first. */
export function pressChoice(armed: number | null, choices: Choice[], i: number): { act: boolean; armed: number | null } {
  if (!choices[i]?.confirm || armed === i) return { act: true, armed: null };
  return { act: false, armed: i };
}
