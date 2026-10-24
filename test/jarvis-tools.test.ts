import { describe, expect, it } from "vitest";
import { Confirmations, runTool, toolDefs, type JarvisTool, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { notByVoice, permissionWords, projectOf, safeSpeech } from "../src/jarvis-tools/types.ts";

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

describe("what reaches the voice", () => {
  it("finds a project as a voice writes it", () => {
    const ps = ["acme/widgets", "acme/gadget-shop", "other/tools"];
    expect(projectOf("gadget shop", ps)).toBe("acme/gadget-shop");
    expect(projectOf("Gadget-Shop", ps)).toBe("acme/gadget-shop");
    expect(projectOf("widget", ps)).toBe("acme/widgets");
    expect(projectOf("to", ps)).toBeNull();
    expect(projectOf("", ["acme/widgets"])).toBe("acme/widgets");
    expect(projectOf("", ps)).toBeNull();
  });

  it("leaves no address, markdown or key-like text in what a tool says", () => {
    const said = safeSpeech("**Fixed** in `src/a.ts`, see https://example.com/pr/41 and [the plan](https://example.com/p). Key sk_live_0123456789abcdefghijklmnopqrstuv. ## Done\nIssue #42 stays.");
    expect(said).not.toMatch(/https?:|\*\*|`|sk_live/);
    expect(said).toContain("the plan");
    expect(said).toContain("#42");
  });

  it("names only a permission's tool", () => {
    expect(permissionWords("allow: Bash: curl -H 'Authorization: Bearer abc' https://example.com")).toBe("a permission for Bash");
  });

  it("keeps secrets, remote access, accounts, keys and the sessions' endpoints out of reach", () => {
    expect(notByVoice("POST", "/api/secrets/ELEVENLABS_API_KEY")).toMatch(/never by voice/);
    expect(notByVoice("GET", "/api/secrets")).toBeNull();
    expect(notByVoice("POST", "/api/p/acme%2Fwidgets/env")).toMatch(/never by voice/);
    expect(notByVoice("POST", "/api/machine/remote")).not.toBeNull();
    expect(notByVoice("DELETE", "/api/machine/accounts/spare")).not.toBeNull();
    expect(notByVoice("POST", "/api/p/acme%2Fwidgets/runs/r1/keys")).not.toBeNull();
    expect(notByVoice("POST", "/api/p/acme%2Fwidgets/cards/12/by-hand")).toMatch(/never by voice/);
    expect(notByVoice("POST", "/api/hr/hr-1/role")).not.toBeNull();
    expect(notByVoice("GET", "/api/events")).not.toBeNull();
    expect(notByVoice("POST", "/api/p/acme%2Fwidgets/hr")).toBeNull();
    expect(notByVoice("POST", "/api/p/acme%2Fwidgets/merge/41")).toBeNull();
  });
});
