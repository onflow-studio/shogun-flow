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
    { id: "s-plan", name: "To Plan", type: "unstarted" },
    { id: "s-input", name: "Needs Input", type: "unstarted" },
    { id: "s-planned", name: "Planned", type: "unstarted" },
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
  /** Comments on issues, by identifier, in the order Linear gives them (not by date). */
  const comments = new Map<string, Array<{ body: string; createdAt: string; user: { name: string } | null }>>();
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
        case "Ready":
        case "ToPlan": {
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
        case "Search": {
          const f = variables.filter as { team: { key: { eq: string } }; and: Array<{ title: { containsIgnoreCase: string } }> };
          const found = issues.filter((i) => i.team === f.team.key.eq && f.and.every((w) => i.title.toLowerCase().includes(w.title.containsIgnoreCase.toLowerCase())));
          const at = (i: FakeIssue, type: string) => (stateType(i.state) === type ? "2026-10-02T09:00:00.000Z" : null);
          return { issues: { nodes: found.slice(0, Number(variables.first)).map((i) => ({ ...view(i), state: { type: stateType(i.state), name: i.state }, completedAt: at(i, "completed"), canceledAt: at(i, "canceled") })) } };
        }
        case "Parked": {
          const f = variables.filter as { team: { key: { eq: string } }; state: { name: { in: string[] } } };
          return { issues: { nodes: issues.filter((i) => i.team === f.team.key.eq && f.state.name.in.includes(i.state)).map((i) => ({ ...view(i), state: { type: stateType(i.state), name: i.state } })) } };
        }
        case "Issue": {
          const found = issues.find((i) => i.identifier === variables.id || i.id === variables.id);
          if (!found) return null;
          return { issue: { ...view(found), state: { type: stateType(found.state), name: found.state } } };
        }
        case "Comments": {
          const found = issues.find((i) => i.identifier === variables.id);
          if (!found) return null;
          return { issue: { team: { key: found.team }, comments: { nodes: comments.get(found.identifier) ?? [] } } };
        }
        case "Update":
        case "Describe": {
          const found = issues.find((i) => i.id === variables.id)!;
          const input = variables.input as { stateId?: string; labelIds?: string[]; description?: string };
          if (input.description !== undefined) found.description = input.description;
          if (input.stateId) found.state = states.find((s) => s.id === input.stateId)!.name;
          if (input.labelIds) found.labels = input.labelIds.map((id) => labels.find((l) => l.id === id)!.name);
          return { issueUpdate: { success: true } };
        }
        case "Create": {
          const input = variables.input as { teamId: string; title: string; description: string; stateId?: string };
          const team = input.teamId === "t-wid" ? "WID" : "OPS";
          // Without a state, the team's default one: here Todo, which can be the ready state.
          const made = issue(Math.max(...issues.filter((i) => i.team === team).map((i) => i.number)) + 1, input.title, input.stateId ? states.find((s) => s.id === input.stateId)!.name : "Todo", [], team);
          made.description = input.description;
          issues.push(made);
          return { issueCreate: { success: true, issue: view(made) } };
        }
        case "Comment":
          return { commentCreate: { success: true } };
        case "Relations": {
          const found = issues.find((i) => i.id === variables.id)!;
          const nodes = relations.filter((r) => r.from === found.identifier).map((r) => ({ type: r.type, relatedIssue: { id: issues.find((i) => i.identifier === r.to)!.id } }));
          return { issue: { relations: { nodes } } };
        }
        case "Relate": {
          const input = variables.input as { issueId: string; relatedIssueId: string; type: string };
          const from = issues.find((i) => i.id === input.issueId)!;
          relations.push({ type: input.type, from: from.identifier, to: issues.find((i) => i.id === input.relatedIssueId)!.identifier });
          // Linear moves an issue marked a duplicate to the team's duplicate state on its own.
          const dup = input.type === "duplicate" ? states.find((st) => st.type === "duplicate") : undefined;
          if (dup) from.state = dup.name;
          return { issueRelationCreate: { success: true } };
        }
      }
      throw new Error(`the fake does not know ${op}`);
    })();
    if (data === null) return Response.json({ errors: [{ message: "Entity not found: Issue" }] });
    return Response.json({ data });
  };
  return { fetch, calls, issues, labels, relations, issue, comments, states };
}

const OPTIONS: LinearOptions = { team: "WID", ready: { label: "ready" }, states: { working: "In Progress", review: "In Review" }, comments: true, waiting: { label: "waiting" } };

/** The fake with the team's plan label already made. */
function withPlanLabel() {
  const fake = fakeLinear();
  fake.labels.push({ id: "l-plan", name: "shogun:plan", team: { id: "t-wid" } });
  return fake;
}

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
    expect(await t.issue("WID-12")).toMatchObject({ id: "WID-12", body: "About add a version endpoint", labels: ["ready", "bug"], closed: false });
    expect(await t.issue("OPS-7")).toBeNull();
    expect(await t.issue("WID-99")).toBeNull();
  });

  it("says an issue in a done, cancelled or duplicate state is closed", async () => {
    const { t, issues, issue } = linear();
    issues.push(issue(8, "Shipped already", "Done", []), issue(11, "Dropped", "Canceled", []), issue(13, "Said twice", "Duplicate", []));
    for (const id of ["WID-8", "WID-11", "WID-13"]) expect((await t.issue(id))?.closed).toBe(true);
  });

  it("files a new issue in the configured team, in its backlog, with no label", async () => {
    const { t, calls } = linear();
    const made = await t.create("Pause the exam timer when the tab is hidden", "Done when: it pauses.");
    expect(made).toEqual({ id: "WID-13", title: "Pause the exam timer when the tab is hidden", body: "Done when: it pauses.", url: "https://linear.example.com/acme/issue/WID-13", labels: [] });
    expect(calls.find((c) => c.op === "Create")!.variables).toEqual({ input: { teamId: "t-wid", title: "Pause the exam timer when the tab is hidden", description: "Done when: it pauses.", stateId: "s-backlog" } });
    expect(await t.issue("WID-13")).toMatchObject({ title: "Pause the exam timer when the tab is hidden", state: "Backlog" });
  });

  it("files a new issue on no queue whatever the team's default state: never in the ready state or the plan state", async () => {
    // Ready as a state: the backlog, never Todo, the team's default for a new issue.
    const ready = linear({ ready: { state: "Todo" } });
    await ready.t.create("Add a dark mode", "Done when: it follows the system.");
    expect((ready.calls.find((c) => c.op === "Create")!.variables.input as { stateId: string }).stateId).toBe("s-backlog");
    expect((await ready.t.ready()).map((i) => i.id)).not.toContain("WID-13");
    // With no backlog state, a not started state other than ready and the plan state.
    const fake = fakeLinear();
    fake.states.splice(fake.states.findIndex((s) => s.type === "backlog"), 1);
    const noBacklog = linear({ ready: { state: "Todo" }, planState: "To Plan" }, fake);
    await noBacklog.t.create("Add a dark mode", "x");
    expect((noBacklog.calls.find((c) => c.op === "Create")!.variables.input as { stateId: string }).stateId).toBe("s-input");
    // Ready as a label: the backlog too, and no label.
    const label = linear({ ready: { label: "ready" } });
    const made = await label.t.create("Add a dark mode", "x");
    expect((label.calls.find((c) => c.op === "Create")!.variables.input as { stateId: string }).stateId).toBe("s-backlog");
    expect(made.labels).toEqual([]);
  });

  it("comments on any issue of the team, even with comments off, and on no other team's", async () => {
    const { t, calls } = linear({ comments: false });
    await t.comment("WID-5", "Filed WID-13 for the part this leaves out.");
    expect(calls.filter((c) => c.op === "Comment").map((c) => c.variables)).toEqual([{ input: { issueId: "uuid-WID-5", body: "Filed WID-13 for the part this leaves out." } }]);
    await expect(t.comment("OPS-7", "x")).rejects.toThrow("OPS-7 was not found in the team WID");
  });

  it("searches the team's titles in any state, word by word ignoring case, and says when a closed one closed", async () => {
    const { t, calls, issues, issue } = linear();
    issues.push(issue(8, "Bump vite to 8.3", "Done", []));
    const found = await t.search("  bump   VITE ", 10);
    const call = calls.find((c) => c.op === "Search")!;
    expect(call.variables).toEqual({ filter: { team: { key: { eq: "WID" } }, and: [{ title: { containsIgnoreCase: "bump" } }, { title: { containsIgnoreCase: "VITE" } }] }, first: 10 });
    expect(found).toEqual([{ id: "WID-8", title: "Bump vite to 8.3", body: "About bump vite to 8.3", url: "https://linear.example.com/acme/issue/WID-8", labels: [], state: "Done", closed: true, closedAt: Date.parse("2026-10-02T09:00:00.000Z") }]);
    expect((await t.search("version", 10))[0]).toMatchObject({ id: "WID-12", state: "Todo", closed: false, closedAt: null });
    // At most six words go to Linear; no word at all is refused before asking.
    await t.search("a b c d e f g h", 5);
    expect((calls.at(-1)!.variables.filter as { and: unknown[] }).and).toHaveLength(6);
    await expect(t.search("   ", 5)).rejects.toThrow("a search needs at least one word");
  });

  it("reads the issues in the parking states the config names, whatever their type, and asks nothing with none", async () => {
    const fake = fakeLinear();
    fake.states.push({ id: "s-later", name: "Later", type: "backlog" }, { id: "s-wont", name: "Won't Do", type: "canceled" });
    fake.issues.push(fake.issue(20, "Rewrite in Rust", "Won't Do", []), fake.issue(21, "Add themes", "Later", []), fake.issue(22, "Wait for the API", "Waiting", []));
    const { t, calls } = linear({ later: { state: "later" }, wontDo: { state: "Won't Do" }, waiting: { label: "waiting" } }, fake);
    const parked = await t.parked();
    expect(calls.find((c) => c.op === "Parked")!.variables).toEqual({ filter: { team: { key: { eq: "WID" } }, state: { name: { in: ["Later", "Won't Do"] } } } });
    expect(parked.map((i) => [i.id, i.state])).toEqual([
      ["WID-20", "Won't Do"],
      ["WID-21", "Later"],
    ]);
    const none = linear();
    expect(await none.t.parked()).toEqual([]);
    expect(none.calls).toEqual([]);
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

  it("closes a duplicate: the duplicate relation first, which moves it to the duplicate state, then the note as a comment", async () => {
    const { t, issues, calls, relations, states } = linear({ comments: false });
    states.push({ id: "s-dup", name: "Duplicate", type: "duplicate" }, { id: "s-cancel", name: "Canceled", type: "canceled" });
    await t.close("WID-5", "Duplicate of WID-12.", "WID-12");
    expect(relations).toEqual([{ type: "duplicate", from: "WID-5", to: "WID-12" }]);
    expect(calls.find((c) => c.op === "Relate")!.variables).toEqual({ input: { issueId: "uuid-WID-5", relatedIssueId: "uuid-WID-12", type: "duplicate" } });
    expect(issues.find((i) => i.identifier === "WID-5")!.state).toBe("Duplicate");
    // Linear moved it already: no state update of its own.
    expect(calls.some((c) => c.op === "Update")).toBe(false);
    expect(calls.find((c) => c.op === "Comment")!.variables).toEqual({ input: { issueId: "uuid-WID-5", body: "Duplicate of WID-12." } });
  });

  it("closes a duplicate that already has its relation: no second relation, and the state moved when Linear did not", async () => {
    const { t, issues, calls, relations, states } = linear();
    states.push({ id: "s-dup", name: "Duplicate", type: "duplicate" });
    relations.push({ type: "duplicate", from: "WID-5", to: "WID-12" });
    await t.close("WID-5", "Duplicate of WID-12.", "WID-12");
    expect(calls.some((c) => c.op === "Relate")).toBe(false);
    expect(relations).toHaveLength(1);
    expect(calls.find((c) => c.op === "Update")!.variables).toEqual({ id: "uuid-WID-5", input: { stateId: "s-dup" } });
    expect(issues.find((i) => i.identifier === "WID-5")!.state).toBe("Duplicate");
  });

  it("closes an issue with no original to the cancelled state, never the duplicate one", async () => {
    const { t, issues, calls, states } = linear({ comments: false });
    states.push({ id: "s-dup", name: "Duplicate", type: "duplicate" }, { id: "s-cancel", name: "Canceled", type: "canceled" });
    await t.close("WID-5", "The owner dropped this issue from shogun-flow's board.");
    expect(calls.some((c) => c.op === "Relations" || c.op === "Relate")).toBe(false);
    expect(issues.find((i) => i.identifier === "WID-5")!.state).toBe("Canceled");
    expect(calls.find((c) => c.op === "Comment")!.variables).toEqual({ input: { issueId: "uuid-WID-5", body: "The owner dropped this issue from shogun-flow's board." } });
  });

  it("closes the owner's task to the completed state, the note always said, and refuses when the team has none", async () => {
    const { t, issues, calls } = linear({ comments: false });
    await t.complete("WID-5", "The owner did this task.");
    expect(issues.find((i) => i.identifier === "WID-5")!.state).toBe("Done");
    expect(calls.find((c) => c.op === "Comment")!.variables).toEqual({ input: { issueId: "uuid-WID-5", body: "The owner did this task." } });
    const none = fakeLinear();
    none.states.splice(none.states.findIndex((s) => s.type === "completed"), 1);
    await expect(linear({}, none).t.complete("WID-12", "done")).rejects.toThrow("the team WID has no completed state");
  });

  it("takes one label off the owner's task, in any case, and comments only when told to", async () => {
    const { t, issues, labels, calls } = linear({ comments: false });
    labels.push({ id: "l-human", name: "Human Task", team: { id: "t-wid" } });
    issues.find((i) => i.identifier === "WID-12")!.labels = ["bug", "Human Task"];
    await t.unlabel("WID-12", "human task", "Back to the backlog.");
    expect(issues.find((i) => i.identifier === "WID-12")).toMatchObject({ state: "Todo", labels: ["bug"] });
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

  it("takes the later and won't-do labels off an issue queued or lined up again, so it never reads as set aside and queued", async () => {
    const withLabels = () => {
      const fake = fakeLinear();
      fake.labels.push({ id: "l-later", name: "later", team: { id: "t-wid" } }, { id: "l-wont", name: "wont-do", team: { id: "t-wid" } }, { id: "l-next", name: "next", team: { id: "t-wid" } }, { id: "l-plan", name: "shogun:plan", team: { id: "t-wid" } });
      return fake;
    };
    const labelsOf = (x: ReturnType<typeof linear>, id: string) => x.issues.find((i) => i.identifier === id)!.labels;
    const opts = { plan: "shogun:plan", later: { label: "later" }, wontDo: { label: "wont-do" }, next: { label: "next" } };
    const a = linear(opts, withLabels());
    await a.t.mark("WID-5", "later", "set aside");
    expect(labelsOf(a, "WID-5")).toContain("later");
    await a.t.mark("WID-5", "wont-do", "dropped");
    expect(labelsOf(a, "WID-5")).toContain("wont-do");
    expect(labelsOf(a, "WID-5")).not.toContain("later");
    for (const as of ["ready", "plan", "next"] as const) {
      const x = linear(opts, withLabels());
      await x.t.mark("WID-5", "later", "set aside");
      await x.t.mark("WID-5", as, "back in");
      expect(labelsOf(x, "WID-5")).not.toContain("later");
    }
    const byState = linear({ ...opts, ready: { state: "Todo" } }, withLabels());
    await byState.t.mark("WID-5", "wont-do", "dropped");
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

  it("lists the issues to plan by the plan label, oldest first, with what holds them, or nothing without a label", async () => {
    // Linear's labels ignore case: the label named "Shogun:Plan" in the config is the team's "shogun:plan".
    const { t, issues, relations } = linear({ plan: "Shogun:Plan" }, withPlanLabel());
    issues.find((i) => i.identifier === "WID-12")!.labels = ["shogun:plan"];
    issues.find((i) => i.identifier === "WID-5")!.labels = ["shogun:plan"];
    issues.find((i) => i.identifier === "OPS-7")!.labels = ["shogun:plan"];
    relations.push({ type: "blocks", from: "WID-3", to: "WID-12" });
    expect((await t.toPlan()).map((i) => [i.id, i.blockedBy])).toEqual([["WID-5", []], ["WID-12", ["WID-3"]]]);
    expect(await linear().t.toPlan()).toEqual([]);
  });

  it("lists the issues to plan by the plan state when one is set, whatever their labels", async () => {
    const { t, issues } = linear({ plan: "shogun:plan", planState: "to plan" }, withPlanLabel());
    issues.find((i) => i.identifier === "WID-12")!.state = "To Plan";
    issues.find((i) => i.identifier === "WID-3")!.labels = ["shogun:plan"];
    expect((await t.toPlan()).map((i) => i.id)).toEqual(["WID-12"]);
  });

  it("marks an issue to plan with the plan state: it moves there and loses the ready label", async () => {
    const { t, issues, calls } = linear({ plan: "shogun:plan", planState: "To Plan" });
    await t.mark("WID-12", "plan", "queued to plan");
    expect(issues.find((i) => i.identifier === "WID-12")).toMatchObject({ state: "To Plan", labels: ["bug"] });
    expect(calls.filter((c) => c.op === "Label")).toHaveLength(0);
  });

  it("takes an issue out of the plan state on any other move, never back into it", async () => {
    const at = (fake: ReturnType<typeof linear>, id: string) => fake.issues.find((i) => i.identifier === id)!;
    const byLabel = linear({ plan: "shogun:plan", planState: "To Plan" });
    at(byLabel, "WID-5").state = "To Plan";
    await byLabel.t.mark("WID-5", "ready", "queued to build");
    expect(at(byLabel, "WID-5")).toMatchObject({ state: "Backlog", labels: ["ready"] });
    at(byLabel, "WID-12").state = "To Plan";
    await byLabel.t.mark("WID-12", "off", "taken off");
    expect(at(byLabel, "WID-12")).toMatchObject({ state: "Backlog", labels: ["bug"] });
    // An issue elsewhere stays where it is.
    await byLabel.t.mark("WID-3", "off", "taken off");
    expect(at(byLabel, "WID-3").state).toBe("Todo");
    // With ready a state, the plan state is never the backlog an issue taken off goes to.
    const byState = linear({ ready: { state: "Todo" }, planState: "Backlog" });
    at(byState, "WID-5").state = "Backlog";
    await byState.t.mark("WID-5", "off", "taken off");
    expect(at(byState, "WID-5").state).toBe("To Plan");
    await byState.t.mark("WID-12", "ready", "queued to build");
    expect(at(byState, "WID-12").state).toBe("Todo");
  });

  it("takes the plan label off when a run claims the issue", async () => {
    const { t, issues } = linear({ plan: "shogun:plan" }, withPlanLabel());
    issues.find((i) => i.identifier === "WID-5")!.labels = ["shogun:plan", "bug"];
    await t.claim("WID-5", "started");
    expect(issues.find((i) => i.identifier === "WID-5")).toMatchObject({ state: "In Progress", labels: ["bug"] });
  });

  it("writes the planner's plan as the issue's description, with no comment", async () => {
    const { t, issues, calls } = linear();
    await t.describe("WID-12", "Add it.\n\n## What to do\n\n1. Add the route.");
    expect(issues.find((i) => i.identifier === "WID-12")!.description).toBe("Add it.\n\n## What to do\n\n1. Add the route.");
    expect(calls.find((c) => c.op === "Describe")!.variables).toEqual({ id: "uuid-WID-12", input: { description: "Add it.\n\n## What to do\n\n1. Add the route." } });
    expect(calls.map((c) => c.op)).not.toContain("Comment");
    await expect(t.describe("OPS-7", "x")).rejects.toThrow("OPS-7 was not found in the team WID");
  });

  it("reads an issue's comments oldest first, with their author and day, the last 20 under 8000 characters", async () => {
    const { t, comments } = linear();
    expect(await t.comments("WID-12")).toBe("(no comments)");
    comments.set("WID-12", [
      { body: "Keep it to one route. ", createdAt: "2026-10-02T09:00:00.000Z", user: { name: "Ann" } },
      { body: "Which path?", createdAt: "2026-10-01T09:00:00.000Z", user: null },
    ]);
    expect(await t.comments("WID-12")).toBe("someone, 2026-10-01:\nWhich path?\n\nAnn, 2026-10-02:\nKeep it to one route.");
    comments.set("WID-3", Array.from({ length: 25 }, (_, i) => ({ body: `comment ${i}`, createdAt: `2026-10-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`, user: { name: "Ann" } })));
    const many = await t.comments("WID-3");
    expect(many.startsWith("(5 older comments left out)\n\nAnn, 2026-10-06:\ncomment 5")).toBe(true);
    expect(many.endsWith("comment 24")).toBe(true);
    comments.set("WID-5", Array.from({ length: 4 }, (_, i) => ({ body: `${i}`.repeat(3000), createdAt: `2026-10-0${i + 1}T00:00:00.000Z`, user: { name: "Ann" } })));
    const long = await t.comments("WID-5");
    expect(long.length).toBeLessThan(8100);
    expect(long.startsWith("(2 older comments left out)")).toBe(true);
    await expect(t.comments("OPS-7")).rejects.toThrow("OPS-7 was not found in the team WID");
  });

  it("moves an issue at its plan's end: planned to the planned state, blocked to needs input, nothing when unset", async () => {
    const at = (fake: ReturnType<typeof linear>, id: string) => fake.issues.find((i) => i.identifier === id)!;
    const plain = linear({ plan: "shogun:plan" });
    expect(await plain.t.planEnded("WID-12", "planned", "x")).toBe("none");
    expect(await plain.t.planEnded("WID-12", "blocked", "x")).toBe("none");
    expect(plain.calls.map((c) => c.op)).not.toContain("Update");
    const moved = linear({ plan: "shogun:plan", plannedState: "Planned", needsInputState: "Needs Input" }, withPlanLabel());
    at(moved, "WID-12").labels = ["ready", "shogun:plan"];
    expect(await moved.t.planEnded("WID-12", "planned", "the plan is written")).toBe("moved");
    expect(at(moved, "WID-12")).toMatchObject({ state: "Planned", labels: [] });
    expect(await moved.t.planEnded("WID-5", "blocked", "the planner needs you")).toBe("moved");
    expect(at(moved, "WID-5").state).toBe("Needs Input");
    const queued = linear({ ready: { state: "Todo" }, plannedState: "todo" });
    at(queued, "WID-5").state = "In Progress";
    expect(await queued.t.planEnded("WID-5", "planned", "the plan is written")).toBe("ready");
    expect(at(queued, "WID-5").state).toBe("Todo");
  });

  it("checks the planning states exist when they are set", async () => {
    await expect(linear({ planState: "To Plan", plannedState: "Planned", needsInputState: "Needs Input" }).t.setup()).resolves.toEqual([]);
    await expect(linear({ planState: "Planning" }).t.setup()).rejects.toThrow('the team WID has no state "Planning"');
    await expect(linear({ needsInputState: "Waiting on you" }).t.setup()).rejects.toThrow('no state "Waiting on you"');
    const [, team] = await linear({ plannedState: "Specced" }).t.checks();
    expect(team).toMatchObject({ name: "linear team", ok: false, detail: expect.stringContaining('no state "Specced"') });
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

  it("takes the planning states from the config", async () => {
    const config = ConfigSchema.parse({ tracker: { kind: "linear", team: "WID", planState: "To Plan", plannedState: "Todo", needsInputState: "Needs Input" } });
    expect(config.tracker).toMatchObject({ planState: "To Plan", plannedState: "Todo", needsInputState: "Needs Input" });
    const fake = fakeLinear();
    fake.issues.find((i) => i.identifier === "WID-5")!.state = "To Plan";
    const tracker = new LinearTracker(KEY, () => ({ ...OPTIONS, planState: config.tracker.planState }), fake.fetch, ENDPOINT);
    expect((await tracker.toPlan()).map((i) => i.id)).toEqual(["WID-5"]);
    expect(ConfigSchema.parse({ tracker: { kind: "linear", team: "WID" } }).tracker).not.toHaveProperty("planState");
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

describe("Linear out of reach", () => {
  it("fails with fetch's own error, marked as one to expect: a line in the log, no stack", async () => {
    const { isExpected, isQuiet } = await import("../src/log.ts");
    const t = new LinearTracker(KEY, () => OPTIONS, async () => Promise.reject(new TypeError("fetch failed")), ENDPOINT);
    const e = await t.ready().catch((x: Error) => x);
    expect(e).toBeInstanceOf(TypeError);
    expect([(e as Error).message, isExpected(e), isQuiet(e)]).toEqual(["fetch failed", true, false]);
  });
});
