import { describe, expect, it } from "vitest";
import { chartRoles, initialsOf } from "../src/chart.ts";
import type { RoleStats } from "../src/core/types.ts";

const stat = (role: string, over: Partial<RoleStats> = {}): RoleStats => ({ role, runs: 0, live: 0, done: 0, failed: 0, stopped: 0, touches: 0, model: null, ...over });

describe("the chart's roles", () => {
  it("gives the known roles their letters, and any other the first letters of its words", () => {
    expect(initialsOf("builder")).toBe("BU");
    expect(initialsOf("ci-fixer")).toBe("CF");
    expect(initialsOf("security reviewer")).toBe("SR");
    expect(initialsOf("gardener")).toBe("GA");
  });

  it("keeps the roles' order with each one's live runs, the ones waiting on the owner, its runs and success", () => {
    const roles = [{ name: "builder", title: "Builder" }, { name: "reviewer", title: "Reviewer" }];
    const stats = [stat("builder", { runs: 10, done: 7, failed: 2, stopped: 0 }), stat("reviewer", { runs: 4 })];
    const live = [{ role: "builder", status: "working" as const }, { role: "builder", status: "waiting" as const }, { role: "builder", status: "done" as const }];
    const out = chartRoles({ roles, stats, live });
    expect(out.map((r) => r.name)).toEqual(["builder", "reviewer"]);
    expect(out[0]).toMatchObject({ index: 0, initials: "BU", live: 2, waiting: 1, runs: 10, success: 7 / 9 });
    expect(out[1]).toMatchObject({ index: 1, live: 0, waiting: 0, runs: 4, success: null });
  });

  it("lists a role that ran but has no file any more, after the ones that do", () => {
    const out = chartRoles({ roles: [{ name: "builder", title: "Builder" }], stats: [stat("gardener", { runs: 3, done: 3 })], live: [] });
    expect(out.map((r) => r.name)).toEqual(["builder", "gardener"]);
    expect(out[1]).toMatchObject({ title: "gardener", success: 1 });
  });
});
