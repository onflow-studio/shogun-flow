// Each project's hue: picked once, when the project is first served, and kept with it in `~/.shogun/config.json`,
// so moving a project in the list or taking another off it recolours nothing.

/** How many hues the board has for projects (`HUES` in `web/ui.tsx`). */
export const HUE_COUNT = 8;

/** A hash of a project's slug: the hue it had before hues were kept, and the one it asks for first. */
export function slugHash(project: string): number {
  let h = 0;
  for (const ch of project) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** The hue a new project takes: the one it asks for when it is free, otherwise the first free one, otherwise the least used. */
export function freeHue(taken: number[], preferred: number, count = HUE_COUNT): number {
  const uses = Array.from({ length: count }, (_, i) => taken.filter((t) => t % count === i).length);
  const want = ((preferred % count) + count) % count;
  if (uses[want] === 0) return want;
  const least = Math.min(...uses);
  return uses.indexOf(least);
}
