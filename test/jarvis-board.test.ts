import { describe, expect, it } from "vitest";
import { Confirmations, runTool, TOOLS, type JarvisTool, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { BOARD_ONLY, GROUPS, groupOf, helpText, PATHS, pathFor, summarize } from "../src/jarvis-tools/board.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const projects = ["acme/widgets", "acme/gadgets"];

function fake(answer: unknown = { ok: true }): ToolCtx & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async call<T>(method: string, path: string): Promise<T> {
      asked.push(`${method} ${path}`);
      return answer as T;
    },
    projects: () => projects,
    now: () => NOW,
  };
}

describe("board_help", () => {
  it("says one line per group from the tool list itself, and what stays on the board", async () => {
    const said = (await runTool("board_help", {}, fake(), new Confirmations())).text;
    expect(said).toContain(BOARD_ONLY.slice(0, 40));
    for (const id of ["inbox", "moving", "merging", "direction", "seeing", "notes", "memory"]) expect(said).toContain(GROUPS.find((g) => g.id === id)!.say);
    // Every tool on the list is named somewhere.
    for (const t of TOOLS) expect(said).toContain(t.name);
    expect(said).toMatch(/permissions mode/);
    expect(said).toMatch(/auto-merge/);
    expect(said).toMatch(/MCP servers/);
    expect(said).toMatch(/remote access/);
  });

  it("never loses a new tool: a guess by its name, else other", () => {
    expect(groupOf("dismiss_card")).toBe("inbox");
    expect(groupOf("merged_numbers")).toBe("merging");
    expect(groupOf("team_roles")).toBe("team");
    const odd: JarvisTool = { name: "zzz_widget", description: "", parameters: { properties: {} }, mark: () => "", run: async () => "" };
    expect(groupOf("zzz_widget")).toBe("other");
    expect(helpText([odd])).toContain("Other (tools: zzz_widget).");
  });
});

describe("board_get", () => {
  it("lists the pages it reads", async () => {
    const said = (await runTool("board_paths", {}, fake(), new Confirmations())).text;
    for (const p of PATHS) expect(said).toContain(`${p.name}`);
    expect(said).not.toMatch(/\/api\//);
  });

  it("builds each page's address from the allow-list, with the project, the issue, the pr and the words checked", () => {
    expect(pathFor({ what: "inbox" }, projects)).toBe("/api/inbox");
    expect(pathFor({ what: "timeline", project: "widgets" }, projects)).toBe("/api/p/acme%2Fwidgets/timeline");
    expect(pathFor({ what: "whats next", project: "gadgets" }, projects)).toBe("/api/p/acme%2Fgadgets/whats-next");
    expect(pathFor({ what: "pr", project: "widgets", pr: "#41" }, projects)).toBe("/api/p/acme%2Fwidgets/pr/41");
    expect(pathFor({ what: "issue_runs", project: "widgets", issue: "ENG-12" }, projects)).toBe("/api/p/acme%2Fwidgets/issues/ENG-12/runs");
    expect(pathFor({ what: "activity", words: "login bug" }, projects)).toBe("/api/activity?q=login%20bug");
    expect(pathFor({ what: "activity", project: "widgets", words: "#42" }, projects)).toBe("/api/p/acme%2Fwidgets/activity?q=%2342");
    expect(pathFor({ what: "history", project: "widgets", words: "flaky test" }, projects)).toBe("/api/p/acme%2Fwidgets/history?q=flaky%20test");
  });

  it("refuses every page off the list and every forged name", () => {
    const refused = ["config", "setup", "machine", "secrets", "service", "accounts", "hr", "pm", "events", "checks", "uncommitted", "github", "state", "env", "runs", "run", "screen", "attach", "/api/secrets", "../config", "/api/p/acme%2Fwidgets/runs/r1", "home/../config", "metrics", "jarvis"];
    for (const what of refused) expect(() => pathFor({ what, project: "widgets" }, projects), what).toThrow(/no page|not for voice/);
    // The fields filled in cannot smuggle a path either.
    expect(() => pathFor({ what: "issue_runs", project: "widgets", issue: "../../config" }, projects)).toThrow(/Name the issue/);
    expect(() => pathFor({ what: "pr", project: "widgets", pr: "41/../../config" }, projects)).toThrow(/number/);
    expect(() => pathFor({ what: "activity", words: "x&kind=all" }, projects)).toThrow(/plain words/);
    expect(() => pathFor({ what: "activity", words: "a/b" }, projects)).toThrow(/plain words/);
    expect(() => pathFor({ what: "home", project: "nope" }, projects)).toThrow(/No project "nope"/);
  });

  it("never reads a refused page, and says so", async () => {
    const ctx = fake();
    const said = (await runTool("board_get", { what: "secrets" }, ctx, new Confirmations())).text;
    expect(said).toMatch(/no page "secrets"/);
    expect(ctx.asked).toEqual([]);
  });

  it("reads a page and summarises it for the ear", async () => {
    const ctx = fake({ parks: [{ issue: "42", title: "Wait for the API", since: NOW - 3 * MIN, url: "https://example.com/acme/widgets/issues/42", workdir: "/tmp/wt" }] });
    const said = (await runTool("board_get", { what: "parks", project: "widgets" }, ctx, new Confirmations())).text;
    expect(ctx.asked).toEqual(["GET /api/p/acme%2Fwidgets/parks"]);
    expect(said).toBe("parks (issue 42, title Wait for the API, since 3 minutes ago)");
  });
});

describe("summarize", () => {
  it("drops sensitive keys, keeps three levels, six items, times as spans", () => {
    const json = {
      title: "Widgets",
      url: "https://example.com/x",
      token: "abc",
      apiKey: "sk-1",
      session: "sf-1",
      workdir: "/tmp/w",
      screen: "lines",
      repoPath: "/home/alex/widgets",
      env: { A: "1" },
      hue: 200,
      secretName: "LINEAR_API_KEY",
      updated_at: NOW - 5 * MIN,
      cards: Array.from({ length: 9 }, (_, i) => ({ id: i, attach: "tmux attach", deep: { deeper: { deepest: 1 } } })),
      note: `hidden ${"a".repeat(40)} there`,
    };
    const said = summarize(json, NOW);
    for (const k of ["url", "token", "api key", "session", "workdir", "screen", "repo", "env", "hue", "secret", "attach"]) expect(said).not.toMatch(new RegExp(`\\b${k}\\b`, "i"));
    expect(said).not.toContain("example.com");
    expect(said).not.toContain("/tmp/w");
    expect(said).toContain("title Widgets");
    expect(said).toContain("updated at 5 minutes ago");
    expect(said).toContain("and 3 more");
    expect(said).toContain("(id 0, deep (more on the board))");
    expect(said).toContain("(hidden)");
  });

  it("caps a long page and says the rest is on the board", () => {
    const said = summarize({ items: Array.from({ length: 6 }, () => "word ".repeat(100)) }, NOW, 300);
    expect(said.length).toBeLessThan(330);
    expect(said.endsWith("… (more on the board)")).toBe(true);
  });
});
