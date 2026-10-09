import type { StageKey } from "../pipeline.ts";

/** Stage identity is a hue, one per stage (DESIGN.md), the same values as the `--color-stage-*` tokens in `index.css`. */
export const STAGE_HUES: Record<StageKey, string> = {
  waiting: "#F5A97F",
  planning: "#C792EA",
  building: "#00E1FF",
  reviewing: "#8C9EFF",
  ready: "#EDE95C",
  merged: "#39FF9E",
};

/** A stage's hue, as the CSS token a page puts in `color`, `background` or `--hue`. */
export function stageHue(key: StageKey): string {
  return `var(--color-stage-${key})`;
}
