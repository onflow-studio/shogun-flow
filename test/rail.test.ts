import { describe, expect, it } from "vitest";
import { dragWidth, filterProjects, moveTeam, railOrder, stepInRail, teamFirst, parseWidth, RAIL_DEFAULT, RAIL_MAX, RAIL_MIN, railNames, railPx, selectorLine, stepProject, stepWidth, switchTarget, pickTarget, projectDot, railCountOf, railTeams, setupHref, splitByCount, splitProjects } from "../src/web/rail.ts";
import { boardHref, parseRoute } from "../src/web/route.ts";
import type { Overview } from "../src/web/api.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Nav, projectSignals } from "../src/web/Shell.tsx";
import { backlogOf, setBacklogCount } from "../src/web/backlog-counts.ts";

describe("the rail's project selector", () => {
  it("names a project by its repository, keeping the owner where two share a name", () => {
    const names = railNames(["acme/widgets", "acme/gadgets", "example/Widgets"]);
    expect([...names.values()]).toEqual(["acme/widgets", "gadgets", "example/Widgets"]);
  });

  it("keeps the page when switching, or opens the timeline where the page is not a project's, or Setup while it is set up", () => {
    expect(switchTarget("acme/tools", "merge", null, true)).toBe("#/p/acme/tools/merge");
    expect(switchTarget("acme/tools", "development", "r42", true)).toBe("#/p/acme/tools/development");
    expect(switchTarget("acme/tools", "settings", "agent", true)).toBe("#/p/acme/tools/settings/agent");
    expect(switchTarget("acme/tools", "activity", "prs", true)).toBe("#/p/acme/tools/activity/prs");
    expect(switchTarget("acme/tools", "timeline", "585", true)).toBe("#/p/acme/tools/timeline");
    expect(switchTarget("acme/tools", "overview", null, true)).toBe("#/p/acme/tools/timeline");
    expect(switchTarget("acme/tools", "inbox", null, true)).toBe("#/p/acme/tools/timeline");
    expect(switchTarget("acme/tools", "setup", "step-2", true)).toBe("#/p/acme/tools/timeline");
    expect(switchTarget("acme/tools", "merge", null, false)).toBe("#/p/acme/tools/setup");
    expect(switchTarget("acme/tools", "settings", "phone", false)).toBe("#/p/acme/tools/settings/phone");
  });

  it("steps to the previous and next project, going round at the ends", () => {
    const list = ["acme/widgets", "acme/gadgets", "acme/tools"];
    expect(stepProject(list, "acme/widgets", 1)).toBe("acme/gadgets");
    expect(stepProject(list, "acme/widgets", -1)).toBe("acme/tools");
    expect(stepProject(list, "acme/tools", 1)).toBe("acme/widgets");
    expect(stepProject(list, null, 1)).toBe("acme/widgets");
    expect(stepProject([], "acme/widgets", 1)).toBeNull();
  });

  it("says how the project is in a small line", () => {
    expect(selectorLine({ mode: "live", started: true, runs: 2 })).toBe("live · 2 working");
    expect(selectorLine({ mode: "live", started: true, runs: 0 })).toBe("live");
    expect(selectorLine({ mode: "dry", started: true, runs: 0 })).toBe("off");
    expect(selectorLine({ mode: "dry", started: false, runs: 0 })).toBe("setting up");
    expect(selectorLine(null)).toBe("");
  });

  it("filters by every word typed, in the owner's order", () => {
    const list = ["acme/widgets", "acme/gadgets", "example/tools"];
    expect(filterProjects(list, "")).toEqual(list);
    expect(filterProjects(list, "GAD")).toEqual(["acme/gadgets"]);
    expect(filterProjects(list, "acme ts")).toEqual(["acme/widgets", "acme/gadgets"]);
    expect(filterProjects(list, "nothing")).toEqual([]);
  });
});

describe("the rail's width", () => {
  it("holds between the bounds and folds to icons below the snap", () => {
    expect(dragWidth(240)).toBe(240);
    expect(dragWidth(500)).toBe(RAIL_MAX);
    expect(dragWidth(140)).toBe(RAIL_MIN);
    expect(dragWidth(119)).toBe("icons");
    expect(dragWidth(120)).toBe(RAIL_MIN);
    expect(dragWidth(Number.NaN)).toBe(RAIL_DEFAULT);
  });

  it("comes out of the icons when dragged from them", () => {
    expect(dragWidth(railPx("icons") + 100)).toBe(RAIL_MIN);
    expect(dragWidth(railPx("icons") + 40)).toBe("icons");
  });

  it("moves a step on an arrow key, folding past the narrowest", () => {
    expect(stepWidth(200, 1)).toBe(216);
    expect(stepWidth(200, -1)).toBe(184);
    expect(stepWidth(RAIL_MAX, 1)).toBe(RAIL_MAX);
    expect(stepWidth(RAIL_MIN, -1)).toBe("icons");
    expect(stepWidth("icons", -1)).toBe("icons");
    expect(stepWidth("icons", 1)).toBe(RAIL_MIN);
  });

  it("reads back what was kept, and the default for anything else", () => {
    expect(parseWidth("240")).toBe(240);
    expect(parseWidth("icons")).toBe("icons");
    expect(parseWidth(null)).toBe(RAIL_DEFAULT);
    expect(parseWidth("")).toBe(RAIL_DEFAULT);
    expect(parseWidth("9000")).toBe(RAIL_DEFAULT);
    expect(parseWidth("wide")).toBe(RAIL_DEFAULT);
  });
});

describe("the rail's order by team", () => {
  const teams: Record<string, string> = { "acme/a": "Flow", "acme/b": "Tools", "acme/c": "Flow", "acme/d": "Tools" };
  const teamOf = (p: string) => teams[p] ?? null;
  const projects = ["acme/a", "acme/b", "acme/loose", "acme/c", "acme/d"];

  it("groups the projects as the rail shows them, the ones in no team last", () => {
    expect(railOrder(projects, teamOf)).toEqual(["acme/a", "acme/c", "acme/b", "acme/d", "acme/loose"]);
  });

  it("steps a project within its team, then across the edge into the next team", () => {
    expect(stepInRail(projects, "acme/a", 1, teamOf)).toEqual({ order: ["acme/c", "acme/a", "acme/b", "acme/d", "acme/loose"], team: "Flow" });
    expect(stepInRail(projects, "acme/c", 1, teamOf)).toEqual({ order: ["acme/a", "acme/c", "acme/b", "acme/d", "acme/loose"], team: "Tools" });
    expect(stepInRail(projects, "acme/loose", -1, teamOf)!.team).toBe("Tools");
    expect(stepInRail(projects, "acme/a", -1, teamOf)).toBeNull();
    expect(stepInRail(projects, "acme/loose", 1, teamOf)).toBeNull();
  });

  it("moves a team with all its projects, the projects in no team staying last", () => {
    expect(moveTeam(projects, "Tools", 0, teamOf)).toEqual(["acme/b", "acme/d", "acme/a", "acme/c", "acme/loose"]);
    expect(moveTeam(projects, "Flow", 5, teamOf)).toEqual(["acme/b", "acme/d", "acme/a", "acme/c", "acme/loose"]);
  });

  it("puts the current project's team first, the rest in the owner's order", () => {
    const teams: Record<string, string> = { "acme/a": "flow", "acme/b": "work", "acme/c": "flow", "acme/d": "work" };
    const teamOf = (p: string) => teams[p] ?? null;
    const all = ["acme/a", "acme/b", "acme/c", "acme/d", "acme/loose"];
    expect(railOrder(teamFirst(all, "acme/d", teamOf), teamOf)).toEqual(["acme/b", "acme/d", "acme/a", "acme/c", "acme/loose"]);
    expect(teamFirst(all, "acme/a", teamOf)).toEqual(["acme/a", "acme/c", "acme/b", "acme/d", "acme/loose"]);
    expect(teamFirst(all, "acme/loose", teamOf)).toEqual(all);
  });
});

describe("the navigation's two columns", () => {
  it("keeps the view when a project is picked: a board view filtered, a project's page in the new project, the rest on Now", () => {
    expect(pickTarget("acme/widgets", "now", null, true)).toBe("#/now?project=acme/widgets");
    expect(pickTarget(null, "now", null, true)).toBe("#/");
    expect(pickTarget("acme/widgets", "inbox", "12", true)).toBe("#/inbox?project=acme/widgets");
    expect(pickTarget(null, "done", null, true)).toBe("#/done");
    expect(pickTarget("acme/widgets", "team", null, true)).toBe("#/p/acme/widgets/team");
    expect(pickTarget("acme/widgets", "settings", "agent", true)).toBe("#/p/acme/widgets/settings/agent");
    expect(pickTarget(null, "team", null, true)).toBe("#/");
    expect(pickTarget("acme/widgets", "machine", null, true)).toBe("#/now?project=acme/widgets");
    expect(setupHref("acme/widgets")).toBe("#/p/acme/widgets/settings");
    expect(setupHref(null)).toBe("#/machine");
  });

  it("puts the projects where a card waits under Questions, where agents work or the one picked under Active, the rest under Quiet", () => {
    const signals = [
      { project: "acme/widgets", needs: 2, live: 0 },
      { project: "acme/gadgets", needs: 0, live: 1 },
      { project: "acme/tools", needs: 0, live: 0 },
    ];
    expect(splitProjects(["acme/widgets", "acme/gadgets", "acme/tools", "acme/labs"], signals, null)).toEqual({ questions: ["acme/widgets"], active: ["acme/gadgets"], quiet: ["acme/tools", "acme/labs"] });
    expect(splitProjects(["acme/widgets", "acme/tools"], signals, "acme/tools")).toEqual({ questions: ["acme/widgets"], active: ["acme/tools"], quiet: [] });
    expect(splitProjects(["acme/widgets"], [{ project: "acme/widgets", needs: 1, live: 3 }], "acme/widgets").questions).toEqual(["acme/widgets"]);
    expect(projectDot(signals[0])).toBe("needs");
    expect(projectDot(signals[1])).toBe("live");
    expect(projectDot(signals[2])).toBeNull();
  });

  it("counts per project what the page open lists: tasks on the Human Inbox, cards on the Inbox, agents on Now, nothing elsewhere", () => {
    expect(railCountOf("tasks")).toBe("tasks");
    expect(railCountOf("inbox")).toBe("needs");
    expect(railCountOf("now")).toBe("live");
    expect(railCountOf("plan")).toBe("backlog");
    expect(railCountOf("done")).toBeNull();
  });

  it("groups the Human Inbox's projects by the tasks they hold: most first, ties in the owner's order, the empty ones after", () => {
    const tasks: Record<string, number> = { "acme/widgets": 2, "acme/gadgets": 0, "acme/tools": 9, "acme/labs": 2 };
    const split = splitByCount(["acme/widgets", "acme/gadgets", "acme/tools", "acme/labs", "acme/new"], (p) => tasks[p] ?? 0);
    expect(split).toEqual({ holds: ["acme/tools", "acme/widgets", "acme/labs"], none: ["acme/gadgets", "acme/new"] });
    expect(splitByCount([], () => 3)).toEqual({ holds: [], none: [] });
  });

  it("groups the column by team once a project is in one, the ones in no team last and the quiet ones muted", () => {
    const projects = ["acme/widgets", "acme/gadgets", "acme/tools", "acme/labs"];
    const team: Record<string, string | null> = { "acme/widgets": "Acme", "acme/gadgets": null, "acme/tools": "Tools", "acme/labs": "Acme" };
    expect(railTeams(projects, () => null)).toBeNull();
    expect(railTeams(projects, (p) => team[p] ?? null)).toEqual([
      { name: "Acme", projects: ["acme/widgets", "acme/labs"] },
      { name: "Tools", projects: ["acme/tools"] },
      { name: null, projects: ["acme/gadgets"] },
    ]);
    const overview = {
      projects: projects.map((project) => ({ project, started: true, team: team[project] })),
      cards: [{ project: "acme/tools", kind: "task" }, { project: "acme/widgets", kind: "ask" }],
      runs: [],
    } as unknown as Overview;
    const nav = (view: "tasks" | "now") => renderToStaticMarkup(createElement(Nav, { view, id: null, project: null, projects, overview, folded: false, onFold: () => {} }));
    const now = nav("now");
    for (const gone of [">Questions<", ">Active<", ">Quiet<"]) expect(now).not.toContain(gone);
    const at = (html: string, text: string) => html.indexOf(text);
    expect(at(now, ">Acme<")).toBeLessThan(at(now, 'data-project="acme/widgets"'));
    expect(at(now, 'data-project="acme/widgets"')).toBeLessThan(at(now, 'data-project="acme/labs"'));
    expect(at(now, 'data-project="acme/labs"')).toBeLessThan(at(now, ">Tools<"));
    expect(at(now, ">Tools<")).toBeLessThan(at(now, ">Other<"));
    expect(at(now, ">Other<")).toBeLessThan(at(now, 'data-project="acme/gadgets"'));
    expect(now).toContain('<li class="nav-none"><a href="#/now?project=acme/labs"');
    expect(now).not.toContain('<li class="nav-none"><a href="#/now?project=acme/widgets"');
    const tasks = nav("tasks");
    expect(tasks).not.toContain(">No tasks<");
    expect(tasks).toContain(">Acme<");
    expect(tasks).toContain('aria-label="1 your tasks"');
  });

  it("counts each project's issues to sort in the column while Backlog is open, and nowhere else", () => {
    expect(backlogOf({ issues: [{ state: "open" }, { state: "open" }, { state: "ready" }, { state: "next" }, { state: "skipped" }] } as never)).toBe(2);
    const projects = ["acme/widgets", "acme/gadgets"];
    const overview = { projects: projects.map((project) => ({ project, started: true, team: "Acme" })), cards: [], runs: [] } as unknown as Overview;
    setBacklogCount("acme/widgets", 11);
    setBacklogCount("acme/gadgets", 0);
    const nav = (view: "plan" | "next") => renderToStaticMarkup(createElement(Nav, { view, id: null, project: null, projects, overview, folded: false, onFold: () => {} }));
    expect(nav("plan")).toContain('aria-label="11 to sort">11</span>');
    expect(nav("plan")).not.toContain('aria-label="0 to sort"');
    expect(nav("plan")).toContain('<li class="nav-none"><a href="#/plan?project=acme/gadgets"');
    expect(nav("plan")).not.toContain('<li class="nav-none"><a href="#/plan?project=acme/widgets"');
    expect(nav("next")).not.toContain("to sort");
  });

  it("gives each menu column an edge to resize it, the places' only while unfolded", () => {
    const nav = (folded: boolean) => renderToStaticMarkup(createElement(Nav, { view: "now", id: null, project: null, projects: ["acme/widgets"], overview: null, folded, onFold: () => {} }));
    expect(nav(false)).toContain('aria-label="resize the menu"');
    expect(nav(false)).toContain('aria-label="resize the projects column"');
    expect(nav(true)).not.toContain('aria-label="resize the menu"');
    expect(nav(true)).toContain('aria-label="resize the projects column"');
  });

  it("shows on the Human Inbox where the tasks are, and keeps the agents' groups on the other pages", () => {
    const projects = ["acme/widgets", "acme/gadgets", "acme/tools"];
    const overview = {
      projects: projects.map((project) => ({ project, started: true })),
      cards: [
        { project: "acme/tools", kind: "task" },
        { project: "acme/tools", kind: "task" },
        { project: "acme/gadgets", kind: "task" },
        { project: "acme/widgets", kind: "ask" },
      ],
      runs: [{ project: "acme/gadgets" }],
    } as unknown as Overview;
    const nav = (view: "tasks" | "inbox" | "now" | "plan") => renderToStaticMarkup(createElement(Nav, { view, id: null, project: null, projects, overview, folded: false, onFold: () => {} }));
    const tasks = nav("tasks");
    expect(tasks).toContain("Your tasks");
    expect(tasks).toContain("No tasks");
    expect(tasks).not.toContain(">Quiet<");
    expect(tasks.indexOf('data-project="acme/tools"')).toBeLessThan(tasks.indexOf('data-project="acme/gadgets"'));
    expect(tasks.indexOf('data-project="acme/gadgets"')).toBeLessThan(tasks.indexOf(">No tasks<"));
    expect(tasks.indexOf(">No tasks<")).toBeLessThan(tasks.indexOf('data-project="acme/widgets"'));
    expect(tasks).toContain('aria-label="2 your tasks"');
    // The dot stays on the Human Inbox: it says what the agents do there, which the count does not.
    expect(tasks).toContain('aria-label="agents at work"');
    const inbox = nav("inbox");
    expect(inbox).toContain(">Questions<");
    expect(inbox).toContain('aria-label="1 need you"');
    expect(inbox).not.toContain('aria-label="needs you"');
    expect(nav("now")).toContain('aria-label="1 agents at work"');
    const plan = nav("plan");
    expect(plan).toContain(">Quiet<");
    // Only the places column counts there (its Human Inbox says 3); no project carries a count.
    expect(plan).not.toContain('aria-label="2 your tasks"');
  });

  it("gives the menu and the projects column an edge to resize them by, and none to the menu folded to its icons", () => {
    const nav = (folded: boolean) => renderToStaticMarkup(createElement(Nav, { view: "now", id: null, project: null, projects: ["acme/widgets"], overview: null, folded, onFold: () => {} }));
    const open = nav(false);
    expect(open).toContain('aria-label="resize the menu"');
    expect(open).toContain('aria-label="resize the projects column"');
    expect(open).toContain('aria-valuemin="180"');
    // Nothing kept: the columns keep the widths their styles give them.
    expect(open).not.toContain("--panel-places");
    const folded = nav(true);
    expect(folded).not.toContain('aria-label="resize the menu"');
    expect(folded).toContain('aria-label="resize the projects column"');
  });

  it("leaves the owner's own tasks out of a project's signal: a task alone never makes its dot ask for the owner", () => {
    const overview = { projects: [{ project: "acme/widgets" }, { project: "acme/tools" }], cards: [{ project: "acme/widgets", kind: "task" }, { project: "acme/tools", kind: "task" }, { project: "acme/tools", kind: "ask" }], runs: [{ project: "acme/widgets" }] } as unknown as Overview;
    const signals = projectSignals(overview);
    expect(signals).toEqual([
      { project: "acme/widgets", needs: 0, live: 1 },
      { project: "acme/tools", needs: 1, live: 0 },
    ]);
    expect(projectDot(signals[0])).toBe("live");
  });

  it("writes a board view's address with its filter", () => {
    expect(boardHref("now", null)).toBe("#/");
    expect(boardHref("now", "acme/widgets")).toBe("#/now?project=acme/widgets");
    expect(boardHref("inbox", "acme/widgets", "12")).toBe("#/inbox/12?project=acme/widgets");
    expect(parseRoute("#/inbox/12?project=acme/widgets")).toMatchObject({ view: "inbox", id: "12", filter: "acme/widgets" });
    expect(parseRoute("#/?project=acme/widgets")).toMatchObject({ view: "now", filter: "acme/widgets" });
    expect(parseRoute("#/p/acme/widgets/now")).toMatchObject({ view: "now", moved: "#/now?project=acme/widgets", filter: "acme/widgets" });
  });

  it("registers Plan as a board-wide view", () => {
    expect(parseRoute("#/plan")).toMatchObject({ view: "plan" });
    expect(boardHref("plan", null)).toBe("#/plan");
    expect(boardHref("plan", "acme/widgets")).toBe("#/plan?project=acme/widgets");
    // A project's own plan address is the board-wide view filtered to it.
    expect(parseRoute("#/p/acme/widgets/plan")).toMatchObject({ view: "plan", moved: "#/plan?project=acme/widgets", filter: "acme/widgets" });
  });
});
