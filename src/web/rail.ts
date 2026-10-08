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
