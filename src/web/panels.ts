// Resizable panels, remembered per browser: the menu and the projects column, a page's list beside its detail
// (the Inbox and the Human Inbox share one width), Home's feed column and the run panel. Each has
// a name, a range and a default; a width dragged from its edge is kept in this browser under the name,
// and nothing kept means the panel's own default (a CSS clamp, a fixed number) applies. The rail keeps
// its own width in `rail.ts`, since folding to icons is its alone. Pure: the hook and the edge are in `ui.tsx`.

export interface PanelBounds {
  min: number;
  max: number;
}

/** How far one key press (`[` `]`, the arrows) moves an edge. */
export const PANEL_STEP = 24;

const key = (name: string) => `shogun.panel.${name}`;

/** The width within the panel's bounds, whole pixels. */
export function clampWidth(w: number, b: PanelBounds): number {
  return Math.round(Math.min(b.max, Math.max(b.min, w)));
}

/** A kept width read back: a number inside the bounds, else null (nothing kept, or nothing usable). */
export function parsePanelWidth(raw: string | null, b: PanelBounds): number | null {
  if (raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= b.min && n <= b.max ? Math.round(n) : null;
}

/** The width one step on from `w` in `dir` (-1 narrower, 1 wider), from the default when nothing is kept. */
export function nudgeWidth(w: number | null, dir: -1 | 1, b: PanelBounds, fallback: number): number {
  return clampWidth((w ?? fallback) + dir * PANEL_STEP, b);
}

export function readPanelWidth(name: string, b: PanelBounds): number | null {
  try {
    return parsePanelWidth(localStorage.getItem(key(name)), b);
  } catch {
    return null;
  }
}

/** Keeps a width, or forgets it (null: back to the panel's default). */
export function writePanelWidth(name: string, w: number | null): void {
  try {
    if (w === null) localStorage.removeItem(key(name));
    else localStorage.setItem(key(name), String(w));
  } catch {}
}
