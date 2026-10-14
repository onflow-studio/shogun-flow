import { describe, expect, it } from "vitest";
import { LinearTracker, type LinearOptions } from "../src/adapters/linear.ts";
import { makeTracker } from "../src/adapters/trackers.ts";
import { runChecks } from "../src/checks.ts";
import { ConfigSchema } from "../src/config.ts";
import { branchFor, issueOrder, issueRef } from "../src/core/outcome.ts";
import { SecretStore } from "../src/secrets.ts";

/** Secrets from these variables only: a store that does not exist. */
const env = (vars: Record<string, string> = {}) => new SecretStore("/nonexistent/secrets.json", vars);

const ENDPOINT = "https://linear.example.com/graphql";
const KEY = "lin_api_test";

interface FakeIssue {
  id: string;
  identifier: string;
  number: number;
  title: string;
  description: string | null;
  url: string;
  state: string;
  labels: string[];
  team: string;
  /** The parent issue's identifier. */
  parent?: string;
}

/**
 * A fake of Linear's GraphQL endpoint: one team (WID, "Widgets"), its states and labels, and its
 * issues. It answers by operation name and keeps every call.
 */
function fakeLinear(opts: { key?: string; down?: boolean; readyLabel?: string } = {}) {
  const states = [
    { id: "s-backlog", name: "Backlog", type: "backlog" },
    { id: "s-todo", name: "Todo", type: "unstarted" },
    { id: "s-progress", name: "In Progress", type: "started" },
    { id: "s-review", name: "In Review", type: "started" },
    { id: "s-done", name: "Done", type: "completed" },
  ];
  const labels = [
    { id: "l-ready", name: opts.readyLabel ?? "ready", team: { id: "t-wid" } },
    { id: "l-bug", name: "bug", team: null },
    { id: "l-other", name: "ready", team: { id: "t-other" } },
  ];
  const issue = (number: number, title: string, state: string, labelNames: string[], team = "WID"): FakeIssue => ({
    id: `uuid-${team}-${number}`,
    identifier: `${team}-${number}`,
    number,
    title,
    description: number === 3 ? null : `About ${title.toLowerCase()}`,
    url: `https://linear.example.com/acme/issue/${team}-${number}`,
    state,
    labels: labelNames,
    team,
  });
  const ready = opts.readyLabel ?? "ready";
  const issues = [issue(12, "Add a version endpoint", "Todo", [ready, "bug"]), issue(3, "Add a health endpoint", "Todo", [ready]), issue(5, "Write the docs", "Todo", []), issue(7, "Elsewhere", "Todo", ["ready"], "OPS")];
  const calls: Array<{ op: string; variables: Record<string, unknown> }> = [];
  /** "blocks" relations between issues, by identifier: `from` blocks `to`. */
  const relations: Array<{ type: string; from: string; to: string }> = [];
  const stateType = (name: string) => (name === "Done" ? "completed" : name === "Canceled" ? "canceled" : name === "Duplicate" ? "duplicate" : name === "Todo" ? "unstarted" : "started");
  const withLinks = (i: (typeof issues)[number]) => ({
    ...view(i),
    state: { type: stateType(i.state) },
    children: { nodes: issues.filter((c) => c.parent === i.identifier).map((c) => linked(c.identifier)) },
    inverseRelations: { nodes: relations.filter((r) => r.to === i.identifier).map((r) => ({ type: r.type, issue: linked(r.from) })) },
  });
  const linked = (identifier: string) => ({ identifier, state: { type: stateType(issues.find((i) => i.identifier === identifier)!.state) } });
  const view = (i: FakeIssue) => ({
    id: i.id,
    identifier: i.identifier,
    number: i.number,
    title: i.title,
    description: i.description,
    url: i.url,
    labels: { nodes: i.labels.map((name) => ({ id: labels.find((l) => l.name === name && l.team?.id !== "t-other")!.id, name })) },
    team: { key: i.team },
  });

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    expect(url).toBe(ENDPOINT);
    const headers = init.headers as Record<string, string>;
    if (headers.authorization !== (opts.key ?? KEY)) return Response.json({ errors: [{ message: "Authentication required, not authenticated" }] }, { status: 400 });
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
    const op = query.match(/^(?:query|mutation)\s+(\w+)/)?.[1] ?? "viewer";
    calls.push({ op, variables });
    if (opts.down) return Response.json({ errors: [{ message: "Service unavailable" }] }, { status: 503 });
    const data = ((): unknown => {
      switch (op) {
        case "viewer":
          return { viewer: { id: "u-1" } };
        case "Team":
          return { teams: { nodes: variables.key === "WID" ? [{ id: "t-wid", key: "WID", name: "Widgets", states: { nodes: states } }] : [] } };
        case "Labels": {
          const same = query.includes("eqIgnoreCase") ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase() : (a: string, b: string) => a === b;
          return { issueLabels: { nodes: labels.filter((l) => same(l.name, String(variables.name))) } };
        }
        case "Label": {
          const input = variables.input as { name: string; teamId: string };
          const made = { id: `l-${input.name}`, name: input.name, team: { id: input.teamId } };
          labels.push(made);
          return { issueLabelCreate: { success: true, issueLabel: { id: made.id } } };
        }
        case "Ready": {
          const f = variables.filter as { team: { key: { eq: string } }; labels?: { name: { eq?: string; eqIgnoreCase?: string } }; state: { name?: { eqIgnoreCase: string }; type?: unknown } };
          const found = issues.filter((i) => i.team === f.team.key.eq && (f.labels ? i.labels.some((l) => (f.labels!.name.eq !== undefined ? l === f.labels!.name.eq : l.toLowerCase() === f.labels!.name.eqIgnoreCase!.toLowerCase())) : true) && (f.state.name ? i.state.toLowerCase() === f.state.name.eqIgnoreCase.toLowerCase() : i.state !== "Done"));
          return { issues: { nodes: found.map(withLinks) } };
        }
        case "Next": {
          const f = variables.filter as { team: { key: { eq: string } }; labels?: { name: { eqIgnoreCase: string } }; state: { name?: { eqIgnoreCase: string } } };
          const found = issues.filter((i) => i.team === f.team.key.eq && (f.labels ? i.labels.some((l) => l.toLowerCase() === f.labels!.name.eqIgnoreCase.toLowerCase()) : true) && (f.state.name ? i.state.toLowerCase() === f.state.name.eqIgnoreCase.toLowerCase() : i.state !== "Done"));
          // Linear's own ranking: the later-made issue ranked first, to show the order is the state's, not the number's.
          return { issues: { nodes: found.map((i) => ({ ...withLinks(i), sortOrder: -i.number })) } };
        }
        case "Open": {
          // Two a page, whatever the query asks, so the tracker has to follow the cursor.
          const f = variables.filter as { team: { key: { eq: string } }; state: { type: { nin: string[] } } };
          const found = issues.filter((i) => i.team === f.team.key.eq && !f.state.type.nin.includes(stateType(i.state)));
          const from = variables.after ? Number(variables.after) : 0;
          const page = found.slice(from, from + 2);
          const nodes = page.map(withLinks);
          return { issues: { nodes, pageInfo: { hasNextPage: from + 2 < found.length, endCursor: String(from + 2) } } };
        }
        case "Issue": {
          const found = issues.find((i) => i.identifier === variables.id || i.id === variables.id);
          if (!found) return null;
          return { issue: { ...view(found), state: { type: stateType(found.state), name: found.state } } };
        }
        case "Update": {
          const found = issues.find((i) => i.id === variables.id)!;
          const input = variables.input as { stateId?: string; labelIds?: string[] };
          if (input.stateId) found.state = states.find((s) => s.id === input.stateId)!.name;
          if (input.labelIds) found.labels = input.labelIds.map((id) => labels.find((l) => l.id === id)!.name);
          return { issueUpdate: { success: true } };
        }
        case "Create": {
          const input = variables.input as { teamId: string; title: string; description: string };
          const team = input.teamId === "t-wid" ? "WID" : "OPS";
          const made = issue(Math.max(...issues.filter((i) => i.team === team).map((i) => i.number)) + 1, input.title, "Backlog", [], team);
          made.description = input.description;
          issues.push(made);
          return { issueCreate: { success: true, issue: view(made) } };
        }
        case "Comment":
          return { commentCreate: { success: true } };
      }
      throw new Error(`the fake does not know ${op}`);
    })();
    if (data === null) return Response.json({ errors: [{ message: "Entity not found: Issue" }] });
    return Response.json({ data });
  };
  return { fetch, calls, issues, labels, relations, issue };
}

const OPTIONS: LinearOptions = { team: "WID", ready: { label: "ready" }, states: { working: "In Progress", review: "In Review" }, comments: true, waiting: { label: "waiting" } };

function linear(over: Partial<LinearOptions> = {}, fake = fakeLinear()) {
  const t = new LinearTracker(KEY, () => ({ ...OPTIONS, ...over }), fake.fetch, ENDPOINT);
  return { t, ...fake };
}

describe("the Linear tracker", () => {
  it("lists the team's issues carrying the ready label, oldest first, named by their key", async () => {
    const { t } = linear();
    const ready = await t.ready();
    expect(ready.map((i) => i.id)).toEqual(["WID-3", "WID-12"]);
    expect(ready[0]).toEqual({ id: "WID-3", title: "Add a health endpoint", body: "", url: "https://linear.example.com/acme/issue/WID-3", labels: ["ready"], blockedBy: [], openChildren: [] });
  });

  it("reads what a ready issue waits for: its open blockers and sub-issues, so a parent is held until they are done", async () => {
    const { t, issues, relations, issue } = linear();
    issues.push(issue(9, "Part one", "Todo", [], "WID"), issue(10, "Part two", "Done", []));
    issues.find((i) => i.identifier === "WID-9")!.parent = "WID-12";
    issues.find((i) => i.identifier === "WID-10")!.parent = "WID-12";
    relations.push({ type: "blocks", from: "WID-3", to: "WID-12" });
    const ready = await t.ready();
    expect(ready.map((i) => [i.id, i.blockedBy, i.openChildren])).toEqual([
      ["WID-3", [], []],
      ["WID-12", ["WID-3"], ["WID-9"]],
    ]);
  });

  it("takes a workflow state for ready instead of a label", async () => {
    const { t, issues } = linear({ ready: { state: "todo" } });
    expect((await t.ready()).map((i) => i.id)).toEqual(["WID-3", "WID-5", "WID-12"]);
    issues.find((i) => i.identifier === "WID-5")!.state = "In Progress";
    expect((await t.ready()).map((i) => i.id)).toEqual(["WID-3", "WID-12"]);
  });

  it("finds one issue of the team by its key, and nothing of another team's", async () => {
    const { t } = linear();
    expect(await t.issue("WID-12")).toMatchObject({ id: "WID-12", body: "About add a version endpoint", labels: ["ready", "bug"] });
    expect(await t.issue("OPS-7")).toBeNull();
    expect(await t.issue("WID-99")).toBeNull();
  });

  it("files a new issue in the configured team, with no label", async () => {
    const { t, calls } = linear();
    const made = await t.create("Pause the exam timer when the tab is hidden", "Done when: it pauses.");
    expect(made).toEqual({ id: "WID-13", title: "Pause the exam timer when the tab is hidden", body: "Done when: it pauses.", url: "https://linear.example.com/acme/issue/WID-13", labels: [] });
    expect(calls.find((c) => c.op === "Create")!.variables).toEqual({ input: { teamId: "t-wid", title: "Pause the exam timer when the tab is hidden", description: "Done when: it pauses." } });
    expect(await t.issue("WID-13")).toMatchObject({ title: "Pause the exam timer when the tab is hidden" });
  });

  it("claims an issue: it moves to In Progress, loses the ready label and gets a comment", async () => {
    const { t, issues, calls } = linear();
    await t.claim("WID-12", "shogun-flow started run ab12cd34.");
    expect(issues.find((i) => i.identifier === "WID-12")).toMatchObject({ state: "In Progress", labels: ["bug"] });
    expect(calls.find((c) => c.op === "Comment")!.variables).toEqual({ input: { issueId: "uuid-WID-12", body: "shogun-flow started run ab12cd34." } });
    expect((await t.ready()).map((i) => i.id)).toEqual(["WID-3"]);
  });

  it("hands an issue over: it moves to In Review", async () => {
    const { t, issues } = linear({ states: { working: "In Progress", review: "in review" } });
    await t.claim("WID-3", "started");
    await t.handOver("WID-3", 41, "Pull request #41 is ready for review.");
    expect(issues.find((i) => i.identifier === "WID-3")).toMatchObject({ state: "In Review", labels: [] });
  });

  it("releases and closes out an issue without moving it, and comments only when told to", async () => {
    const { t, issues, calls } = linear({ comments: false });
    await t.release("WID-12", "the run failed");
    await t.merged("WID-3", 41, "merged");
    expect(issues.find((i) => i.identifier === "WID-12")).toMatchObject({ state: "Todo", labels: ["bug"] });
    expect(issues.find((i) => i.identifier === "WID-3")).toMatchObject({ state: "Todo", labels: [] });
    expect(calls.some((c) => c.op === "Comment")).toBe(false);
  });

  it("closes out a merged issue it moved to In Progress or In Review: it goes to the completed state", async () => {
    const { t, issues } = linear();
    await t.claim("WID-12", "started");
    await t.handOver("WID-12", 41, "in review");
    await t.merged("WID-12", 41, "Pull request #41 was merged outside shogun-flow.");
    expect(issues.find((i) => i.identifier === "WID-12")).toMatchObject({ state: "Done", labels: ["bug"] });
    await t.claim("WID-3", "started");
    await t.merged("WID-3", 42, "merged");
    expect(issues.find((i) => i.identifier === "WID-3")!.state).toBe("Done");
  });

  it("marks an issue ready with the label, or by moving it to the ready state", async () => {
    const { t, issues } = linear();
    await t.markReady("WID-5", "build it");
    expect(issues.find((i) => i.identifier === "WID-5")!.labels).toEqual(["ready"]);
    const byState = linear({ ready: { state: "Todo" } });
    byState.issues.find((i) => i.identifier === "WID-5")!.state = "Done";
    await byState.t.markReady("WID-5", "build it");
    expect(byState.issues.find((i) => i.identifier === "WID-5")!.state).toBe("Todo");
  });

  it("lists the next list from its state in Linear's own order, or from a label, and nothing without either", async () => {
    const { t, issues, issue } = linear({ next: { state: "Next" } });
    issues.push(issue(20, "Later one", "Next", []), issue(21, "Later two", "Next", []), issue(22, "Elsewhere", "Next", [], "OPS"));
    expect((await t.next()).map((i) => i.id)).toEqual(["WID-21", "WID-20"]);
    const byLabel = linear({ next: { label: "next" } });
    byLabel.labels.push({ id: "l-next", name: "next", team: { id: "t-wid" } });
    byLabel.issues.push(byLabel.issue(30, "Lined up", "Todo", ["next"]));
    expect((await byLabel.t.next()).map((i) => i.id)).toEqual(["WID-30"]);
    expect(await linear({ next: undefined }).t.next()).toEqual([]);
  });

  it("lists every open issue of the team, oldest first, with what blocks it and its open sub-issues", async () => {
    const { t, issues, relations, issue, calls } = linear();
    issues.push(issue(8, "Shipped already", "Done", []), issue(9, "Part one", "Todo", [], "WID"), issue(10, "Part two", "Done", []), issue(11, "Dropped", "Canceled", []), issue(13, "Said twice", "Duplicate", []));
    issues.find((i) => i.identifier === "WID-9")!.parent = "WID-5";
    issues.find((i) => i.identifier === "WID-10")!.parent = "WID-5";
    relations.push({ type: "blocks", from: "WID-3", to: "WID-12" }, { type: "blocks", from: "WID-8", to: "WID-12" }, { type: "related", from: "WID-9", to: "WID-12" });
    const open = await t.open();
    expect(open.map((i) => [i.id, i.blockedBy, i.openChildren])).toEqual([
      ["WID-3", [], []],
      ["WID-5", [], ["WID-9"]],
      ["WID-9", [], []],
      ["WID-12", ["WID-3"], []],
    ]);
    expect(open.find((i) => i.id === "WID-12")).toMatchObject({ body: "About add a version endpoint", labels: ["ready", "bug"], url: "https://linear.example.com/acme/issue/WID-12" });
    const pages = calls.filter((c) => c.op === "Open");
    expect(pages.map((c) => c.variables.after)).toEqual([null, "2"]);
  });

  it("marks an issue to build: the ready label or the ready state, and no plan label", async () => {
    const fake = fakeLinear();
    fake.labels.push({ id: "l-plan", name: "shogun:plan", team: { id: "t-wid" } });
    const { t, issues, calls } = linear({ plan: "shogun:plan" }, fake);
    issues.find((i) => i.identifier === "WID-5")!.labels = ["shogun:plan"];
    await t.mark("WID-5", "ready", "queued to build");
    expect(issues.find((i) => i.identifier === "WID-5")!.labels).toEqual(["ready"]);
    expect(calls.filter((c) => c.op === "Comment").map((c) => (c.variables.input as { body: string }).body)).toEqual(["queued to build"]);
    const byState = linear({ ready: { state: "Todo" } });
    byState.issues.find((i) => i.identifier === "WID-5")!.state = "In Progress";
    await byState.t.mark("WID-5", "ready", "queued to build");
    expect(byState.issues.find((i) => i.identifier === "WID-5")).toMatchObject({ state: "Todo", labels: [] });
  });

  it("marks an issue to plan, making the plan label in the team once", async () => {
    const { t, issues, labels, calls } = linear({ plan: "shogun:plan" });
    await t.mark("WID-12", "plan", "queued to plan");
    expect(issues.find((i) => i.identifier === "WID-12")!.labels).toEqual(["bug", "shogun:plan"]);
    expect(labels.at(-1)).toEqual({ id: "l-shogun:plan", name: "shogun:plan", team: { id: "t-wid" } });
    await t.mark("WID-3", "plan", "queued to plan");
    expect(issues.find((i) => i.identifier === "WID-3")!.labels).toEqual(["shogun:plan"]);
    expect(calls.filter((c) => c.op === "Label")).toHaveLength(1);
    await expect(linear().t.mark("WID-3", "plan", "x")).rejects.toThrow("no plan label is set");
  });

  it("takes an issue off the queue: no ready or plan label, and the backlog when ready is a state", async () => {
    const { t, issues } = linear({ plan: "shogun:plan" });
    await t.mark("WID-12", "off", "taken off the queue");
    expect(issues.find((i) => i.identifier === "WID-12")).toMatchObject({ state: "Todo", labels: ["bug"] });
    const byState = linear({ ready: { state: "Todo" } });
    await byState.t.mark("WID-5", "off", "taken off the queue");
    expect(byState.issues.find((i) => i.identifier === "WID-5")!.state).toBe("Backlog");
  });

  it("plans nothing: the planner works through GitHub", async () => {
    expect(await linear().t.toPlan()).toEqual([]);
  });

  it("makes the ready label once, in the team, and checks the states exist", async () => {
    const fake = fakeLinear();
    fake.labels.splice(0, 1);
    const { t } = linear({ ready: { label: "shogun:ready" } }, fake);
    expect(await t.setup()).toEqual(["shogun:ready"]);
    expect(fake.labels.at(-1)).toEqual({ id: "l-shogun:ready", name: "shogun:ready", team: { id: "t-wid" } });
    expect(await t.setup()).toEqual([]);
    await expect(linear({ states: { working: "Doing", review: "In Review" } }).t.setup()).rejects.toThrow('the team WID has no state "Doing"');
  });

  it("says what is wrong with an unknown team, a missing issue or a refused key, without the key", async () => {
    await expect(linear({ team: "NOPE" }).t.ready()).resolves.toEqual([]);
    await expect(linear({ team: "NOPE" }).t.setup()).rejects.toThrow("no team with the key NOPE");
    await expect(linear().t.claim("WID-99", "x")).rejects.toThrow("WID-99 was not found in the team WID");
    const refused = linear({}, fakeLinear({ key: "another" }));
    const error = await refused.t.ready().catch((e: Error) => e.message);
    expect(error).toBe("linear: Authentication required, not authenticated");
    expect(error).not.toContain(KEY);
    // A refused key or an outage is not a missing issue: the real cause reaches the caller.
    await expect(refused.t.issue("WID-3")).rejects.toThrow("Authentication required");
    await expect(refused.t.claim("WID-3", "x")).rejects.toThrow("Authentication required");
    await expect(linear({}, fakeLinear({ down: true })).t.claim("WID-3", "x")).rejects.toThrow("Service unavailable");
    await expect(linear().t.issue("WID-99")).resolves.toBeNull();
  });

  it("takes the team's ready label whatever its case, and makes no second one", async () => {
    const fake = fakeLinear({ readyLabel: "Ready" });
    const { t, calls } = linear({}, fake);
    expect(await t.setup()).toEqual([]);
    expect(calls.map((c) => c.op)).not.toContain("Label");
    expect(fake.labels.filter((l) => l.name.toLowerCase() === "ready" && l.team?.id === "t-wid")).toHaveLength(1);
    expect((await t.ready()).map((i) => i.id)).toEqual(["WID-3", "WID-12"]);
  });

  it("checks the key and the team for doctor", async () => {
    expect(await linear().t.checks()).toEqual([
      { name: "linear key", ok: true, detail: "the key works" },
      { name: "linear team", ok: true, detail: "WID Widgets" },
    ]);
    const [key] = await linear({}, fakeLinear({ key: "another" })).t.checks();
    expect(key).toMatchObject({ name: "linear key", ok: false });
    const [, team] = await linear({ team: "NOPE" }).t.checks();
    expect(team).toMatchObject({ name: "linear team", ok: false, detail: "linear: no team with the key NOPE that this API key can see" });
  });
});

describe("a Linear setup", () => {
  it("needs the team's key in the config", () => {
    expect(ConfigSchema.safeParse({ tracker: { kind: "linear" } }).success).toBe(false);
    expect(ConfigSchema.parse({ tracker: { kind: "linear", team: "WID" } }).tracker).toMatchObject({ kind: "linear", team: "WID", readyLabel: "ready" });
    expect(ConfigSchema.parse({}).tracker).not.toHaveProperty("team");
  });

  it("is made without a key, and says the key is missing when it is used", async () => {
    const config = ConfigSchema.parse({ tracker: { kind: "linear", team: "WID" } });
    const tracker = makeTracker("/tmp/widgets", config, env());
    expect(tracker.kind).toBe("linear");
    await expect(tracker.ready()).rejects.toThrow("LINEAR_API_KEY is not set");
    expect(makeTracker("/tmp/widgets", config, env({ LINEAR_API_KEY: KEY })).kind).toBe("linear");
    expect(makeTracker("/tmp/widgets", ConfigSchema.parse({}), env()).kind).toBe("github");
  });

  it("is told by doctor when the key is missing", async () => {
    const offline = async () => ({ code: 1, stdout: "", stderr: "not here" });
    const checks = await runChecks("/tmp", [], ConfigSchema.parse({ tracker: { kind: "linear", team: "WID" } }), env(), "darwin", offline);
    expect(checks.find((c) => c.name === "linear key")).toMatchObject({ ok: false, detail: "LINEAR_API_KEY is not set" });
  });
});

describe("issue identifiers", () => {
  it("show a GitHub number with #, a key as it is", () => {
    expect(issueRef("42")).toBe("#42");
    expect(issueRef("WID-12")).toBe("WID-12");
  });

  it("name branches from the identifier", () => {
    expect(branchFor("WID-12", "Add a version endpoint")).toBe("shogun/wid-12-add-a-version-endpoint");
    expect(branchFor("7", "Add a health endpoint")).toBe("shogun/7-add-a-health-endpoint");
  });

  it("sort oldest first by the number they end with", () => {
    expect(["WID-12", "WID-3", "10", "2"].sort(issueOrder)).toEqual(["2", "WID-3", "10", "WID-12"]);
  });
});
