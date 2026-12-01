import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { emptyPlan, planDispatch, shareCap, unservedPlaces, type ProjectPlan } from "../src/core/dispatcher.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Run, Sessions, Tracker } from "../src/core/types.ts";
import { addProject, homePaths, loadHome, removeProject } from "../src/home.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const issue = (n: number): Issue => ({ id: String(n), title: `issue ${n}`, body: "", url: `https://github.com/acme/widgets/issues/${n}`, labels: ["ready"] });

function run(id: string, project: string, n: number, over: Partial<Run> = {}): Run {
  const now = Date.now();
  return {
    id, project, issue: String(n), title: `issue ${n}`, url: `https://github.com/${project}/issues/${n}`, role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null,
    branch: `shogun/${n}`, workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now, ended_at: null,
    last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
  };
}

/** A project's own plan, under its own cap of 3. */
function own(project: string, issues: number[], live = 0, mode: "live" | "dry" = "live"): ProjectPlan {
  return { project, live, plan: planDispatch({ mode, cap: 3, ready: issues.map(issue), live: Array.from({ length: live }, (_, i) => String(1000 + i)) }) };
}

const started = (plans: Map<string, { start: Issue[] }>) => Object.fromEntries([...plans].map(([p, plan]) => [p, plan.start.map((i) => Number(i.id))]));

describe("unservedPlaces", () => {
  it("counts the live runs of projects the daemon does not serve, one place per issue", () => {
    const live = [run("a", "acme/widgets", 1), run("b", "acme/old", 5), run("c", "acme/old", 5, { role: "reviewer" }), run("d", "acme/gone", 9)];
    expect(unservedPlaces(live, new Set(["acme/widgets"]))).toBe(2);
    expect(unservedPlaces(live, new Set(["acme/widgets", "acme/old", "acme/gone"]))).toBe(0);
  });

  it("take machine places from the served projects", () => {
    const plans = shareCap(3, [own("acme/widgets", [1, 2, 3]), { project: "", live: 2, plan: emptyPlan("dry") }]);
    expect(started(plans)).toMatchObject({ "acme/widgets": [1] });
  });
});

describe("shareCap", () => {
  it("gives the places one at a time to the project holding the fewest", () => {
    const plans = shareCap(3, [own("acme/widgets", [1, 2, 3]), own("acme/gadgets", [10, 11])]);
    expect(started(plans)).toEqual({ "acme/widgets": [1, 2], "acme/gadgets": [10] });
    expect(plans.get("acme/gadgets")!.waiting.map((w) => [Number(w.issue.id), w.reason])).toEqual([[11, "the machine's cap of 3 is reached"]]);
    expect(plans.get("acme/widgets")!.waiting.map((w) => Number(w.issue.id))).toEqual([3]);
  });

  it("counts the places a project already holds, so the quiet one starts first", () => {
    const plans = shareCap(4, [own("acme/widgets", [1, 2], 2), own("acme/gadgets", [10, 11])]);
    expect(started(plans)).toEqual({ "acme/widgets": [], "acme/gadgets": [10, 11] });
  });

  it("starts nothing once the machine's cap is full, whatever each project's own cap leaves", () => {
    const plans = shareCap(2, [own("acme/widgets", [1], 1), own("acme/gadgets", [10], 1)]);
    expect(started(plans)).toEqual({ "acme/widgets": [], "acme/gadgets": [] });
    expect(plans.get("acme/widgets")!.free).toBe(0);
  });

  it("never gives a project more than its own plan", () => {
    const plans = shareCap(10, [own("acme/widgets", [1, 2, 3, 4]), own("acme/gadgets", [])]);
    expect(started(plans)).toEqual({ "acme/widgets": [1, 2, 3], "acme/gadgets": [] });
  });

  it("counts the places of a project whose planning failed", () => {
    const plans = shareCap(3, [{ project: "acme/widgets", live: 3, plan: emptyPlan("live") }, own("acme/gadgets", [10, 11])]);
    expect(started(plans)).toEqual({ "acme/widgets": [], "acme/gadgets": [] });
    expect(plans.get("acme/gadgets")!.waiting.map((w) => Number(w.issue.id))).toEqual([10, 11]);
  });

  it("lets live projects share first; a dry run shows what is left", () => {
    const plans = shareCap(3, [own("acme/dry", [1, 2], 0, "dry"), own("acme/widgets", [10, 11])]);
    expect(started(plans)).toEqual({ "acme/dry": [1], "acme/widgets": [10, 11] });
  });
});

describe("the list of projects", () => {
  it("adds a repository once, and removes it", () => {
    const home = mkdtempSync(join(tmpdir(), "shogun-home-"));
    expect(loadHome(home)).toEqual({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, transcribe: { model: "gpt-4o-transcribe" }, phone: { on: true, server: "https://ntfy.sh" } });
    expect(addProject("/src/widgets", home)).toBe(true);
    expect(addProject("/src/widgets/", home)).toBe(false);
    expect(addProject("/src/gadgets", home)).toBe(true);
    expect(loadHome(home).projects).toEqual(["/src/widgets", "/src/gadgets"]);
    expect(removeProject("/src/widgets", home)).toBe(true);
    expect(removeProject("/src/widgets", home)).toBe(false);
    expect(loadHome(home).projects).toEqual(["/src/gadgets"]);
  });

  it("lives in $SHOGUN_HOME when it is set", () => {
    expect(homePaths(join(tmpdir(), "h")).config).toBe(join(tmpdir(), "h", "config.json"));
  });
});

describe("issue identifiers in the database", () => {
  it("come back as text, from a database whose issue column is still an INTEGER one", () => {
    const file = join(mkdtempSync(join(tmpdir(), "shogun-ids-")), "shogun.db");
    const legacy = new DatabaseSync(file);
    legacy.exec("CREATE TABLE runs (id TEXT PRIMARY KEY, project TEXT NOT NULL, issue INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, role TEXT NOT NULL, role_version TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, stage TEXT, pr INTEGER, branch TEXT NOT NULL, workdir TEXT NOT NULL, session TEXT NOT NULL, session_id TEXT, last_message TEXT, outcome TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, last_event_at INTEGER NOT NULL)");
    legacy.close();
    const db = new Db(file);
    db.insertRun(run("aaaa0001", "acme/widgets", 7));
    db.insertRun({ ...run("aaaa0002", "acme/widgets", 0), issue: "WID-12" });
    expect(db.getRun("aaaa0001")!.issue).toBe("7");
    expect(db.liveRuns().map((r) => r.issue)).toEqual(["7", "WID-12"]);
  }, 20_000); // a real file and every migration: slow on a CI runner's container disk
});

describe("moving a repository's database", () => {
  it("brings its runs, cards, events and settings in once", () => {
    const dir = mkdtempSync(join(tmpdir(), "shogun-move-"));
    const file = join(dir, "shogun.db");
    const old = new Db(file);
    old.insertRun(run("aaaa0001", "acme/widgets", 7, { status: "done", outcome: "ready", ended_at: 1 }));
    old.recordUsage("aaaa0001", { source: "t1", model: "m", input: 10, output: 5, cacheRead: 0, cacheWrite: 0 });
    old.openCard({ project: "acme/widgets", run_id: "aaaa0001", kind: "report", question: "pull request #41 is ready" });
    old.addEvent("acme/widgets", "aaaa0001", "shogun", "run.start", "#7");
    old.setSetting("mode", "live");

    const shared = new Db(":memory:");
    // The shared database already holds another project's card: the imported one takes a new id.
    shared.insertRun(run("bbbb0001", "acme/gadgets", 7));
    shared.openCard({ project: "acme/gadgets", run_id: "bbbb0001", kind: "ask", question: "which port?" });

    expect(shared.importFrom(file, "acme/widgets")).toEqual({ runs: 1, cards: 1, events: 1 });
    expect(shared.getRun("aaaa0001")).toMatchObject({ project: "acme/widgets", tokens_in: 10 });
    expect(shared.openCards(undefined, "acme/widgets").map((c) => c.question)).toEqual(["pull request #41 is ready"]);
    expect(shared.openCards().length).toBe(2);
    expect(shared.runEvents("aaaa0001").map((e) => e.type)).toEqual(["run.start"]);
    expect(shared.setting("acme/widgets:mode")).toBe("live");
    expect(shared.setting("mode")).toBeNull();

    expect(shared.importFrom(file, "acme/widgets")).toBeNull();
    expect(shared.openCards().length).toBe(2);
  });
});

describe("the API", () => {
  function setup() {
    const db = new Db(":memory:");
    const answered: string[] = [];
    const project = (name: string): Served => ({
      project: name,
      repo: `/src/${name}`,
      baseBranch: "main",
      config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
      tracker: {} as Tracker,
      codeHost: {} as CodeHost,
      runs: {
        answer: async (id: number) => void answered.push(`${name} answer ${id}`),
        dismiss: (id: number) => void answered.push(`${name} dismiss ${id}`),
        stop: async (id: string) => void answered.push(`${name} stop ${id}`),
        onHook: async (id: string, event: string) => void answered.push(`${name} hook ${id} ${event}`),
        mergeQueue: async () => [],
        mergeLineView: () => [], parks: () => [],
        mergeByOwner: async (pr: number) => {
          if (pr !== 41) throw new Error(`pull request #${pr} was not merged: its checks are red`);
          answered.push(`${name} merge ${pr}`);
        },
      } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Phone,
      plan: null,
    });
    const projects = [project("acme/widgets"), project("acme/gadgets")];
    // The same issue number in both: only the project tells them apart.
    for (const [id, p] of [["aaaa0001", "acme/widgets"], ["bbbb0001", "acme/gadgets"]] as const) {
      db.insertRun(run(id, p, 7));
      db.openCard({ project: p, run_id: id, kind: "ask", question: `${p}: which port?` });
      db.addEvent(p, id, "shogun", "run.start", `${p} #7`);
    }
    const sessions = { capture: async () => "", attachCommand: (s: string) => `attach ${s}` } as unknown as Sessions;
    const app = makeApi({
      token: "test-token",
      db,
      sessions,
      projects: () => projects,
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => ({ maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }),
      saveHome: () => {},
      reserve: async () => {},
      secrets: new SecretStore("/nonexistent/secrets.json", {}),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    });
    const host = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
    const get = (path: string) => app.request(path, { headers: host });
    const post = (path: string, body: unknown = {}) => app.request(path, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify(body) });
    const p = (name: string) => `/api/p/${encodeURIComponent(name)}`;
    return { db, answered, get, post, p, app, host };
  }

  it("merges on the owner's click, says why it refused, and keeps its same-origin and JSON-only guard", async () => {
    const { answered, get, post, p, app, host } = setup();
    expect(await (await get(`${p("acme/widgets")}/merge`)).json()).toEqual({ autoMerge: false, method: "squash", holdLabel: "shogun:hold", line: [], pullRequests: [] });
    expect((await post(`${p("acme/widgets")}/merge/41`)).status).toBe(200);
    const red = await post(`${p("acme/widgets")}/merge/42`);
    expect(red.status).toBe(400);
    expect(await red.json()).toEqual({ error: "pull request #42 was not merged: its checks are red" });
    expect((await post(`${p("acme/widgets")}/merge/abc`)).status).toBe(400);
    const url = `${p("acme/widgets")}/merge/41`;
    expect((await app.request(url, { method: "POST", headers: { ...host, "content-type": "application/x-www-form-urlencoded" }, body: "a=1" })).status).toBe(415);
    const refused = await app.request(url, { method: "POST", headers: { host: "example.com", "content-type": "application/json" }, body: "{}" });
    expect(await refused.json()).toEqual({ error: "not allowed: the board's API answers the board only" });
    expect((await app.request(url, { method: "POST", headers: { ...host, origin: "https://example.com", "content-type": "application/json" }, body: "{}" })).status).toBe(403);
    expect((await app.request(url, { method: "POST", headers: { host: "example.com", "content-type": "application/json" }, body: "{}" })).status).toBe(403);
    expect(answered).toEqual(["acme/widgets merge 41"]);
  });

  it("lists the projects it serves", async () => {
    const { get } = setup();
    const body = (await (await get("/api/projects")).json()) as { projects: Array<{ project: string; cards: number }> };
    expect(body.projects.map((x) => [x.project, x.cards])).toEqual([
      ["acme/widgets", 1],
      ["acme/gadgets", 1],
    ]);
  });

  it("reads only the asked project's runs, cards and events", async () => {
    const { get, p } = setup();
    for (const name of ["acme/widgets", "acme/gadgets"]) {
      const state = (await (await get(`${p(name)}/state`)).json()) as { project: string; runs: Run[]; cards: Array<{ project: string; run: Run }> };
      expect(state.project).toBe(name);
      expect(state.runs.map((r) => r.project)).toEqual([name]);
      expect(state.cards.map((c) => [c.project, c.run.project])).toEqual([[name, name]]);
      const activity = (await (await get(`${p(name)}/activity`)).json()) as { events: Array<{ project: string }> };
      expect(activity.events.map((e) => e.project)).toEqual([name]);
    }
    expect((await get(`${p("acme/widgets")}/runs/aaaa0001`)).status).toBe(200);
    expect((await get(`${p("acme/widgets")}/runs/bbbb0001`)).status).toBe(404);
    expect((await get(`${p("acme/nothing")}/state`)).status).toBe(404);
  });

  it("answers the Activity page for a project and across the projects it serves, by kind and search", async () => {
    const { db, get, p } = setup();
    db.addEvent("acme/widgets", null, "owner", "mode", "went live");
    db.addEvent("acme/old", null, "owner", "mode", "went live");
    type Page = { events: Array<{ project: string; type: string; issue: string | null }>; more: boolean };
    const read = async (path: string) => (await (await get(path)).json()) as Page;
    expect((await read(`${p("acme/widgets")}/activity?kind=settings`)).events.map((e) => [e.project, e.type])).toEqual([["acme/widgets", "mode"]]);
    expect((await read(`${p("acme/widgets")}/activity?kind=runs`)).events.map((e) => [e.type, e.issue])).toEqual([["run.start", "7"]]);
    expect((await read("/api/activity?kind=settings")).events.map((e) => e.project)).toEqual(["acme/widgets"]);
    expect((await read("/api/activity?q=gadgets")).events.map((e) => e.project)).toEqual(["acme/gadgets"]);
    expect((await read("/api/activity?kind=nonsense")).events).toHaveLength(3);
  });

  it("shows the Activity page's paths relative to each repository, and the daemon's rows only under daemon", async () => {
    const { db, get, p } = setup();
    db.addEvent("acme/widgets", "aaaa0001", "shogun", "cleanup", "removed /src/acme/widgets/.shogun/worktrees/issue-7");
    db.addEvent("acme/widgets", "aaaa0001", "shogun", "status", "working → done");
    type Page = { events: Array<{ type: string; summary: string }> };
    const read = async (path: string) => (await (await get(path)).json()) as Page;
    const all = await read(`${p("acme/widgets")}/activity`);
    expect(all.events.map((e) => e.type)).not.toContain("cleanup");
    expect(all.events.find((e) => e.type === "status")?.summary).toBe("builder: working → done");
    expect((await read(`${p("acme/widgets")}/activity?kind=daemon`)).events.map((e) => e.summary)).toEqual(["removed .shogun/worktrees/issue-7"]);
    expect((await read("/api/activity?kind=daemon")).events.map((e) => e.summary)).toEqual(["removed .shogun/worktrees/issue-7"]);
  });

  it("shows a run's events with the same paths as Activity, never an absolute one", async () => {
    const { db, get, p } = setup();
    db.addEvent("acme/widgets", "aaaa0001", "shogun", "cleanup", "removed /src/acme/widgets/.shogun/worktrees/issue-7");
    const run = (await (await get(`${p("acme/widgets")}/runs/aaaa0001`)).json()) as { events: Array<{ type: string; summary: string }> };
    expect(run.events.find((e) => e.type === "cleanup")?.summary).toBe("removed .shogun/worktrees/issue-7");
    expect(JSON.stringify(run.events)).not.toContain("/src/acme/widgets/");
  });

  it("acts on a card or a run only through its own project", async () => {
    const { db, answered, post, p } = setup();
    const [widgets, gadgets] = [db.openCards(undefined, "acme/widgets")[0]!, db.openCards(undefined, "acme/gadgets")[0]!];
    expect((await post(`${p("acme/widgets")}/cards/${gadgets.id}/answer`, { option: 0 })).status).toBe(404);
    expect((await post(`${p("acme/gadgets")}/cards/${widgets.id}/dismiss`)).status).toBe(404);
    expect((await post(`${p("acme/widgets")}/runs/bbbb0001/stop`)).status).toBe(404);
    expect(answered).toEqual([]);
    expect((await post(`${p("acme/widgets")}/cards/${widgets.id}/answer`, { option: 0 })).status).toBe(200);
    expect((await post(`${p("acme/gadgets")}/runs/bbbb0001/stop`)).status).toBe(200);
    expect(answered).toEqual([`acme/widgets answer ${widgets.id}`, "acme/gadgets stop bbbb0001"]);
  });

  it("gives the overview a row per project, the machine, today's tokens and every card", async () => {
    const { db, get } = setup();
    db.recordUsage("aaaa0001", { source: "t", model: null, input: 100, output: 20, cacheRead: 5, cacheWrite: 1 });
    db.insertRun(run("cccc0001", "acme/gone", 3));
    db.openCard({ project: "acme/gone", run_id: "cccc0001", kind: "ask", question: "not served" });
    db.recordUsage("cccc0001", { source: "t", model: null, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 });
    const body = (await (await get("/api/overview")).json()) as {
      maxAgents: number;
      live: number;
      machine: { loadPerCore: number };
      tokensToday: { input: number };
      projects: Array<{ project: string; mode: string; runs: number; queue: number; tokensToday: { input: number; output: number } }>;
      cards: Array<{ project: string }>;
    };
    expect(body.maxAgents).toBe(3);
    expect(body.machine.loadPerCore).toBe(0);
    expect(body.projects.map((p) => [p.project, p.mode, p.runs, p.queue, p.tokensToday.input])).toEqual([
      ["acme/widgets", "dry", 1, 0, 100],
      ["acme/gadgets", "dry", 1, 0, 0],
    ]);
    // The total is the sum of the rows: a project no longer served is left out.
    expect(body.tokensToday.input).toBe(100);
    // A card of a project the daemon no longer serves cannot be answered: it stays out of the inbox.
    expect(body.cards.map((c) => c.project)).toEqual(["acme/widgets", "acme/gadgets"]);
  });

  it("never counts a project still on its setup page as stopped or stalled: it says setup and nothing else", async () => {
    const { db, get } = setup();
    db.setSetting("acme/gadgets:started", "yes");
    // acme/widgets is still being set up: a builder quiet for an hour there is no stop.
    db.insertRun(run("aaaa0002", "acme/widgets", 8, { last_event_at: Date.now() - 3_600_000 }));
    const body = (await (await get("/api/overview")).json()) as {
      sentence: { kind: string; text: string };
      pipeline: { stopped: number };
      projects: Array<{ project: string; pipeline: { stopped: number; stoppedItems: unknown[] }; pulse: { state: string; sentence: { kind: string } } }>;
    };
    const widgets = body.projects.find((p) => p.project === "acme/widgets")!;
    expect(widgets.pipeline).toMatchObject({ stopped: 0, stoppedItems: [] });
    expect(widgets.pulse.state).toBe("setup");
    expect(widgets.pulse.sentence.kind).not.toBe("stalled");
    expect(body.pipeline.stopped).toBe(0);
    expect(body.sentence.text).not.toMatch(/widgets/);
  });

  it("adds every project's pipeline up on the overview: the combined numbers are the sum of the rows", async () => {
    const { db, get } = setup();
    db.setSetting("acme/widgets:started", "yes");
    db.setSetting("acme/gadgets:started", "yes");
    // A second builder in acme/widgets, quiet for an hour without a card: it has stopped.
    db.insertRun(run("aaaa0002", "acme/widgets", 8, { last_event_at: Date.now() - 3_600_000 }));
    type Stage = { key: string; count: number; state: string };
    const body = (await (await get("/api/overview")).json()) as {
      pipeline: { headline: string; needs: number; stopped: number; stages: Stage[] };
      projects: Array<{ project: string; pipeline: { needs: number; stopped: number; first: { page: string; issue: string } | null; stages: Stage[] } }>;
    };
    const rows = body.projects.map((p) => [p.project, p.pipeline.needs, p.pipeline.stopped, p.pipeline.first?.page, p.pipeline.stages.find((s) => s.key === "building")!.count]);
    expect(rows).toEqual([
      ["acme/widgets", 1, 1, "/inbox", 2],
      ["acme/gadgets", 1, 0, "/inbox", 1],
    ]);
    expect(body.pipeline.needs).toBe(body.projects.reduce((n, p) => n + p.pipeline.needs, 0));
    expect(body.pipeline.stopped).toBe(body.projects.reduce((n, p) => n + p.pipeline.stopped, 0));
    for (const s of body.pipeline.stages) expect(s.count).toBe(body.projects.reduce((n, p) => n + (p.pipeline.stages.find((x) => x.key === s.key)?.count ?? 0), 0));
    expect(body.pipeline.stages.map((s) => [s.key, s.count, s.state])).toEqual([
      ["waiting", 0, "empty"],
      ["planning", 0, "empty"],
      ["building", 3, "moving"],
      ["reviewing", 0, "empty"],
      ["ready", 0, "empty"],
      ["merged", 0, "empty"],
    ]);
    expect(body.pipeline.headline).toBe("2 things need you, 1 has stopped.");
    // The overview's rows carry no items: the counts and lines are enough.
    expect(body.projects[0]!.pipeline.stages[0]).not.toHaveProperty("items");
  });

  it("lists every project's cards in the inbox, and sends a hook to its run's project", async () => {
    const { answered, get, post } = setup();
    const inbox = (await (await get("/api/inbox")).json()) as { cards: Array<{ project: string; run: Run }> };
    expect(inbox.cards.map((c) => [c.project, c.run.project])).toEqual([
      ["acme/widgets", "acme/widgets"],
      ["acme/gadgets", "acme/gadgets"],
    ]);
    await post("/api/hooks/bbbb0001/Stop");
    expect(answered).toEqual(["acme/gadgets hook bbbb0001 Stop"]);
  });
});
