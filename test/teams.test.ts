import { describe, expect, it } from "vitest";
import { hasTeams, teamAt, teamName, teamNames, teamsOf } from "../src/teams.ts";

describe("teams", () => {
  const teams: Record<string, string | null> = { "acme/widgets": "Flow", "acme/gadgets": "Fer", "acme/tools": "Flow", "acme/gizmos": null };
  const of = (p: string) => teams[p] ?? null;

  it("groups the projects by team in the owner's order, a team where its first project is, the rest last under no name", () => {
    expect(teamsOf(["acme/widgets", "acme/gadgets", "acme/tools", "acme/gizmos"], of)).toEqual([
      { name: "Flow", projects: ["acme/widgets", "acme/tools"] },
      { name: "Fer", projects: ["acme/gadgets"] },
      { name: null, projects: ["acme/gizmos"] },
    ]);
    expect(teamsOf(["acme/gadgets", "acme/widgets"], of)).toEqual([
      { name: "Fer", projects: ["acme/gadgets"] },
      { name: "Flow", projects: ["acme/widgets"] },
    ]);
  });

  it("is one group with no name, and no teams, when no project has one", () => {
    const groups = teamsOf(["acme/gizmos", "acme/other"], () => null);
    expect(groups).toEqual([{ name: null, projects: ["acme/gizmos", "acme/other"] }]);
    expect(hasTeams(groups)).toBe(false);
    expect(hasTeams(teamsOf(["acme/widgets"], of))).toBe(true);
    expect(teamsOf([], of)).toEqual([]);
  });

  it("keeps a name trimmed, on one line and short; an empty one is no team", () => {
    expect(teamName("  Flow  team ")).toBe("Flow team");
    expect(teamName("a\nb")).toBe("a b");
    expect(teamName("")).toBeNull();
    expect(teamName("   ")).toBeNull();
    expect(teamName(undefined)).toBeNull();
    expect(teamName("x".repeat(60))).toHaveLength(40);
    expect(teamNames(teamsOf(["acme/widgets", "acme/gadgets", "acme/tools", "acme/gizmos"], of))).toEqual(["Flow", "Fer"]);
  });

  it("gives a dragged project the team of the neighbours it lands between, else its own", () => {
    // Dropped between two Flow projects: joins Flow.
    expect(teamAt(["acme/widgets", "acme/gadgets", "acme/tools"], "acme/gadgets", of)).toBe("Flow");
    // Dropped at the end after a Flow project: joins Flow.
    expect(teamAt(["acme/widgets", "acme/tools", "acme/gadgets"], "acme/gadgets", of)).toBe("Flow");
    // Dropped first, before a Flow project: joins Flow.
    expect(teamAt(["acme/gadgets", "acme/widgets", "acme/tools"], "acme/gadgets", of)).toBe("Flow");
    // Dropped between two teams: keeps its own.
    expect(teamAt(["acme/widgets", "acme/gizmos", "acme/gadgets"], "acme/gizmos", of)).toBeNull();
    expect(teamAt(["acme/tools", "acme/widgets", "acme/gadgets"], "acme/widgets", of)).toBe("Flow");
    // Alone, or not in the list: its own.
    expect(teamAt(["acme/gadgets"], "acme/gadgets", of)).toBe("Fer");
    expect(teamAt(["acme/widgets"], "acme/gadgets", of)).toBe("Fer");
  });
});
