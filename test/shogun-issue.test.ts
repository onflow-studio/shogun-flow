// A run session's `shogun-issue`: the daemon's endpoints under the run's own secret (`/api/hooks/<run>/issues…`)
// over the run manager's `issueList`, `issueView`, `fileIssue` and `commentIssue`, on a fake Linear and a fake
// GitHub; the command itself (`bin/shogun-issue.mjs`); the guard running a Codex session's lone line; and the
// wrapper, PATH and sandbox a launched run gets.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, without types
import { issueLine, issueText, readBodyFile, secretName } from "../bin/shogun-issue.mjs";
import { ClaudeAgent, ISSUE_UNSANDBOXED, UNSANDBOXED } from "../src/adapters/claude.ts";
import { CodexAgent, ISSUE_HOOK_TIMEOUT_S } from "../src/adapters/codex.ts";
import type { ExecResult } from "../src/adapters/exec.ts";
import { GithubTracker } from "../src/adapters/github.ts";
import { LinearTracker } from "../src/adapters/linear.ts";
import { eventKind } from "../src/activity.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import { ISSUE_WRITES_A_RUN, type IssueItem, type IssueLabels, RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, LaunchRequest, Run, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { SECRET_NAMES } from "../src/secretfiles.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { feedItems } from "../src/team.ts";
import { runSecret } from "../src/token.ts";

const TOKEN = "a".repeat(64);
const HOST = "127.0.0.1:4700";
const P = "acme/widgets";
const tmp = (name = "shogun-issue-") => realpathSync(mkdtempSync(join(tmpdir(), name)));

// ---- a fake Linear: team WID, its states, its issues, answering by operation name ----

function fakeLinear() {
  const states = [
    { id: "s-backlog", name: "Backlog", type: "backlog" },
    { id: "s-todo", name: "Todo", type: "unstarted" },
    { id: "s-progress", name: "In Progress", type: "started" },
    { id: "s-done", name: "Done", type: "completed" },
    { id: "s-later", name: "Later", type: "backlog" },
    { id: "s-wont", name: "Won't Do", type: "canceled" },
  ];
  const typeOf = (state: string) => states.find((s) => s.name === state)!.type;
  const issues = [
    { number: 3, title: "Add a health endpoint", state: "Todo", labels: ["ready"] },
    { number: 5, title: "Write the docs", state: "Backlog", labels: [] },
    { number: 9, title: "Fix the flaky login test", state: "Backlog", labels: ["blocked"] },
    { number: 12, title: "Bump vite to 8.3", state: "Backlog", labels: ["dependencies"] },
    { number: 14, title: "Rewrite the exporter", state: "Won't Do", labels: [] },
    { number: 15, title: "Add themes", state: "Later", labels: [] },
    { number: 2, title: "Bump vite to 8.2", state: "Done", labels: ["dependencies"] },
  ];
  const calls: Array<{ op: string; variables: Record<string, unknown> }> = [];
  const view = (i: (typeof issues)[number]) => ({ id: `uuid-${i.number}`, identifier: `WID-${i.number}`, number: i.number, title: i.title, description: `About ${i.title.toLowerCase()}`, url: `https://linear.example.com/acme/issue/WID-${i.number}`, estimate: null, labels: { nodes: i.labels.map((name) => ({ id: `l-${name}`, name })) } });
  const withState = (i: (typeof issues)[number]) => ({ ...view(i), state: { type: typeOf(i.state), name: i.state } });
  const fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
    const op = query.match(/^(?:query|mutation)\s+(\w+)/)![1]!;
    calls.push({ op, variables });
    const data = ((): unknown => {
      switch (op) {
        case "Team":
          return { teams: { nodes: [{ id: "t-wid", key: "WID", name: "Widgets", states: { nodes: states } }] } };
        case "Open": {
          const open = issues.filter((i) => !["completed", "canceled", "duplicate"].includes(typeOf(i.state)));
          return { issues: { nodes: open.map((i) => ({ ...withState(i), children: { nodes: [] }, inverseRelations: { nodes: [] } })), pageInfo: { hasNextPage: false, endCursor: null } } };
        }
        case "Parked": {
          const f = variables.filter as { state: { name: { in: string[] } } };
          return { issues: { nodes: issues.filter((i) => f.state.name.in.includes(i.state)).map(withState) } };
        }
        case "Search": {
          const f = variables.filter as { and: Array<{ title: { containsIgnoreCase: string } }> };
          const found = issues.filter((i) => f.and.every((w) => i.title.toLowerCase().includes(w.title.containsIgnoreCase.toLowerCase())));
          return { issues: { nodes: found.map((i) => ({ ...withState(i), completedAt: typeOf(i.state) === "completed" ? "2026-10-02T09:00:00.000Z" : null, canceledAt: null })) } };
        }
        case "Issue": {
          const found = issues.find((i) => `WID-${i.number}` === variables.id);
          return found ? { issue: { ...withState(found), team: { key: "WID" } } } : null;
        }
        case "Comments":
          return { issue: { team: { key: "WID" }, comments: { nodes: [{ body: "Keep it to one route.", createdAt: "2026-10-01T10:00:00.000Z", user: { name: "Ann" } }] } } };
        case "Create": {
          const input = variables.input as { title: string; description: string; stateId: string };
          const made = { number: 20, title: input.title, state: states.find((s) => s.id === input.stateId)!.name, labels: [] };
          issues.push(made);
          return { issueCreate: { success: true, issue: view(made) } };
        }
        case "Comment":
          return { commentCreate: { success: true } };
      }
      throw new Error(`the fake does not know ${op}`);
    })();
    return data === null ? Response.json({ errors: [{ message: "Entity not found: Issue" }] }) : Response.json({ data });
  };
  const tracker = new LinearTracker("lin_api_test", () => ({ team: "WID", ready: { label: "ready" }, states: { working: "In Progress", review: "In Review" }, comments: false, waiting: { label: "waiting" }, later: { state: "Later" }, wontDo: { state: "Won't Do" } }), fetch, "https://linear.example.com/graphql");
  return { tracker, calls };
}

// ---- a fake GitHub: `gh` answering from memory ----

function fakeGithub() {
  const gh = (number: number, title: string, labels: string[], state = "OPEN") => ({ number, title, body: `About ${title.toLowerCase()}`, url: `https://github.com/acme/widgets/issues/${number}`, labels: labels.map((name) => ({ name })), state });
  const issues = [gh(3, "Add a health endpoint", ["ready"]), gh(5, "Write the docs", []), gh(9, "Fix the flaky login test", ["blocked"]), gh(12, "Bump vite to 8.3", ["dependencies", "next"])];
  const calls: string[][] = [];
  const run = async (args: string[]): Promise<ExecResult> => {
    calls.push(args);
    const ok = (out: unknown) => ({ code: 0, stdout: typeof out === "string" ? out : JSON.stringify(out), stderr: "" });
    if (args[0] === "api") return ok({ data: { repository: { nameWithOwner: P } } });
    if (args[0] === "issue" && args[1] === "list" && args.includes("--search")) return ok([{ ...gh(2, "Bump vite to 8.2", ["dependencies"], "CLOSED"), closedAt: "2026-10-02T09:00:00Z" }, { ...issues[3]!, closedAt: null }]);
    if (args[0] === "issue" && args[1] === "list") return ok(issues);
    if (args[0] === "issue" && args[1] === "view" && args.at(-1) === "comments") return ok({ comments: [{ author: { login: "ann" }, body: "Keep it to one route.", createdAt: "2026-10-01T10:00:00Z" }] });
    if (args[0] === "issue" && args[1] === "view") {
      const found = issues.find((i) => String(i.number) === args[2]);
      return found ? ok(found) : { code: 1, stdout: "", stderr: "GraphQL: Could not resolve to an issue" };
    }
    if (args[0] === "issue" && args[1] === "create") return ok("https://github.com/acme/widgets/issues/31\n");
    if (args[0] === "issue" && args[1] === "comment") return ok("https://github.com/acme/widgets/issues/12#issuecomment-1\n");
    throw new Error(`the fake does not know gh ${args.join(" ")}`);
  };
  const tracker = new GithubTracker("/tmp/widgets", () => ({ ready: "ready", plan: "shogun:plan", working: "shogun:working", review: "shogun:review", waiting: "shogun:waiting", next: "next", later: "later", wontDo: "wont-do" }), () => false, run);
  return { tracker, calls };
}

const LABELS: IssueLabels = { ...ConfigSchema.parse({}).tracker, nextLabel: "next", skipLabels: ["blocked"] };

const runRow = (id: string, over: Partial<Run> = {}): Run => ({
  id,
  project: P,
  issue: "7",
  title: "Update the dependencies",
  url: "https://github.com/acme/widgets/issues/7",
  role: "dependency-updater",
  role_version: "1",
  agent: "claude",
  status: "working",
  stage: null,
  pr: null,
  branch: "shogun/7-update-the-dependencies",
  workdir: "/tmp/widgets",
  session: `sf-${id}`,
  session_id: null,
  resumes: 0,
  resumed_at: null,
  last_message: null,
  outcome: null,
  started_at: Date.now(),
  ended_at: null,
  last_event_at: Date.now(),
  cleaned_at: null,
  merged_at: null,
  pr_closed_at: null,
  head: null,
  tokens_in: 0,
  tokens_out: 0,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  model: null,
  account: null,
  ...over,
});

/** The run manager over `tracker`, served by the API, with live run r1, live run r2 and ended run r9. */
function serve(tracker: Tracker) {
  const db = new Db(":memory:");
  const runs = new RunManager({
    db,
    project: P,
    baseBranch: "main",
    dataDir: tmp(),
    tracker,
    codeHost: {} as CodeHost,
    workspace: {} as Workspace,
    agent: new ClaudeAgent(),
    sessions: {} as Sessions,
    notifiers: [],
    roles: () => [],
    settings: () => ({ permissions: "auto", model: null, off: [], merge: { auto: false, method: "squash" } }),
    mayStart: () => false,
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    env: (id) => ({ SHOGUN_RUN_ID: id }),
    changed: () => {},
    issueLabels: () => LABELS,
  });
  db.insertRun(runRow("r1"));
  db.insertRun(runRow("r2", { issue: "8", role: "builder" }));
  db.insertRun(runRow("r9", { status: "done", ended_at: Date.now() - 3_600_000 }));
  const project = { project: P, repo: "/tmp/widgets", baseBranch: "main", config: ConfigSchema.parse({}), tracker, codeHost: {} as CodeHost, runs, roles: () => [], rolesDir: "", plan: null } as unknown as Served;
  const app = makeApi({
    token: TOKEN,
    db,
    sessions: {} as Sessions,
    projects: () => [project],
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: false, server: "https://ntfy.sh" } }),
    saveHome: () => {},
    reserve: async () => {},
    secrets: new SecretStore("/nonexistent/secrets.json", {}),
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
  });
  /** A call as `shogun-issue` makes it: run `id`'s own secret unless `secret` says otherwise. */
  const call = async (method: "GET" | "POST", id: string, path: string, body?: unknown, secret = runSecret(TOKEN, id)) => {
    const r = await app.request(`/api/hooks/${id}/issues${path}`, { method, headers: { host: HOST, "content-type": "application/json", "x-shogun-token": secret }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> & { error?: string } };
  };
  const events = (type: string) => db.events(100, P).filter((e) => e.type === type).map((e) => ({ run: e.run_id, actor: e.actor, summary: e.summary }));
  return { db, runs, call, events };
}

const words = (issues: IssueItem[]) => issues.map((i) => `${i.ref}  ${[i.state, i.stands].filter(Boolean).join(" · ")}`);

describe("shogun-issue on Linear, through the daemon", () => {
  it("lists the open and parked issues, oldest first, without the skip-labelled ones, each with where it stands", async () => {
    const { tracker } = fakeLinear();
    const { call } = serve(tracker);
    const r = await call("GET", "r1", "");
    expect(r.status).toBe(200);
    expect(words(r.body.issues as IssueItem[])).toEqual(["WID-3  Todo · queued to build", "WID-5  Backlog · not queued", "WID-12  Backlog · not queued", "WID-14  Won't Do · not queued", "WID-15  Later · not queued"]);
    expect((r.body.issues as IssueItem[])[0]).toEqual({ id: "WID-3", ref: "WID-3", title: "Add a health endpoint", url: "https://linear.example.com/acme/issue/WID-3", labels: ["ready"], state: "Todo", closed: false, closedAt: null, stands: "queued to build", body: "About add a health endpoint" });
    expect(((await call("GET", "r1", "?limit=2")).body.issues as IssueItem[]).map((i) => i.id)).toEqual(["WID-3", "WID-5"]);
  });

  it("searches titles in any state, and says when a closed one closed", async () => {
    const { tracker, calls } = fakeLinear();
    const { call } = serve(tracker);
    const r = await call("GET", "r1", `?${new URLSearchParams({ search: "bump vite", limit: "5" })}`);
    expect((r.body.issues as IssueItem[]).map((i) => [i.ref, i.stands, i.closed, i.closedAt])).toEqual([
      ["WID-12", "not queued", false, null],
      ["WID-2", "closed", true, Date.parse("2026-10-02T09:00:00.000Z")],
    ]);
    expect(calls.find((c) => c.op === "Search")!.variables).toMatchObject({ first: 5 });
  });

  it("views an issue with its comments, and answers 404 for one that is not there", async () => {
    const { tracker } = fakeLinear();
    const { call } = serve(tracker);
    const r = await call("GET", "r1", "/WID-12");
    expect(r.body).toEqual({ issue: expect.objectContaining({ ref: "WID-12", state: "Backlog", stands: "not queued", labels: ["dependencies"] }), comments: "Ann, 2026-10-01:\nKeep it to one route." });
    expect(await call("GET", "r1", "/WID-99")).toEqual({ status: 404, body: { error: "there is no issue WID-99 in the project's tracker" } });
    expect((await call("GET", "r1", "/WID-1;rm")).status).toBe(400);
  });

  it("files an issue in the backlog on no queue, and comments on any issue, each an event on the run, the body never in it", async () => {
    const { tracker, calls } = fakeLinear();
    const { call, events, db } = serve(tracker);
    const filed = await call("POST", "r1", "", { title: "  Bump vite\n to 8.4 ", body: "Vite 8.4 is out.\n\nDone when: the lockfile has it." });
    expect(filed).toEqual({ status: 200, body: { issue: { id: "WID-20", ref: "WID-20", title: "Bump vite to 8.4", url: "https://linear.example.com/acme/issue/WID-20" } } });
    expect(calls.find((c) => c.op === "Create")!.variables).toEqual({ input: { teamId: "t-wid", title: "Bump vite to 8.4", description: "Vite 8.4 is out.\n\nDone when: the lockfile has it.", stateId: "s-backlog" } });
    expect(events("issue.opened")).toEqual([{ run: "r1", actor: "dependency-updater", summary: "WID-20 Bump vite to 8.4" }]);
    const commented = await call("POST", "r1", "/WID-12/comment", { body: "Filed WID-20 for 8.4.\n" });
    expect(commented).toEqual({ status: 200, body: { message: "commented on WID-12" } });
    expect(calls.find((c) => c.op === "Comment")!.variables).toEqual({ input: { issueId: "uuid-12", body: "Filed WID-20 for 8.4." } });
    expect(events("issue.comment")).toEqual([{ run: "r1", actor: "dependency-updater", summary: "commented on WID-12" }]);
    // In the run's feed, and among the tracker's writes on the Activity page.
    expect(feedItems(db.runEvents("r1")).map((i) => `${i.kind}: ${i.text}`)).toEqual(["note: commented on WID-12", "opened: issue WID-20 Bump vite to 8.4"]);
    expect(["issue.opened", "issue.comment"].map(eventKind)).toEqual(["labels", "labels"]);
    // What the tracker refuses comes back as the error.
    expect(await call("POST", "r1", "", { title: " ", body: "x" })).toEqual({ status: 400, body: { error: "the issue needs a title" } });
    expect((await call("POST", "r1", "/WID-12/comment", { body: "  " })).body.error).toBe("the comment is empty");
  });
});

describe("shogun-issue on GitHub, through the daemon", () => {
  it("lists, searches, views, files and comments", async () => {
    const { tracker, calls } = fakeGithub();
    const { call, events } = serve(tracker);
    expect(words((await call("GET", "r1", "")).body.issues as IssueItem[])).toEqual(["#3  queued to build", "#5  not queued", "#12  on the next list"]);
    const found = (await call("GET", "r1", "?search=bump+vite")).body.issues as IssueItem[];
    expect(found.map((i) => [i.ref, i.stands, i.closedAt])).toEqual([
      ["#12", "on the next list", null],
      ["#2", "closed", Date.parse("2026-10-02T09:00:00Z")],
    ]);
    expect(calls.find((a) => a.includes("--search"))).toEqual(["issue", "list", "--search", "bump vite", "--state", "all", "--limit", "20", "--json", "number,title,state,closedAt,labels,url,body"]);
    expect((await call("GET", "r1", "/12")).body).toMatchObject({ issue: { ref: "#12", title: "Bump vite to 8.3", state: null }, comments: "ann, 2026-10-01:\nKeep it to one route." });
    expect((await call("POST", "r1", "", { title: "Bump vite to 8.4", body: "Done when: the lockfile has it." })).body).toEqual({ issue: { id: "31", ref: "#31", title: "Bump vite to 8.4", url: "https://github.com/acme/widgets/issues/31" } });
    expect(calls.find((a) => a[1] === "create")).toEqual(["issue", "create", "--title", "Bump vite to 8.4", "--body", "Done when: the lockfile has it."]);
    expect((await call("POST", "r1", "/12/comment", { body: "Filed #31 for 8.4." })).status).toBe(200);
    expect(calls.find((a) => a[1] === "comment")).toEqual(["issue", "comment", "12", "--body", "Filed #31 for 8.4."]);
    expect([...events("issue.opened"), ...events("issue.comment")].map((e) => e.summary)).toEqual(["#31 Bump vite to 8.4", "commented on #12"]);
  });

  it("is never taken for a hook, whatever its route looks like", async () => {
    const { tracker } = fakeGithub();
    const { call, db } = serve(tracker);
    await call("POST", "r1", "", { title: "Bump vite to 8.4", body: "x" });
    expect(db.runEvents("r1").map((e) => e.type)).toEqual(["issue.opened"]);
  });
});

describe("who may ask", () => {
  it("refuses another run's secret, an ended run, a chat's session and a run no project serves", async () => {
    const { tracker } = fakeGithub();
    const { call, db } = serve(tracker);
    expect((await call("GET", "r1", "", undefined, runSecret(TOKEN, "r2"))).status).toBe(403);
    expect((await call("POST", "r1", "", { title: "x", body: "y" }, runSecret(TOKEN, "r2"))).status).toBe(403);
    expect((await call("GET", "r1", "", undefined, "b".repeat(64))).status).toBe(403);
    // Ended long ago, its secret is no good any more; ended a moment ago, while its last hooks arrive, it is let in but refused.
    expect((await call("GET", "r9", "")).status).toBe(403);
    db.insertRun(runRow("r8", { status: "done", ended_at: Date.now() }));
    expect(await call("GET", "r8", "")).toEqual({ status: 403, body: { error: "this run has ended: shogun-issue works only while its run is live" } });
    expect((await call("POST", "r8", "/12/comment", { body: "late" })).status).toBe(403);
    expect(await call("GET", "hr-0123456789ab", "")).toEqual({ status: 403, body: { error: "shogun-issue works in a run's session only, not in a chat's" } });
    expect((await call("GET", "pm-0123456789ab", "")).status).toBe(403);
    db.insertRun(runRow("r5", { project: "acme/gadgets" }));
    expect((await call("GET", "r5", "")).status).toBe(404);
  });

  it("takes at most ten files and comments from a run, then refuses with an issues.skipped event", async () => {
    const { tracker } = fakeGithub();
    const { call, events } = serve(tracker);
    for (let i = 0; i < ISSUE_WRITES_A_RUN; i++) {
      const r = i % 2 ? await call("POST", "r1", "/12/comment", { body: `note ${i}` }) : await call("POST", "r1", "", { title: `issue ${i}`, body: "x" });
      expect(r.status, `write ${i + 1}`).toBe(200);
    }
    const eleventh = await call("POST", "r1", "/12/comment", { body: "one more" });
    expect(eleventh.status).toBe(400);
    expect(eleventh.body.error).toMatch(/filed issues and commented 10 times already/);
    expect(events("issues.skipped")).toEqual([{ run: "r1", actor: "shogun", summary: "dependency-updater asked to comment on #12, but filed and commented 10 times already" }]);
    expect((await call("POST", "r1", "", { title: "and another", body: "x" })).status).toBe(400);
    // Another run has its own ten; reading is never held.
    expect((await call("POST", "r2", "/12/comment", { body: "mine" })).status).toBe(200);
    expect((await call("GET", "r1", "")).status).toBe(200);
  });
});

describe("the shogun-issue command", () => {
  const BIN = join(import.meta.dirname, "..", "bin", "shogun-issue.mjs");
  const run = (args: string[], env: Record<string, string>, cwd: string) => spawnSync(process.execPath, [BIN, "--names", JSON.stringify(SECRET_NAMES), ...args], { cwd, env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });
  const setup = () => {
    const root = tmp();
    const worktree = join(root, "widgets");
    const temp = join(root, "shogun-r1");
    const runDir = join(root, "run");
    mkdirSync(worktree);
    mkdirSync(temp);
    mkdirSync(runDir);
    writeFileSync(join(root, "secret.txt"), "a token\n");
    writeFileSync(join(worktree, "body.md"), "the body\n");
    writeFileSync(join(temp, "note.md"), "a note\n");
    // No daemon is there: a body the command reads gets as far as the port file.
    const env = { SHOGUN_RUN_ID: "r1", SHOGUN_RUN_DIR: runDir, SHOGUN_PORT_FILE: join(root, "port.json"), SHOGUN_WORKTREE: worktree, TMPDIR: temp };
    return { root, worktree, temp, env };
  };

  it("refuses a body file whose real path is outside the worktree and TMPDIR, a link included, before it asks the daemon", () => {
    const s = setup();
    symlinkSync(join(s.root, "secret.txt"), join(s.worktree, "notes.md"));
    for (const file of [join(s.root, "secret.txt"), "../secret.txt", "notes.md", "/etc/hosts"]) {
      const r = run(["comment", "12", "--body-file", file], s.env, s.worktree);
      expect(r.status, file).toBe(1);
      expect(r.stderr, file).toMatch(/^shogun-issue: .* is outside the worktree and \$TMPDIR/);
    }
    for (const file of [".env", "deploy.pem", "id_ed25519"]) {
      writeFileSync(join(s.worktree, file), "x\n");
      const r = run(["create", "--title", "x", "--body-file", file], s.env, s.worktree);
      expect(r.stderr, file).toMatch(/named like a secret/);
    }
    // A file in either is read; with no daemon there, the call is what fails.
    for (const file of ["body.md", join(s.temp, "note.md")]) {
      const r = run(["comment", "12", "--body-file", file], s.env, s.worktree);
      expect(r.status, file).toBe(1);
      expect(r.stderr, file).not.toMatch(/outside|secret/);
    }
  });

  it("reads a body file only once it is the file checked: one name, in the worktree or TMPDIR, not named like a secret", () => {
    const s = setup();
    const o = { worktree: s.worktree, tmp: s.temp, names: SECRET_NAMES, cwd: s.worktree };
    expect(readBodyFile("body.md", o)).toBe("the body\n");
    expect(readBodyFile(join(s.temp, "note.md"), o)).toBe("a note\n");
    symlinkSync(join(s.worktree, "body.md"), join(s.temp, "inside.md"));
    expect(readBodyFile(join(s.temp, "inside.md"), o)).toBe("the body\n");
    symlinkSync(join(s.root, "secret.txt"), join(s.temp, "outside.md"));
    expect(() => readBodyFile(join(s.temp, "outside.md"), o)).toThrow(/outside the worktree/);
    expect(() => readBodyFile("missing.md", o)).toThrow(/cannot read missing.md/);
    expect(() => readBodyFile("", o)).toThrow(/takes a file/);
    expect(secretName(".ENV.local", SECRET_NAMES)).toBe(true);
    expect(secretName("notes.md", SECRET_NAMES)).toBe(false);
  });

  it("asks nothing without its run, and says how it is used", () => {
    const s = setup();
    const outside = spawnSync(process.execPath, [BIN, "list"], { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });
    expect(outside.status).toBe(1);
    expect(outside.stderr).toMatch(/runs inside a run's session only/);
    const usage = run(["close", "12"], s.env, s.worktree);
    expect(usage.status).toBe(1);
    expect(usage.stderr).toContain("shogun-issue list [--search '<words>'] [--limit <n>] [--json]");
  });

  it("prints one line per issue, and an issue whole", () => {
    const open = { id: "SKL-970", ref: "SKL-970", title: "Fix the cart total", url: "https://linear.example.com/acme/issue/SKL-970", labels: ["bug", "ui"], state: "Backlog", closed: false, closedAt: null, stands: "not queued", body: "It rounds twice." };
    expect(issueLine(open)).toBe("SKL-970  Backlog · not queued  bug, ui  Fix the cart total");
    expect(issueLine({ ...open, ref: "#12", state: null, labels: [], closed: true, closedAt: Date.parse("2026-10-02T09:00:00Z"), stands: "closed" })).toBe("#12  closed 2026-10-02  no labels  Fix the cart total");
    expect(issueText(open, "Ann, 2026-10-01:\nIt does.")).toBe("Fix the cart total\nSKL-970 · Backlog · not queued\nlabels: bug, ui\nhttps://linear.example.com/acme/issue/SKL-970\n\nIt rounds twice.\n\nComments:\n\nAnn, 2026-10-01:\nIt does.");
  });
});

describe("the guard running a Codex session's shogun-issue (--issues)", () => {
  const GUARD = join(import.meta.dirname, "..", "bin", "shogun-guard.mjs");
  /** A run's folder whose wrapper stands in for the real command: it prints its words and where it ran, and fails on `fail`. */
  const setup = () => {
    const root = tmp();
    const worktree = join(root, "widgets");
    const runDir = join(root, "run");
    const temp = join(root, "shogun-r1");
    for (const d of [worktree, join(runDir, "bin"), temp]) mkdirSync(d, { recursive: true });
    writeFileSync(join(runDir, "bin", "shogun-issue"), `#!/bin/sh\nif [ "$2" = 99 ]; then echo 'shogun-issue: there is no issue #99 in the project'"'"'s tracker' >&2; exit 1; fi\necho "ran: $*"\necho "in: $(pwd)"\n`, { mode: 0o700 });
    writeFileSync(join(temp, "body.md"), "a body\n");
    return { worktree, runDir, temp };
  };
  const guard = (s: ReturnType<typeof setup>, command: string, flags = ["--issues"], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [GUARD, "--closed", "[]", ...flags, "--names", JSON.stringify(SECRET_NAMES)], { input: JSON.stringify({ cwd: s.worktree, tool_name: "Bash", tool_input: { command } }), env: { PATH: process.env.PATH ?? "", HOME: s.worktree, SHOGUN_ISSUES: "1", SHOGUN_RUN_ID: "r1", SHOGUN_RUN_DIR: s.runDir, SHOGUN_WORKTREE: s.worktree, TMPDIR: s.temp, ...env }, encoding: "utf8" });
    return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const reason = (out: string) => (JSON.parse(out) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;

  it("runs a lone line outside the sandbox, with its words as bash passes them, and hands its output back as the deny reason", () => {
    const s = setup();
    const r = guard(s, "shogun-issue create --title 'Bump vite to 8.4' --body-file $TMPDIR/body.md");
    expect(r.status).toBe(0);
    const out = reason(r.out);
    expect(out.permissionDecision).toBe("deny");
    expect(out.permissionDecisionReason).toBe(`shogun-flow ran this outside the sandbox: ran: create --title Bump vite to 8.4 --body-file ${s.temp}/body.md\nin: ${s.worktree}\nThis is the command's own result: do not run it again.`);
  });

  it("says a failure's output and status the same way, and runs it for a session that only reads too", () => {
    const s = setup();
    expect(reason(guard(s, "shogun-issue view 12", ["--issues"], { SHOGUN_READ_ONLY: "1" }).out).permissionDecisionReason).toMatch(/^shogun-flow ran this outside the sandbox: ran: view 12/);
    // The command's own refusal comes back with its status; a verb the guard does not know never reaches it.
    expect(reason(guard(s, "shogun-issue view 99").out).permissionDecisionReason).toBe("shogun-flow ran this outside the sandbox: shogun-issue: there is no issue #99 in the project's tracker\nIt exited with status 1. This is the command's own result: do not run it again as it is; fix what it says first.");
    expect(guard(s, "shogun-issue close 12")).toMatchObject({ status: 2, err: expect.stringContaining("shogun-issue takes list") });
  });

  it("refuses what issueRefusal refuses, and leaves every other line to the sandbox", () => {
    const s = setup();
    expect(guard(s, "shogun-issue list | head")).toMatchObject({ status: 2, err: expect.stringContaining("shogun-issue runs alone on its line") });
    expect(guard(s, "shogun-issue comment 12 --body-file /etc/hosts")).toMatchObject({ status: 2, err: expect.stringContaining("--body-file only from a file in the worktree") });
    expect(guard(s, "ls -la")).toMatchObject({ status: 0, out: "" });
    // Claude Code runs the line itself, outside its sandbox: its guard only vets it.
    expect(guard(s, "shogun-issue list", [])).toMatchObject({ status: 0, out: "" });
    // A session without it runs nothing through the guard.
    expect(guard(s, "shogun-issue list", ["--issues"], { SHOGUN_ISSUES: "0" })).toMatchObject({ status: 0, out: "" });
  });
});

describe("a run session's shogun-issue", () => {
  const req = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({ runId: "r1", name: "sf-r1", runDir: join(tmp(), "r1"), workdir: tmp(), promptFile: "/tmp/r1/prompt.txt", permissions: "auto", model: null, env: { SHOGUN_ISSUES: "1" }, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", readOnly: false, ...over });

  it("is written into the run's own bin folder and put first on its PATH, and Claude Code runs it outside the sandbox", async () => {
    const dataDir = tmp();
    const worktree = tmp();
    const issue: Issue = { id: "7", title: "Update the dependencies", body: "x", url: "https://github.com/acme/widgets/issues/7", labels: [] };
    const runs = new RunManager({
      db: new Db(":memory:"),
      project: P,
      baseBranch: "main",
      dataDir,
      tmpRoot: tmp(),
      tracker: { kind: "github", claim: async () => {} } as unknown as Tracker,
      codeHost: {} as CodeHost,
      workspace: { kind: "fake", prepare: async () => worktree, head: async () => null, release: async () => "removed" } as unknown as Workspace,
      agent: new ClaudeAgent(),
      sessions: { start: async () => {} } as unknown as Sessions,
      notifiers: [],
      roles: () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}", "built-in")],
      settings: () => ({ permissions: "auto", model: null, off: [], merge: { auto: false, method: "squash" } }),
      mayStart: () => true,
      hookCommand: (e) => `hook ${e}`,
      guardCommand: "guard",
      issueCommand: "node '/opt/shogun/bin/shogun-issue.mjs' --names '[\".env*\"]'",
      env: (id) => ({ SHOGUN_RUN_ID: id }),
      changed: () => {},
    });
    const run = await runs.start(issue, "dispatcher");
    const runDir = join(dataDir, "runs", run.id);
    const wrapper = join(runDir, "bin", "shogun-issue");
    expect(readFileSync(wrapper, "utf8")).toBe(`#!/bin/sh\nexec node '/opt/shogun/bin/shogun-issue.mjs' --names '[".env*"]' "$@"\n`);
    expect(statSync(wrapper).mode & 0o777).toBe(0o700);
    const script = readFileSync(join(runDir, "launch.sh"), "utf8");
    expect(script).toMatch(new RegExp(`PATH='${join(runDir, "bin")}:`));
    expect(script).toContain("SHOGUN_ISSUES='1'");
    const settings = JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8")) as { sandbox: { excludedCommands: string[] }; hooks: { PreToolUse: Array<{ matcher?: string; hooks: Array<{ command: string }> }> } };
    expect(settings.sandbox.excludedCommands).toEqual([...UNSANDBOXED, ...ISSUE_UNSANDBOXED]);
    expect(settings.sandbox.excludedCommands).toContain("shogun-issue");
    expect(settings.sandbox.excludedCommands).toContain("shogun-issue *");
    // The guard on Bash is handed the names a body is never read from.
    expect(settings.hooks.PreToolUse.find((h) => h.matcher === "Bash|Monitor")!.hooks[0]!.command).toBe(`guard --names '${JSON.stringify(SECRET_NAMES)}'`);
  });

  it("is in no other session's sandbox", () => {
    const settings = JSON.parse(new ClaudeAgent().launch(req({ env: {} })).files["settings.json"]!) as { sandbox: { excludedCommands: string[] } };
    expect(settings.sandbox.excludedCommands).toEqual(UNSANDBOXED);
  });

  it("is run by the guard of every Codex run session, one that only reads among them, given the time a call takes", () => {
    const writes = new CodexAgent().launch(req()).files["hooks.toml"]!;
    expect(writes).toContain("--issues --names");
    const reads = new CodexAgent().launch(req({ readOnly: true })).files["hooks.toml"]!;
    expect(reads).toContain("--issues --names");
    expect(reads).toContain(`timeout=${ISSUE_HOOK_TIMEOUT_S}`);
    expect(new CodexAgent().launch(req({ env: {} })).files["hooks.toml"]!).not.toContain("--issues");
  });
});
