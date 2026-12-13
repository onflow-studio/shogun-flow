// Linear as the tracker, through its GraphQL API. The API key (LINEAR_API_KEY) comes from the
// environment or the secret store, read on every call so a key set on the board applies at once;
// never from the config file, and never in a message or an error. Work
// comes from one team; an issue is ready when it carries the ready label, or when it is in the
// workflow state named as ready. Claim and hand-over move the issue's state and comment on it.
// The planner's session cannot reach Linear, so the daemon reads the issue's comments for it and
// writes the plan it gives back into the description. Pull requests stay with the code host.
import type { Check } from "../checks.ts";
import { PassCancelled, passWait } from "../core/pass.ts";
import type { Issue, Tracker } from "../core/types.ts";
import { expected } from "../log.ts";
import { commentsText } from "./comments.ts";

export const LINEAR_API_KEY_ENV = "LINEAR_API_KEY";
export const LINEAR_ENDPOINT = "https://api.linear.app/graphql";

export interface LinearOptions {
  /** The team's key, the prefix of its issues' identifiers (`ENG` in `ENG-123`). */
  team: string;
  /** What ready means: carrying a label, or being in a workflow state. */
  ready: { label: string } | { state: string };
  /** The states a claimed issue and a handed-over one move to. */
  states: { working: string; review: string };
  /** Whether a run's start and end are also written as comments on the issue. */
  comments: boolean;
  /** The label that queues an issue to be planned, when the board marks one; made in the team when missing. */
  plan?: string;
  /** The workflow state that queues an issue to be planned, instead of the plan label. */
  planState?: string;
  /** The state an issue moves to when its planner ends `PLAN READY`; the ready state queues it to build. */
  plannedState?: string;
  /** The state an issue moves to when its planner ends `PLAN BLOCKED`. */
  needsInputState?: string;
  /** A parked issue: the state it moves to, or the label it carries (made in the team when missing). */
  waiting: { state: string } | { label: string };
  /** The "next" list: a workflow state, or a label, whose issues are pulled into the queue as it empties. */
  next?: { state: string } | { label: string };
  /** The product manager's accepted moves: a state each, or a label (made in the team when missing). */
  later?: { state: string } | { label: string };
  wontDo?: { state: string } | { label: string };
}

export const LINEAR_STATES = { working: "In Progress", review: "In Review" };

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface LinearIssue {
  id: string;
  identifier: string;
  number: number;
  title: string;
  description: string | null;
  url: string;
  labels: { nodes: Array<{ id: string; name: string }> };
  /** The estimate in points, when the team sets one. */
  estimate?: number | null;
  team?: { key: string };
  state?: { type: string; name?: string };
  completedAt?: string | null;
  canceledAt?: string | null;
}

/** An issue as `open()` reads it: what blocks it, and its sub-issues, with whether each is still open. */
interface LinearOpenIssue extends LinearIssue {
  state: { type: string; name?: string };
  children: { nodes: Array<{ identifier: string; state: { type: string } }> };
  inverseRelations: { nodes: Array<{ type: string; issue: { identifier: string; state: { type: string } } }> };
}

interface LinearTeam {
  id: string;
  key: string;
  name: string;
  states: { nodes: Array<{ id: string; name: string; type: string }> };
}

const ISSUE = "id identifier number title description url estimate labels { nodes { id name } }";
/** Issues that are done, cancelled or closed as a duplicate (Linear's own state type) never come back to the queue. */
const CLOSED_TYPES = ["completed", "canceled", "duplicate"];
const OPEN = { type: { nin: CLOSED_TYPES } };

const DONE = new Set(CLOSED_TYPES);
/** Per page of `open()`, and per issue's sub-issues and relations: small enough for Linear's query complexity limit. */
const OPEN_PAGE = 50;
const LINKED = 25;
const LINKED_FIELDS = "identifier state { type }";
/** An issue's sub-issues and the relations on it, read with `ready()` and `open()`: what it waits for. */
const LINKS = `children(first: ${LINKED}) { nodes { ${LINKED_FIELDS} } } inverseRelations(first: ${LINKED}) { nodes { type issue { ${LINKED_FIELDS} } } }`;
/** What every issue is read with, past `ISSUE`: its state's type and name, and its links. */
const WITH_STATE = `state { type name } ${LINKS}`;
const isOpen = (s: { type: string }) => !DONE.has(s.type);
/** An issue with what it waits for: the open issues that block it, and its open sub-issues. */
function withLinks(i: LinearOpenIssue): Issue {
  return {
    ...toIssue(i),
    ...(i.state.name ? { state: i.state.name } : {}),
    blockedBy: i.inverseRelations.nodes.filter((r) => r.type === "blocks" && isOpen(r.issue.state)).map((r) => r.issue.identifier),
    openChildren: i.children.nodes.filter((c) => isOpen(c.state)).map((c) => c.identifier),
  };
}

function toIssue(i: LinearIssue): Issue {
  return { id: i.identifier, title: i.title, body: i.description ?? "", url: i.url, labels: i.labels.nodes.map((l) => l.name), ...(typeof i.estimate === "number" ? { estimate: i.estimate } : {}) };
}

export class LinearTracker implements Tracker {
  readonly kind = "linear";
  private teamFound: LinearTeam | null = null;
  private labelIds = new Map<string, string>();

  constructor(
    private apiKey: string | (() => string | undefined),
    private opts: () => LinearOptions,
    private fetch: Fetch = globalThis.fetch,
    private endpoint = LINEAR_ENDPOINT,
  ) {}

  private key(): string | undefined {
    return typeof this.apiKey === "function" ? this.apiKey() : this.apiKey;
  }

  private async gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const key = this.key();
    if (!key) throw new Error(`${LINEAR_API_KEY_ENV} is not set: ${KEY_FIX}`);
    // In a loop's pass the watchdog gave up on, the request is dropped with the pass.
    const r = await passWait("the Linear API", (cancelled) =>
      this.fetch(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: key },
        body: JSON.stringify({ query, variables }),
        signal: cancelled ? AbortSignal.any([AbortSignal.timeout(30_000), cancelled]) : AbortSignal.timeout(30_000),
      }),
    ).catch((e: unknown) => {
      // Linear out of reach (`fetch failed`, a timeout) is to be expected: one line in the log, no stack.
      throw e instanceof Error && !(e instanceof PassCancelled) ? expected(e) : e;
    });
    const body = (await r.json().catch(() => null)) as { data?: T; errors?: Array<{ message: string }> } | null;
    if (body?.errors?.length) throw new Error(`linear: ${body.errors.map((e) => e.message).join("; ").slice(0, 300)}`);
    if (!r.ok || !body?.data) throw new Error(`linear: HTTP ${r.status}`);
    return body.data;
  }

  /** The configured team with its workflow states, asked once. */
  private async team(): Promise<LinearTeam> {
    const key = this.opts().team;
    if (this.teamFound?.key === key) return this.teamFound;
    const d = await this.gql<{ teams: { nodes: LinearTeam[] } }>(`query Team($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id key name states { nodes { id name type } } } } }`, { key });
    const team = d.teams.nodes[0];
    if (!team) throw new Error(`linear: no team with the key ${key} that this API key can see`);
    this.teamFound = team;
    return team;
  }

  private async stateId(name: string): Promise<string> {
    const team = await this.team();
    const state = team.states.nodes.find((s) => s.name.toLowerCase() === name.toLowerCase());
    if (!state) throw new Error(`linear: the team ${team.key} has no state "${name}": add it in Linear, or name another in shogun.config.json`);
    return state.id;
  }

  /**
   * Where an issue taken off the queue goes when ready is a state: the backlog, else a not started
   * state other than ready, and never the plan state, which would queue it to plan again.
   */
  private async offState(ready: string): Promise<string> {
    const team = await this.team();
    const queues = [ready, this.opts().planState ?? ""].map((n) => n.toLowerCase());
    const other = team.states.nodes.filter((s) => !queues.includes(s.name.toLowerCase()));
    const state = other.find((s) => s.type === "backlog") ?? other.find((s) => s.type === "unstarted");
    if (!state) throw new Error(`linear: the team ${team.key} has no backlog state to take an issue off the queue to`);
    return state.name;
  }

  /** A label the team's issues can carry: the team's own, or one of the whole workspace. */
  private async labelId(name: string): Promise<string | null> {
    const key = name.toLowerCase();
    const known = this.labelIds.get(key);
    if (known) return known;
    const team = await this.team();
    // Linear's labels ignore case, as update() does when it removes one: "Ready" is the label "ready".
    const d = await this.gql<{ issueLabels: { nodes: Array<{ id: string; name: string; team: { id: string } | null }> } }>(
      `query Labels($name: String!) { issueLabels(filter: { name: { eqIgnoreCase: $name } }) { nodes { id name team { id } } } }`,
      { name },
    );
    const label = d.issueLabels.nodes.find((l) => l.team?.id === team.id) ?? d.issueLabels.nodes.find((l) => !l.team);
    if (label) this.labelIds.set(key, label.id);
    return label?.id ?? null;
  }

  /** Makes the ready label when ready means a label, and checks that the states it moves issues to exist. */
  async setup(): Promise<string[]> {
    const o = this.opts();
    const team = await this.team();
    await this.checkStates();
    await this.team();
    await this.checkStates();
    if (!("label" in o.ready)) return [];
    return (await this.ensureLabel(o.ready.label, "#00E1FF", "Ready for an agent: shogun-flow starts a run on it")) ? [o.ready.label] : [];
  }

  /** Makes the label in the team when neither the team nor the workspace has it; true when it was made. */
  private async ensureLabel(name: string, color: string, description: string): Promise<boolean> {
    if (await this.labelId(name)) return false;
    const team = await this.team();
    const d = await this.gql<{ issueLabelCreate: { success: boolean; issueLabel: { id: string } | null } }>(
      `mutation Label($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { success issueLabel { id } } }`,
      { input: { name, teamId: team.id, color, description } },
    );
    if (d.issueLabelCreate.issueLabel) this.labelIds.set(name.toLowerCase(), d.issueLabelCreate.issueLabel.id);
    return true;
  }

  /**
   * The ready issues, oldest first, each with what it waits for (its open blockers and sub-issues,
   * read as `open()` reads them): the dispatcher holds a parent until its sub-issues are done.
   */
  async ready(): Promise<Issue[]> {
    const o = this.opts();
    const filter: Record<string, unknown> = { team: { key: { eq: o.team } } };
    if ("label" in o.ready) Object.assign(filter, { labels: { name: { eqIgnoreCase: o.ready.label } }, state: OPEN });
    else filter.state = { name: { eqIgnoreCase: o.ready.state } };
    // The first 50 on purpose: the dispatcher starts a few at a time, and the rest wait for the next pass.
    const d = await this.gql<{ issues: { nodes: LinearOpenIssue[] } }>(`query Ready($filter: IssueFilter) { issues(filter: $filter, first: 50) { nodes { ${ISSUE} ${WITH_STATE} } } }`, { filter });
    return d.issues.nodes.sort((a, b) => a.number - b.number).map(withLinks);
  }

  /**
   * Every open issue of the team (not done, cancelled or a duplicate), oldest first, a page of 50
   * at a time. An issue waits for the open issues that block it (Linear's "blocks" relations, read
   * from the blocked side) and for its open sub-issues; only the first 25 of each are read.
   */
  async open(): Promise<Issue[]> {
    const query = `query Open($filter: IssueFilter, $after: String) { issues(filter: $filter, first: ${OPEN_PAGE}, after: $after) { nodes { ${ISSUE} ${WITH_STATE} } pageInfo { hasNextPage endCursor } } }`;
    const filter = { team: { key: { eq: this.opts().team } }, state: OPEN };
    const found: LinearOpenIssue[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const d: { issues: { nodes: LinearOpenIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await this.gql(query, { filter, after });
      found.push(...d.issues.nodes);
      if (!d.issues.pageInfo.hasNextPage || !d.issues.pageInfo.endCursor) break;
      after = d.issues.pageInfo.endCursor;
    }
    return found
      .filter((i) => isOpen(i.state))
      .sort((a, b) => a.number - b.number)
      .map(withLinks);
  }

  /**
   * To build: the ready state when ready means one, else the ready label; the plan label goes. To
   * plan: the plan state when one is set (the ready label goes), else the plan label, made in the
   * team when missing. Off: neither label and, when ready means a state, the team's backlog (or
   * another not started state). A move that sets no state of its own takes an issue in the plan
   * state out of it, to the backlog, so it is not planned again.
   */
  async mark(issue: string, as: "ready" | "plan" | "off" | "waiting" | "next" | "later" | "wont-do", note: string): Promise<void> {
    const o = this.opts();
    const plan = o.plan ? [o.plan] : [];
    const waitingLabel = "label" in o.waiting ? [o.waiting.label] : [];
    const leave = this.leavePlan();
    // A label an accepted later or won't do left goes with any other move, so the issue never reads as both.
    const laterLabel = o.later ? ("label" in o.later ? [o.later.label] : []) : ["later"];
    const wontDoLabel = o.wontDo ? ("label" in o.wontDo ? [o.wontDo.label] : []) : ["wont-do"];
    const set = [...laterLabel, ...wontDoLabel];
    if (as === "next") {
      const to = o.next ?? { label: "next" };
      if ("label" in to) await this.ensureLabel(to.label, "#D8C8A0", "Lined up: shogun-flow pulls it into the queue as the queue empties");
      await this.update(issue, { ...("state" in to ? { state: to.state } : { add: to.label }), remove: [...this.readyLabel(), ...plan, ...waitingLabel, ...set], leave }, note);
      return;
    }
    if (as === "later" || as === "wont-do") {
      const to = as === "later" ? (o.later ?? { label: "later" }) : (o.wontDo ?? { label: "wont-do" });
      const nextLabel = o.next && "label" in o.next ? [o.next.label] : [];
      if ("label" in to) await this.ensureLabel(to.label, "#3F6674", as === "later" ? "Later: the product manager's move, accepted by the owner" : "Won't do: the product manager's move, accepted by the owner");
      await this.update(issue, { ...("state" in to ? { state: to.state } : { add: to.label }), remove: [...this.readyLabel(), ...plan, ...waitingLabel, ...nextLabel, ...(as === "later" ? wontDoLabel : laterLabel)], leave }, note);
      return;
    }
    if (as === "waiting") {
      if ("label" in o.waiting) await this.ensureLabel(o.waiting.label, "#7FB2C2", "Parked: waits for something outside the repository, probed by shogun-flow");
      await this.update(issue, { ...("state" in o.waiting ? { state: o.waiting.state } : { add: o.waiting.label }), remove: [...this.readyLabel(), ...plan], leave }, note);
      return;
    }
    if (as === "off") {
      await this.update(issue, { ...("state" in o.ready ? { state: await this.offState(o.ready.state) } : {}), remove: [...this.readyLabel(), ...plan], leave }, note);
      return;
    }
    if (as === "ready") {
      await this.update(issue, "label" in o.ready ? { add: o.ready.label, remove: [...plan, ...waitingLabel, ...set], leave } : { state: o.ready.state, remove: [...plan, ...waitingLabel, ...set] }, note);
      return;
    }
    if (o.planState) {
      await this.update(issue, { state: o.planState, remove: [...this.readyLabel(), ...set] }, note);
      return;
    }
    if (!o.plan) throw new Error("linear: no plan label is set (tracker.planLabel)");
    await this.ensureLabel(o.plan, "#B4F0FF", "Rough: a planner writes it up for a builder, and the owner decides");
    await this.update(issue, { add: o.plan, remove: [...this.readyLabel(), ...set] }, note);
  }

  /** With a plan state, how a move that sets no state takes an issue out of it: to the backlog. */
  private leavePlan(): { state: string; to: () => Promise<string> } | undefined {
    const o = this.opts();
    if (!o.planState) return undefined;
    return { state: o.planState, to: () => this.offState("state" in o.ready ? o.ready.state : "") };
  }

  /**
   * The issues to plan, oldest first: those in the plan state when one is set, else the open ones
   * carrying the plan label; each with what it waits for, read as `ready()` reads it, so an issue a
   * blocker holds is planned once the blocker is done.
   */
  async toPlan(): Promise<Issue[]> {
    const o = this.opts();
    const filter: Record<string, unknown> = { team: { key: { eq: o.team } } };
    if (o.planState) filter.state = { name: { eqIgnoreCase: o.planState } };
    else if (o.plan) Object.assign(filter, { labels: { name: { eqIgnoreCase: o.plan } }, state: OPEN });
    else return [];
    const d = await this.gql<{ issues: { nodes: LinearOpenIssue[] } }>(`query ToPlan($filter: IssueFilter) { issues(filter: $filter, first: 50) { nodes { ${ISSUE} ${WITH_STATE} } } }`, { filter });
    return d.issues.nodes.sort((a, b) => a.number - b.number).map(withLinks);
  }

  /** The planner's plan as the issue's whole description; no comment, the run's own events say it. */
  async describe(issue: string, body: string): Promise<void> {
    const found = await this.find(issue);
    if (!found) throw new Error(`linear: ${issue} was not found in the team ${this.opts().team}`);
    await this.gql(`mutation Describe($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`, { id: found.id, input: { description: body } });
  }

  /** The issue's comments for a planner and `shogun-issue view`, as `commentsText` cuts them. */
  async comments(issue: string): Promise<string> {
    const d = await this.gql<{ issue: { team?: { key: string }; comments: { nodes: Array<{ body: string; createdAt: string; user: { name: string } | null }> } } | null }>(
      `query Comments($id: String!) { issue(id: $id) { team { key } comments(first: 100) { nodes { body createdAt user { name } } } } }`,
      { id: issue },
    );
    if (!d.issue || d.issue.team?.key !== this.opts().team) throw new Error(`linear: ${issue} was not found in the team ${this.opts().team}`);
    return commentsText(d.issue.comments.nodes.map((c) => ({ author: c.user?.name ?? null, createdAt: c.createdAt, body: c.body })));
  }

  /** A comment on any issue of the team, posted whatever `comments` says: a run asked for it. */
  async comment(issue: string, body: string): Promise<void> {
    const found = await this.find(issue);
    if (!found) throw new Error(`linear: ${issue} was not found in the team ${this.opts().team}`);
    await this.gql(`mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, { input: { issueId: found.id, body } });
  }

  /**
   * The team's issues in any state whose title holds every word (`containsIgnoreCase`, at most
   * `SEARCH_WORDS` of them), the most recently updated first. Linear matches titles only: the roles
   * search for titles they wrote themselves.
   */
  async search(words: string, limit: number): Promise<Issue[]> {
    const terms = words.split(/\s+/).filter(Boolean).slice(0, SEARCH_WORDS);
    if (!terms.length) throw new Error("linear: a search needs at least one word");
    const filter = { team: { key: { eq: this.opts().team } }, and: terms.map((w) => ({ title: { containsIgnoreCase: w } })) };
    const d = await this.gql<{ issues: { nodes: Array<LinearIssue & { state: { type: string; name: string }; completedAt: string | null; canceledAt: string | null }> } }>(
      `query Search($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE} state { type name } completedAt canceledAt } } }`,
      { filter, first: limit },
    );
    return d.issues.nodes.map((i) => {
      const closed = !isOpen(i.state);
      const at = i.completedAt ?? i.canceledAt;
      return { ...toIssue(i), state: i.state.name, closed, closedAt: closed && at ? Date.parse(at) : null };
    });
  }

  /**
   * The team's issues in the parking states the config names (later, won't do, waiting), whatever
   * type Linear gives them, each named as the team spells it; none named, nothing is asked.
   */
  async parked(): Promise<Issue[]> {
    const o = this.opts();
    const wanted = [o.later, o.wontDo, o.waiting].flatMap((p) => (p && "state" in p ? [p.state.toLowerCase()] : []));
    if (!wanted.length) return [];
    const names = (await this.team()).states.nodes.filter((s) => wanted.includes(s.name.toLowerCase())).map((s) => s.name);
    if (!names.length) return [];
    const d = await this.gql<{ issues: { nodes: Array<LinearIssue & { state: { type: string; name: string } }> } }>(
      `query Parked($filter: IssueFilter) { issues(filter: $filter, first: ${OPEN_PAGE}) { nodes { ${ISSUE} state { type name } } } }`,
      { filter: { team: { key: { eq: o.team } }, state: { name: { in: names } } } },
    );
    return d.issues.nodes.sort((a, b) => a.number - b.number).map((i) => ({ ...toIssue(i), state: i.state.name }));
  }

  /**
   * The planner ended: on `PLAN READY` the issue moves to the planned state, and on `PLAN BLOCKED`
   * to the needs-input state, when set (the plan label and the ready label go). `ready` when the
   * planned state is the ready state: the issue is queued to build.
   */
  async planEnded(issue: string, as: "planned" | "blocked", note: string): Promise<"ready" | "moved" | "none"> {
    const o = this.opts();
    const to = as === "planned" ? o.plannedState : o.needsInputState;
    if (!to) return "none";
    await this.update(issue, { state: to, remove: [...this.readyLabel(), ...(o.plan ? [o.plan] : [])] }, note);
    return as === "planned" && "state" in o.ready && o.ready.state.toLowerCase() === to.toLowerCase() ? "ready" : "moved";
  }

  /** The "next" list in Linear's own order (the team's ranking in the state, `sortOrder`), oldest first where it says nothing. */
  async next(): Promise<Issue[]> {
    const o = this.opts();
    if (!o.next) return [];
    const filter: Record<string, unknown> = { team: { key: { eq: o.team } } };
    if ("label" in o.next) Object.assign(filter, { labels: { name: { eqIgnoreCase: o.next.label } }, state: OPEN });
    else filter.state = { name: { eqIgnoreCase: o.next.state } };
    const d = await this.gql<{ issues: { nodes: Array<LinearOpenIssue & { sortOrder?: number }> } }>(`query Next($filter: IssueFilter) { issues(filter: $filter, first: 50) { nodes { ${ISSUE} sortOrder state { type } ${LINKS} } } }`, { filter });
    return d.issues.nodes.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.number - b.number).map(withLinks);
  }

  /** Null only when Linear says there is no such issue; a refused key or an outage reaches the caller. */
  private async find(id: string): Promise<LinearIssue | null> {
    const d = await this.gql<{ issue: LinearIssue | null }>(`query Issue($id: String!) { issue(id: $id) { ${ISSUE} team { key } state { type name } completedAt canceledAt } }`, { id }).catch((e: Error) => {
      if (/entity not found/i.test(e.message)) return null;
      throw e;
    });
    return d?.issue && d.issue.team?.key === this.opts().team ? d.issue : null;
  }

  async issue(id: string): Promise<Issue | null> {
    const found = await this.find(id);
    if (!found) return null;
    const at = found.completedAt ?? found.canceledAt;
    return { ...toIssue(found), ...(found.state ? { closed: !isOpen(found.state), ...(found.state.name ? { state: found.state.name } : {}), ...(!isOpen(found.state) && at ? { closedAt: Date.parse(at) } : {}) } : {}) };
  }

  /**
   * Moves the issue to `state` (when given; else out of `leave.state` when it is there), adds and
   * removes labels, then comments. `comment`: the note goes on the issue even when comments are off.
   */
  private async update(id: string, change: { state?: string; add?: string; remove?: string[]; leave?: { state: string; to: () => Promise<string> } }, note: string, comment = false): Promise<void> {
    const issue = await this.find(id);
    if (!issue) throw new Error(`linear: ${id} was not found in the team ${this.opts().team}`);
    const input: Record<string, unknown> = {};
    if (change.state) input.stateId = await this.stateId(change.state);
    else if (change.leave && issue.state?.name?.toLowerCase() === change.leave.state.toLowerCase()) input.stateId = await this.stateId(await change.leave.to());
    const remove = new Set((change.remove ?? []).map((n) => n.toLowerCase()));
    const kept = issue.labels.nodes.filter((l) => !remove.has(l.name.toLowerCase())).map((l) => l.id);
    const added = change.add ? await this.labelId(change.add) : null;
    if (change.add && !added) throw new Error(`linear: there is no label "${change.add}" in the team ${this.opts().team}`);
    const labels = added && !kept.includes(added) ? [...kept, added] : kept;
    if (labels.length !== issue.labels.nodes.length || labels.some((l, i) => l !== issue.labels.nodes[i]!.id)) input.labelIds = labels;
    if (Object.keys(input).length) await this.gql(`mutation Update($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`, { id: issue.id, input });
    if (comment || this.opts().comments) await this.gql(`mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, { input: { issueId: issue.id, body: note } });
  }

  private readyLabel(): string[] {
    const r = this.opts().ready;
    return "label" in r ? [r.label] : [];
  }

  /** In progress, off both queues: the ready label and the plan label go. */
  async claim(issue: string, note: string): Promise<void> {
    const plan = this.opts().plan;
    await this.update(issue, { state: this.opts().states.working, remove: [...this.readyLabel(), ...(plan ? [plan] : [])] }, note);
  }

  /**
   * Filed in the configured team on no queue: in the state an issue taken off the queue goes to
   * (`offState`: the backlog, else a not started state, never the ready or the plan state), whatever
   * state the team gives a new issue, which can be the ready state; with no label.
   */
  async create(title: string, body: string): Promise<Issue> {
    const team = await this.team();
    const r = this.opts().ready;
    const stateId = await this.stateId(await this.offState("state" in r ? r.state : ""));
    const d = await this.gql<{ issueCreate: { success: boolean; issue: LinearIssue | null } }>(`mutation Create($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE} } } }`, { input: { teamId: team.id, title, description: body, stateId } });
    if (!d.issueCreate.success || !d.issueCreate.issue) throw new Error(`linear: the team ${team.key} did not take the new issue`);
    return toIssue(d.issueCreate.issue);
  }

  /**
   * Closed with the note as a comment. With `of`, a duplicate of that issue: the duplicate relation
   * first (Linear refuses the duplicate state without one, and moves the issue there itself once it
   * exists), then the team's duplicate state unless Linear already moved it. Without `of`, the
   * team's cancelled state.
   */
  async close(issue: string, note: string, of?: string): Promise<void> {
    const team = await this.team();
    const cancelled = team.states.nodes.find((s) => s.type === "canceled");
    if (!of) {
      if (!cancelled) throw new Error(`linear: the team ${team.key} has no cancelled state to close an issue to`);
      await this.update(issue, { state: cancelled.name }, note, true);
      return;
    }
    const dup = await this.find(issue);
    if (!dup) throw new Error(`linear: ${issue} was not found in the team ${team.key}`);
    const original = await this.find(of);
    if (!original) throw new Error(`linear: ${of} was not found in the team ${team.key}`);
    const d = await this.gql<{ issue: { relations: { nodes: Array<{ type: string; relatedIssue: { id: string } }> } } }>(`query Relations($id: String!) { issue(id: $id) { relations(first: 50) { nodes { type relatedIssue { id } } } } }`, { id: dup.id });
    if (!d.issue.relations.nodes.some((r) => r.type === "duplicate" && r.relatedIssue.id === original.id)) {
      await this.gql(`mutation Relate($input: IssueRelationCreateInput!) { issueRelationCreate(input: $input) { success } }`, { input: { issueId: dup.id, relatedIssueId: original.id, type: "duplicate" } });
    }
    const moved = (await this.find(issue))?.state?.type === "duplicate";
    const state = moved ? undefined : (team.states.nodes.find((s) => s.type === "duplicate") ?? cancelled);
    if (!moved && !state) throw new Error(`linear: the team ${team.key} has no duplicate or cancelled state to close an issue to`);
    await this.update(issue, state ? { state: state.name } : {}, note, true);
  }

  /** To the team's first completed state, the note always said: the owner did the task. */
  async complete(issue: string, note: string): Promise<void> {
    const team = await this.team();
    const done = team.states.nodes.find((s) => s.type === "completed");
    if (!done) throw new Error(`linear: the team ${team.key} has no completed state to close an issue to`);
    await this.update(issue, { state: done.name }, note, true);
  }

  /** The team's label of that name on the issue, the note always said; a team without one refuses. */
  async label(issue: string, label: string, note: string): Promise<void> {
    await this.update(issue, { add: label }, note, true);
  }

  async unlabel(issue: string, label: string, note: string): Promise<void> {
    await this.update(issue, { remove: [label] }, note);
  }

  async markReady(issue: string, note: string): Promise<void> {
    const r = this.opts().ready;
    await this.update(issue, "label" in r ? { add: r.label } : { state: r.state }, note);
  }

  async handOver(issue: string, _pr: number, note: string): Promise<void> {
    await this.update(issue, { state: this.opts().states.review, remove: this.readyLabel() }, note);
  }

  async release(issue: string, note: string): Promise<void> {
    await this.update(issue, { remove: this.readyLabel() }, note);
  }

  /**
   * Done: the ready label off, and an issue still in the state a run's start or hand-over moved it to
   * goes to the team's completed state (Linear's GitHub integration may have moved it there already;
   * a state the owner chose is left alone).
   */
  async merged(issue: string, _pr: number, note: string): Promise<void> {
    const o = this.opts();
    const at = (await this.find(issue))?.state?.name?.toLowerCase();
    const ours = at !== undefined && [o.states.working, o.states.review].some((s) => s.toLowerCase() === at);
    const done = ours ? (await this.team()).states.nodes.find((s) => s.type === "completed")?.name : undefined;
    await this.update(issue, { ...(done ? { state: done } : {}), remove: this.readyLabel() }, note);
  }

  /** Back to the backlog (a not started state other than ready), off the queue, and the note always said. */
  async reopen(issue: string, note: string): Promise<void> {
    const r = this.opts().ready;
    await this.update(issue, { state: await this.offState("state" in r ? r.state : ""), remove: this.readyLabel() }, note, true);
  }

  /** For doctor: whether the key works, and whether the team and the states it moves issues to exist. */
  async checks(): Promise<Check[]> {
    const fix = KEY_FIX;
    if (!this.key()) return [missingKeyCheck()];
    try {
      await this.gql<{ viewer: { id: string } }>("query { viewer { id } }");
    } catch (e) {
      return [{ name: "linear key", ok: false, detail: (e as Error).message, fix }];
    }
    const checks: Check[] = [{ name: "linear key", ok: true, detail: "the key works" }];
    try {
      const team = await this.team();
      await this.checkStates();
      checks.push({ name: "linear team", ok: true, detail: `${team.key} ${team.name}` });
    } catch (e) {
      checks.push({ name: "linear team", ok: false, detail: (e as Error).message, fix: "set the tracker's team to the team's key, and its states to ones the team has (settings, or shogun.config.json)" });
    }
    return checks;
  }

  private async checkStates(): Promise<void> {
    const o = this.opts();
    const planning = [o.planState, o.plannedState, o.needsInputState].filter((n): n is string => !!n);
    for (const name of [o.states.working, o.states.review, ...("state" in o.ready ? [o.ready.state] : []), ...planning]) await this.stateId(name);
  }
}

/** 20 pages of 50: a backlog beyond 1000 open issues is audited in part. */
const MAX_PAGES = 20;

/** The most words a search sends Linear, each one more filter on the title. */
const SEARCH_WORDS = 6;

const KEY_FIX = `create a personal API key in Linear (Settings, Security & access) and set it on the board's settings, or export it as ${LINEAR_API_KEY_ENV}`;

/** The check for a Linear setup with no key, in the environment or the store. */
export function missingKeyCheck(): Check {
  return { name: "linear key", ok: false, detail: `${LINEAR_API_KEY_ENV} is not set`, fix: KEY_FIX };
}
