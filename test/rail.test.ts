import { describe, expect, it } from "vitest";
import { dragWidth, openCurrent, parseOpen, parseWidth, RAIL_DEFAULT, RAIL_MAX, RAIL_MIN, railNames, railPx, restoreOpen, stepWidth, toggleOpen } from "../src/web/rail.ts";

describe("the rail's project groups", () => {
  it("name a project by its repository, keeping the owner where two share a name", () => {
    const names = railNames(["acme/widgets", "acme/gadgets", "example/Widgets"]);
    expect([...names.values()]).toEqual(["acme/widgets", "gadgets", "example/Widgets"]);
  });

  it("open and close on their own", () => {
    let open = toggleOpen([], "acme/widgets");
    open = toggleOpen(open, "acme/gadgets");
    expect(open).toEqual(["acme/widgets", "acme/gadgets"]);
    expect(toggleOpen(open, "acme/widgets")).toEqual(["acme/gadgets"]);
  });

  it("open the project being looked at and leave the others as they were", () => {
    expect(openCurrent([], "acme/widgets")).toEqual(["acme/widgets"]);
    expect(openCurrent(["acme/gadgets"], "acme/gadgets")).toEqual(["acme/gadgets"]);
    expect(openCurrent(["acme/gadgets"], null)).toEqual(["acme/gadgets"]);
  });

  it("open another project's group when it is navigated to, keeping the groups the owner opened", () => {
    // The rail appears again after a switch: what was kept, plus the project now looked at.
    expect(restoreOpen(["acme/widgets"], "acme/gadgets")).toEqual(["acme/widgets", "acme/gadgets"]);
    expect(restoreOpen(["acme/widgets", "acme/gadgets"], "acme/gadgets")).toEqual(["acme/widgets", "acme/gadgets"]);
    expect(restoreOpen([], "acme/gadgets")).toEqual(["acme/gadgets"]);
    expect(restoreOpen(null, "acme/widgets")).toEqual(["acme/widgets"]);
    expect(restoreOpen(["acme/widgets"], null)).toEqual(["acme/widgets"]);
  });

  it("read back what was kept, and nothing from anything else", () => {
    expect(parseOpen(JSON.stringify(["acme/widgets", "acme/gadgets"]))).toEqual(["acme/widgets", "acme/gadgets"]);
    expect(parseOpen("not json")).toEqual([]);
    expect(parseOpen('{"acme/widgets":true}')).toEqual([]);
    expect(parseOpen('["acme/widgets", 3]')).toEqual(["acme/widgets"]);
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
