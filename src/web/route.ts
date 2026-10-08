// The board's addresses: `#/<view>/<id>`, or `#/p/<owner>/<name>/<view>/<id>` for a project's own pages.

export const VIEW_KEYS = ["overview", "home", "inbox", "planning", "development", "merge", "done", "history", "team", "settings", "setup", "add"] as const;
export type View = (typeof VIEW_KEYS)[number];

/** Pages that moved: an old address lands on its new page. */
const MOVED: Record<string, View> = { issues: "planning", runs: "development", roles: "team" };

export interface Route {
  project: string | null;
  /** Null for an unknown page or none: the board's first page. */
  view: View | null;
  id: string | null;
  /** The address to show instead, when the page moved; null otherwise. */
  moved: string | null;
}

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map((x) => decodeURIComponent(x));
  const scoped = parts[0] === "p" && parts.length >= 3;
  const [name, rawId] = scoped ? parts.slice(3) : parts;
  const project = scoped ? `${parts[1]}/${parts[2]}` : null;
  const id = rawId || null;
  const to = MOVED[name ?? ""];
  if (to) {
    const rest = [to, ...(id ? [id] : [])].map(encodeURIComponent).join("/");
    return { project, view: to, id, moved: project ? `#/p/${project}/${rest}` : `#/${rest}` };
  }
  const view = (VIEW_KEYS as readonly string[]).includes(name ?? "") ? (name as View) : null;
  return { project, view, id, moved: null };
}

/** Each stage's name on Home's strip, and the page that shows it. */
export const STAGES: Record<"waiting" | "planning" | "building" | "reviewing" | "ready" | "merged", { name: string; page: `/${View}` }> = {
  waiting: { name: "Waiting", page: "/planning" },
  planning: { name: "Planning", page: "/planning" },
  building: { name: "Building", page: "/development" },
  reviewing: { name: "Reviewing", page: "/development" },
  ready: { name: "Ready to merge", page: "/merge" },
  merged: { name: "Merged", page: "/done" },
};
