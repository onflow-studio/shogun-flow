import { describe, expect, it } from "vitest";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import type { RoleCard, TeamView } from "../src/team.ts";

const role = (over: Partial<RoleCard> = {}): RoleCard => ({
  name: "builder",
  title: "Builder",
  description: "builds an issue into a pull request",
  index: 0,
  when: "takes ready issues",
  on: "build",
  off: false,
  error: null,
  source: "built-in",
  version: "abcdef1234",
  prompt: "# Builder\n\nYou build one issue.\nOpen a pull request when done.\nMore lines that are never read out.",
  placeholders: [],
  placeholderWarnings: [],
  agent: "claude",
  model: "default",
  live: 1,
  runs: 10,
  finished: 8,
  success: 0.75,
  touchesPerRun: 0.5,
  ...over,
});

const view = (): TeamView => ({
  owner: ["merging pull requests", "secrets", "production"],
  groups: [
    { key: "building", name: "building", roles: [role(), role({ name: "reviewer", title: "Reviewer", on: "after-build", when: "after the builder", runs: 0, live: 0, success: null, touchesPerRun: null })] },
    {
      key: "inbox",
      name: "before the inbox",
      roles: [
        role({
          name: "triage",
          title: "Triage",
          on: "card",
          when: "when a card opens, before you see it",
          rules: {
            confirmed: [{ kind: "ask", pattern: "which port to use", answer: "use 3000", status: "confirmed", applied: 4, cards: [] }],
            pending: [{ kind: "blocked", pattern: "a flaky test", answer: "retry", status: "counting", applied: 2, cards: [1, 2] }],
            asked: [{ kind: "ask", pattern: "a database change", answer: "", status: "ask", applied: 0, cards: [] }],
          },
        }),
      ],
    },
    { key: "scheduled", name: "scheduled", roles: [role({ name: "gardener", title: "Gardener", on: "every 2h", when: "every 2 hours, when idle", off: true, runs: 0, live: 0, success: null })] },
  ],
});

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

function board(opts: { post?: (path: string, body: unknown) => unknown } = {}) {
  const sent: Sent[] = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      sent.push({ method, path, ...(body !== undefined ? { body } : {}) });
      if (method === "GET" && path.endsWith("/team")) return view() as T;
      if (method === "GET" && path === "/api/roles/examples") return { examples: [{ name: "on-call", title: "On call", description: "watches the alerts", when: "every 30m" }] } as T;
      if (method === "GET" && path === "/api/projects") return { projects: [{ project: "acme/widgets", team: "Shop" }, { project: "acme/gadgets", team: "Shop" }, { project: "acme/tools", team: null }] } as T;
      if (method === "POST") return (opts.post ?? (() => ({ ok: true })))(path, body) as T;
      throw new Error(`unexpected ${method} ${path}`);
    },
    projects: () => ["acme/widgets", "acme/gadgets", "acme/tools"],
    now: () => 1_000,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method === "POST") };
}

const tokenOf = (t: string) => t.match(/confirm "([0-9a-f]+)"/)![1]!;
const questionOf = (t: string) => t.match(/exactly this and wait: "(.*)" If they say yes/s)![1]!;

describe("Jarvis's team tools", () => {
  it("are on the tool list", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(["team_roster", "read_role", "switch_role", "triage_learnt", "example_roles", "add_example_role", "project_teams", "set_project_team"]));
  });

  it("reads the roster, the owner on top and each role with when it runs", async () => {
    const b = board();
    const r = await runTool("team_roster", { project: "widgets" }, b.ctx, new Confirmations());
    expect(r.text).toMatch(/^On widgets, you decide merging pull requests, secrets, production\./);
    expect(r.text).toContain("Building: builder, takes ready issues, on, claude default, 1 live, 10 runs, 75 percent done; reviewer, after the builder, on, claude default, no runs yet.");
    expect(r.text).toContain("gardener, every 2 hours, when idle, off");
    expect(b.sent).toEqual([{ method: "GET", path: "/api/p/acme%2Fwidgets/team" }]);
  });

  it("reads one role with the first lines of its prompt only", async () => {
    const r = await runTool("read_role", { project: "widgets", role: "Builder" }, board().ctx, new Confirmations());
    expect(r.text).toContain('builder on widgets, "Builder": builds an issue into a pull request.');
    expect(r.text).toContain("version abcdef1");
    expect(r.text).toContain("Its prompt begins: Builder You build one issue. Open a pull request when done.");
    expect(r.text).not.toContain("never read out");
    expect((await runTool("read_role", { project: "widgets", role: "janitor" }, board().ctx, new Confirmations())).text).toContain('There is no role "janitor"');
  });

  it("turns a reviewer off only after the yes, saying what it means", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("switch_role", { project: "widgets", role: "reviewer", on: false }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("Turn reviewer off on widgets? Pull requests go to you without this review. Only you decide this one.");
    expect(b.posts()).toEqual([]);
    const done = await runTool("switch_role", { project: "widgets", role: "reviewer", on: false, confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.acted).toBe(true);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/roles/reviewer/switch", body: { on: false } }]);
  });

  it("turns a role on, and refuses one already in that state", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("switch_role", { project: "widgets", role: "gardener", on: true }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("Turn gardener on, on widgets? It runs every 2 hours, when idle.");
    expect((await runTool("switch_role", { project: "widgets", role: "builder", on: true }, b.ctx, c)).text).toContain("builder is already on");
    expect(b.posts()).toEqual([]);
  });

  it("passes the board's refusal on, as the owner's to do on the Team page", async () => {
    const b = board({
      post: () => {
        throw new Error("roles.off: refused");
      },
    });
    const c = new Confirmations();
    const asked = await runTool("switch_role", { project: "widgets", role: "builder", on: false }, b.ctx, c);
    expect(questionOf(asked.text)).toContain("No issue gets built on this project until it is on again.");
    const r = await runTool("switch_role", { project: "widgets", role: "builder", on: false, confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(r.acted).toBe(false);
    expect(r.text).toBe("It did not work: roles.off: refused. Turning builder off is yours to do on the Team page.");
  });

  it("reads what triage learnt", async () => {
    const r = await runTool("triage_learnt", { project: "widgets" }, board().ctx, new Confirmations());
    expect(r.text).toBe('triage on widgets. Confirmed: on a ask card when which port to use, answer "use 3000", applied 4 times. Counting: on a blocked card when a flaky test, answer "retry", 2 of 3. Asked every time: ask cards when a database change.');
  });

  it("lists the examples and adds one after the yes, saying it is left uncommitted", async () => {
    const b = board();
    expect((await runTool("example_roles", {}, b.ctx, new Confirmations())).text).toBe("1 example role: on-call, watches the alerts, runs on every 30m.");
    const c = new Confirmations();
    const asked = await runTool("add_example_role", { project: "widgets", name: "on call" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("Add the on-call example role to widgets? Its file is left uncommitted, and its setup section is yours to fill in.");
    expect(b.posts()).toEqual([]);
    const done = await runTool("add_example_role", { project: "widgets", name: "on call", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/roles/add", body: { name: "on-call" } }]);
    expect(done.text).toContain("left uncommitted; fill in its setup section on the Team page");
    expect((await runTool("add_example_role", { project: "widgets", name: "astronaut" }, b.ctx, c)).text).toContain('There is no example role "astronaut"');
  });

  it("reads the projects' teams and moves one after the yes", async () => {
    const b = board({ post: (_p, body) => ({ project: "acme/tools", team: (body as { team: string | null }).team }) });
    expect((await runTool("project_teams", {}, b.ctx, new Confirmations())).text).toBe("Shop: widgets, gadgets. In no team: tools.");
    const c = new Confirmations();
    const asked = await runTool("set_project_team", { project: "tools", team: "Shop" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("Put tools in the team Shop?");
    expect(b.posts()).toEqual([]);
    await runTool("set_project_team", { project: "tools", team: "Shop", confirm: tokenOf(asked.text) }, b.ctx, c);
    const out = await runTool("set_project_team", { project: "tools", team: "" }, b.ctx, c);
    expect(questionOf(out.text)).toBe("Take tools out of its team?");
    const none = await runTool("set_project_team", { project: "tools", team: "", confirm: tokenOf(out.text) }, b.ctx, c);
    expect(none.text).toBe("tools is in no team.");
    expect(b.posts()).toEqual([
      { method: "POST", path: "/api/projects/team", body: { project: "acme/tools", team: "Shop" } },
      { method: "POST", path: "/api/projects/team", body: { project: "acme/tools", team: null } },
    ]);
  });
});
