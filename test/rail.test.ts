import { describe, expect, it } from "vitest";
import { openCurrent, parseOpen, railNames, restoreOpen, toggleOpen } from "../src/web/rail.ts";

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
