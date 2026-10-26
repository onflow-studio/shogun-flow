// The board's addresses: `#/<view>/<id>`, or `#/p/<owner>/<name>/<view>/<id>` for a project's own pages,
// `?role=<name>` after History's to filter it by a role, and `?project=<owner>/<name>` after one of the five
// board-wide views (Now, Inbox, Plan, Next, Done) to filter it to one project.

export const VIEW_KEYS = ["now", "jarvis", "overview", "status", "timeline", "plan", "next", "inbox", "tasks", "planning", "development", "merge", "done", "history", "activity", "team", "settings", "setup", "add", "machine"] as const;
export type View = (typeof VIEW_KEYS)[number];

/** The board-wide views the navigation shows, each across every project and filtered by `?project=`: `#/` is Now. `tasks` is the Human Inbox, the owner's own `human task` cards. */
export const BOARD_VIEWS = ["inbox", "tasks", "plan", "next", "now", "done"] as const;
export type BoardView = (typeof BOARD_VIEWS)[number];

export function isBoardView(view: View | null): view is BoardView {
  return view !== null && (BOARD_VIEWS as readonly string[]).includes(view);
}

/** A board-wide view's address, filtered to `project` when one is picked; Now with no filter is `#/`. */
export function boardHref(view: BoardView, project: string | null, id: string | null = null): string {
  const path = view === "now" && !project && !id ? "#/" : `#/${view}${id ? `/${encodeURIComponent(id)}` : ""}`;
  return project ? `${path === "#/" ? "#/now" : path}?project=${project}` : path;
}

/** Settings' tabs, in their order: `#/settings/<tab>`. */
export const SETTINGS_TABS = ["tracker", "agent", "roles", "phone", "dispatch", "labels", "notes", "checks"] as const;

/** Pages that moved: an old address lands on its new page. A project's old `home` is its timeline; the board's is Home, `#/`. */
const MOVED: Record<string, View> = { issues: "planning", runs: "development", roles: "team", home: "timeline" };

export interface Route {
  project: string | null;
  /** Null for none: the board's first page. */
  view: View | null;
  id: string | null;
  /** The address to show instead, when the page moved or is unknown; null otherwise. */
  moved: string | null;
  /** A page asked for that the board has none of: the route goes to Home (or the board's first page) and says so. */
  unknown: string | null;
  /** History filtered by this role (`?role=`), when the address names one. */
  role?: string;
  /** A board-wide view (Now, Inbox, Next, Done) filtered to this project (`?project=`), when the address names one. */
  filter?: string;
}

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.split("?");
  const params = new URLSearchParams(query);
  const role = params.get("role");
  const route = parsePath(path);
  if (role && route.view === "history") return { ...route, role };
  // A project has no inbox, next, now or done of its own: its old address is the board-wide view filtered to it.
  if (isBoardView(route.view) && route.project) {
    const id = route.view === "inbox" ? null : route.id;
    return { project: null, view: route.view, id, moved: boardHref(route.view, route.project, id), unknown: null, filter: route.project };
  }
  const filter = params.get("project");
  return filter && (route.view === null || isBoardView(route.view)) ? { ...route, view: route.view ?? "now", filter } : route;
}

function parsePath(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").map((x) => decodeURIComponent(x));
  const scoped = parts[0] === "p" && parts.length >= 3;
  const [name, rawId] = scoped ? parts.slice(3) : parts;
  const project = scoped ? `${parts[1]}/${parts[2]}` : null;
  const id = rawId || null;
  const at = (view: View, id: string | null): string => {
    const rest = [view, ...(id ? [id] : [])].map(encodeURIComponent).join("/");
    return project ? `#/p/${project}/${rest}` : `#/${rest}`;
  };
  // The board's Home is `#/`: `#/home` goes there, `#/p/<owner>/<name>/home` to that project's timeline.
  if (name === "home" && !project) return { project: null, view: "overview", id: null, moved: "#/", unknown: null };
  const to = MOVED[name ?? ""];
  if (to) return { project, view: to, id, moved: at(to, id), unknown: null };
  // Done, Merge and Planning (but its not-queued section) open no run of their own: a run's id there is History's to show, or to say is not a run.
  if (id && ((name === "done" && project) || name === "merge" || (name === "planning" && id !== "not-queued"))) return { project, view: "history", id, moved: at("history", id), unknown: null };
  // A settings tab there is none of lands on the first, once: the address is replaced without a hashchange, so nothing reads it again.
  if (name === "settings" && id && !(SETTINGS_TABS as readonly string[]).includes(id)) return { project, view: "settings", id: "tracker", moved: at("settings", "tracker"), unknown: null };
  if (name && !(VIEW_KEYS as readonly string[]).includes(name)) {
    // Never another page in its place without a word: a project's own goes to its timeline, the board's to Home.
    return { project, view: project ? "timeline" : null, id: null, moved: project ? `#/p/${project}/timeline` : "#/", unknown: name };
  }
  // A bare project address opens the project's timeline, never Home under its name.
  return { project, view: (name as View | undefined) || (project ? "timeline" : null), id, moved: null, unknown: null };
}

/** The project an address names when the board serves no such project; null when it names none or a served one. */
export function missingProject(route: Route, projects: readonly string[]): string | null {
  return route.project && projects.length > 0 && !projects.includes(route.project) ? route.project : null;
}

/** The one line an unknown page leaves on the page it went to. */
export function unknownNotice(route: Route): string | null {
  return route.unknown ? `no page \`${route.unknown}\`; here is ${route.project ? "the timeline" : "Now"}` : null;
}

/** Each stage's name on Home's strip, and the page that shows it. */
export const STAGES: Record<"waiting" | "planning" | "building" | "reviewing" | "ready" | "merged" | "live", { name: string; page: `/${View}` }> = {
  waiting: { name: "Waiting", page: "/planning" },
  planning: { name: "Planning", page: "/planning" },
  building: { name: "Building", page: "/development" },
  reviewing: { name: "Reviewing", page: "/development" },
  ready: { name: "Ready to merge", page: "/merge" },
  merged: { name: "Merged", page: "/done" },
  live: { name: "Live", page: "/done" },
};
