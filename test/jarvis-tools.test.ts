import { describe, expect, it } from "vitest";
import { Confirmations, runTool, toolDefs, type JarvisTool, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { projectOf } from "../src/jarvis-tools/types.ts";

const ctx = (now = 1_000): ToolCtx => ({ call: async () => ({}) as never, projects: () => ["acme/widgets", "acme/gadgets", "other/widgets"], now: () => now });

const done: string[] = [];
const merge: JarvisTool = {
  name: "merge_pr",
  description: "Merges a pull request.",
  parameters: { properties: { pr: { type: "string", description: "its number" } }, required: ["pr"] },
  mark: (a) => `merge ${a.pr}`,
  acts: true,
  readback: async (a) => `Merge pull request ${a.pr}?`,
  run: async (a) => {
    done.push(String(a.pr));
    return `merged ${a.pr}`;
  },
};

describe("Jarvis's tools", () => {
  it("runs an acting tool only on the token its readback gave, for the same action, once", async () => {
    const c = new Confirmations();
    const asked = await runTool("merge_pr", { pr: "41" }, ctx(), c, [merge]);
    expect(asked.acted).toBe(false);
    expect(asked.text).toContain('"Merge pull request 41?"');
    const token = asked.text.match(/confirm "([0-9a-f]+)"/)![1]!;
    expect((await runTool("merge_pr", { pr: "42", confirm: token }, ctx(), c, [merge])).acted).toBe(false);
    const again = (await runTool("merge_pr", { pr: "41" }, ctx(), c, [merge])).text.match(/confirm "([0-9a-f]+)"/)![1]!;
    expect((await runTool("merge_pr", { pr: "41", confirm: again }, ctx(), c, [merge])).acted).toBe(true);
    expect((await runTool("merge_pr", { pr: "41", confirm: again }, ctx(), c, [merge])).acted).toBe(false);
    expect(done).toEqual(["41"]);
  });

  it("refuses a yes that came too late", async () => {
    const c = new Confirmations();
    const token = (await runTool("merge_pr", { pr: "7" }, ctx(0), c, [merge])).text.match(/confirm "([0-9a-f]+)"/)![1]!;
    expect((await runTool("merge_pr", { pr: "7", confirm: token }, ctx(10 * 60_000), c, [merge])).acted).toBe(false);
  });

  it("gives an acting tool the confirm argument and says how to use it", () => {
    const [d] = toolDefs([merge]);
    expect(d!.parameters.properties).toHaveProperty("confirm");
    expect(d!.description).toMatch(/Never confirm on your own/);
  });

  it("finds a project by its slug, or its name when only one has it", () => {
    expect(projectOf("ACME/widgets", ctx().projects())).toBe("acme/widgets");
    expect(projectOf("gadgets", ctx().projects())).toBe("acme/gadgets");
    expect(projectOf("widgets", ctx().projects())).toBeNull();
  });
});
