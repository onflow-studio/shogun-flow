import type { StageKey } from "../pipeline.ts";

/** Stage identity is a hue, one per stage (DESIGN.md), the same values as the `--color-stage-*` tokens in `index.css`. */
export const STAGE_HUES: Record<StageKey, string> = {
  waiting: "#F5A97F",
  planning: "#C792EA",
  building: "#00E1FF",
  reviewing: "#8C9EFF",
  ready: "#EDE95C",
  merged: "#39FF9E",
  live: "#A6E22E",
};

/** A stage's hue, as the CSS token a page puts in `color`, `background` or `--hue`. */
export function stageHue(key: StageKey): string {
  return `var(--color-stage-${key})`;
}

/** The stage a page belongs to, whose hue its title and the edge under the header take; null for a page of no stage. */
export function pageStage(view: string): StageKey | null {
  return ({ plan: "planning", planning: "planning", development: "building", merge: "ready", done: "merged" } as Record<string, StageKey>)[view] ?? null;
}

/** The orb a stage with work in it shows next to its count: the way its role thinks (DESIGN.md, Run row). Null for a stage nobody works in. */
export const STAGE_ORB: Partial<Record<StageKey, "composing" | "working" | "searching">> = {
  planning: "composing",
  building: "working",
  reviewing: "searching",
};

/**
 * A machine bar: how full it is against its limit (`ratio`, 1 at the limit), as a width and a colour that stays
 * `--accent` up to half the limit and turns to `--warning` as it nears it.
 */
export function loadBar(ratio: number): { width: string; color: string } {
  const r = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const warn = Math.round(Math.min(1, Math.max(0, (r - 0.5) / 0.5)) * 100);
  return { width: `${Math.round(r * 100)}%`, color: `color-mix(in srgb, var(--color-warning) ${warn}%, var(--color-accent))` };
}
