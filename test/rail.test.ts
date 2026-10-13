import { describe, expect, it } from "vitest";
import { dragWidth, filterProjects, parseWidth, RAIL_DEFAULT, RAIL_MAX, RAIL_MIN, railNames, railPx, selectorLine, stepProject, stepWidth, switchTarget } from "../src/web/rail.ts";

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
