// The rail's project groups: which are open, kept in this browser as the owner left them.

const OPEN_KEY = "shogun.rail.open";

/** Each project's name in the rail: the repository without its owner, unless another project shares that name. */
export function railNames(projects: string[]): Map<string, string> {
  const repo = (p: string) => p.slice(p.indexOf("/") + 1);
  const seen = new Map<string, number>();
  for (const p of projects) seen.set(repo(p).toLowerCase(), (seen.get(repo(p).toLowerCase()) ?? 0) + 1);
  return new Map(projects.map((p) => [p, seen.get(repo(p).toLowerCase())! > 1 ? p : repo(p)]));
}

/** The open groups as stored: a JSON list of slugs. Anything else reads as none open. */
export function parseOpen(raw: string | null): string[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Opens a closed group and closes an open one, leaving the others as they are. */
export function toggleOpen(open: string[], project: string): string[] {
  return open.includes(project) ? open.filter((p) => p !== project) : [...open, project];
}

/** The project being looked at opens; the others stay as they were. */
export function openCurrent(open: string[], current: string | null): string[] {
  return !current || open.includes(current) ? open : [...open, current];
}

/**
 * The open groups when the rail appears: as kept in this browser, or none, with the project being looked
 * at open too. The rail appears again after every switch of project (the board shows loading meanwhile),
 * so this is where arriving at another project opens its group.
 */
export function restoreOpen(kept: string[] | null, current: string | null): string[] {
  return openCurrent(kept ?? [], current);
}

/** The open groups kept in this browser, or null when nothing was kept yet. */
export function readOpen(): string[] | null {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    return raw === null ? null : parseOpen(raw);
  } catch {
    return null;
  }
}

export function writeOpen(open: string[]): void {
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify(open));
  } catch {}
}

// The rail's width: dragged from its edge, kept in this browser for the whole board, not per project.

const WIDTH_KEY = "shogun.rail.width";
export const RAIL_DEFAULT = 200;
export const RAIL_MIN = 160;
export const RAIL_MAX = 360;
/** Dragged narrower than this, the rail folds to its icons. */
export const RAIL_SNAP = 120;
/** The icon-only rail's width, as on a narrow screen. */
export const RAIL_ICONS = 48;
/** What an arrow key moves the edge by. */
export const RAIL_STEP = 16;

/** The rail's width, or `icons` when folded to its icons. */
export type RailWidth = number | "icons";

/** Where the edge, dragged to `px`, leaves the rail: folded below the snap, otherwise held between the bounds. */
export function dragWidth(px: number): RailWidth {
  if (!Number.isFinite(px)) return RAIL_DEFAULT;
  return px < RAIL_SNAP ? "icons" : Math.round(Math.min(RAIL_MAX, Math.max(RAIL_MIN, px)));
}

/** The rail's width on screen, folded or not. */
export function railPx(w: RailWidth): number {
  return w === "icons" ? RAIL_ICONS : w;
}

/** An arrow key: the width by a step, folding past the narrowest and coming back out of the icons. */
export function stepWidth(w: RailWidth, dir: -1 | 1): RailWidth {
  if (w === "icons") return dir > 0 ? RAIL_MIN : "icons";
  if (dir < 0 && w <= RAIL_MIN) return "icons";
  return dragWidth(w + dir * RAIL_STEP);
}

/** The width as stored: a number, or `icons`. Anything else reads as the default. */
export function parseWidth(raw: string | null): RailWidth {
  if (raw === "icons") return "icons";
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= RAIL_MIN && n <= RAIL_MAX ? Math.round(n) : RAIL_DEFAULT;
}

export function readWidth(): RailWidth {
  try {
    return parseWidth(localStorage.getItem(WIDTH_KEY));
  } catch {
    return RAIL_DEFAULT;
  }
}

export function writeWidth(w: RailWidth): void {
  try {
    if (w === RAIL_DEFAULT) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(w));
  } catch {}
}

/**
 * Puts the width on the page: a variable every rail reads (`--rail-w`) and, when folded, `data-rail-icons`
 * on the root, which the `folded` variant answers to. Set straight on the root while dragging, so React
 * renders nothing on the way.
 */
export function applyWidth(w: RailWidth, root: HTMLElement = document.documentElement): void {
  root.style.setProperty("--rail-w", `${railPx(w)}px`);
  if (w === "icons") root.setAttribute("data-rail-icons", "");
  else root.removeAttribute("data-rail-icons");
}

// The order of the project groups: dragged by a group's row, or moved with Alt+arrows; the daemon keeps it.

/** How long a press holds before a group lifts to be dragged: a finger, or any pointer on the icon-only rail. */
export const LONG_PRESS_MS = 400;
/** How far a mouse moves a pressed group's row before it is a drag rather than a click. */
export const DRAG_PX = 4;

/** The list with `item` at `index`, the others in their order. */
export function moveTo(list: string[], item: string, index: number): string[] {
  const rest = list.filter((x) => x !== item);
  const at = Math.max(0, Math.min(rest.length, index));
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** The list with `item` one place up (-1) or down (1); null when it is at that end already. */
export function moveBy(list: string[], item: string, dir: -1 | 1): string[] | null {
  const i = list.indexOf(item);
  const to = i + dir;
  return i < 0 || to < 0 || to >= list.length ? null : moveTo(list, item, to);
}

/** Where a dragged group lands: after every other group whose middle is above the pointer. */
export function dropIndex(y: number, others: Array<{ top: number; height: number }>): number {
  return others.filter((r) => r.top + r.height / 2 < y).length;
}

/** What a screen reader hears once a group moved. */
export function movedText(name: string, order: string[], project: string): string {
  return `moved ${name} to ${order.indexOf(project) + 1} of ${order.length}`;
}
