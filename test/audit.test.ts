import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { auditIssues, issueFlags, type IssueAudit, newIssue } from "../src/audit.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Issue, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "shogun-audit-"));
const DONE = "Add a health endpoint.\n\n## Done when\n\n- GET /health answers ok";
const issue = (id: string, labels: string[] = [], body = DONE, over: Partial<Issue> = {}): Issue => ({ id, title: `issue ${id}`, body, url: `https://github.com/acme/widgets/issues/${id}`, labels, ...over });
const TRACKER = ConfigSchema.parse({}).tracker;
const audit = (issues: Issue[], over: { skipLabels?: string[]; live?: string[]; ready?: string[] } = {}) => auditIssues({ tracker: { ...TRACKER, skipLabels: over.skipLabels ?? [] }, issues, live: over.live ?? [], ready: over.ready, newIssue: newIssue({ kind: "github" }, "acme/widgets") });

describe("an issue's flags", () => {
  it("finds when it is done in a heading, a bold line, a plain line or a checklist, in English or Spanish", () => {
    for (const body of [
      "## Done when\n\ntests pass",
      "### Acceptance criteria\n1. it works",
      "**Definition of done**: shipped",
      "Done when the endpoint answers.",
      "## Done\n\nthe page loads",
      "## Criterios de aceptación\n\n1. responde ok",
      "### Criterios de aceptacion\nresponde",
      "Hecho cuando la página carga.",
      "Steps:\n- [ ] write it\n- [x] test it",
      "> ## Done when\n> it works",
    ])
      expect(issueFlags(issue("1", [], body))).toEqual([]);
    for (const body of ["", "Make the page faster.", "It is done when it is done, they said.", "## Donegal trip\nplan it"]) expect(issueFlags(issue("1", [], body))).toEqual(["no-done-when"]);
  });

  it("calls an issue large over 6000 characters or 12 checklist items, and a parent by its open sub-issues or an epic label", () => {
    expect(issueFlags(issue("1", [], `${DONE}\n${"x".repeat(6000)}`))).toEqual(["large"]);
    expect(issueFlags(issue("1", [], Array.from({ length: 13 }, (_, i) => `- [ ] step ${i}`).join("\n")))).toEqual(["large"]);
    expect(issueFlags(issue("1", [], Array.from({ length: 12 }, (_, i) => `* [x] step ${i}`).join("\n")))).toEqual([]);
    expect(issueFlags(issue("1", [], DONE, { openChildren: ["2"] }))).toEqual(["parent"]);
    expect(issueFlags(issue("1", ["Epic"], DONE, { openChildren: [] }))).toEqual(["parent"]);
    expect(issueFlags(issue("1", [], "a line"))).toEqual(["no-done-when"]);
  });
});

describe("the issues audit", () => {
  it("says where each issue stands, the skip label first, then a run, the review, ready and plan", () => {
    const a = audit(
      [issue("1", ["ready", "Blocked"]), issue("2", ["ready"]), issue("3", ["shogun:working"]), issue("4", ["shogun:review"]), issue("5", ["Ready"]), issue("6", ["shogun:plan"]), issue("7"), issue("ENG-8"), issue("9", ["ready", "shogun:plan"])],
      { skipLabels: ["blocked"], live: ["2"], ready: ["ENG-8"] },
    );
    expect(a.issues.map((i) => [i.id, i.state])).toEqual([
      ["1", "skipped"],
      ["2", "working"],
      ["3", "working"],
      ["4", "review"],
      ["5", "ready"],
      ["6", "plan"],
      ["7", "open"],
      ["ENG-8", "ready"],
      ["9", "ready"],
    ]);
    expect(a.counts).toEqual({ open: 9, ready: 3, plan: 1, working: 2, review: 1, skipped: 1, waiting: 0 });
    expect(a.skipLabels).toEqual(["blocked"]);
    expect(a.issues[0]).toEqual({ id: "1", title: "issue 1", url: "https://github.com/acme/widgets/issues/1", labels: ["ready", "Blocked"], state: "skipped", waits: null, flags: [] });
  });

  it("says what each issue waits for, and counts them", () => {
    const a = audit([issue("3"), issue("4", ["ready"], DONE, { blockedBy: ["3", "acme/gadgets#2"] }), issue("5", [], DONE, { openChildren: ["6"] }), issue("6")]);
    expect(a.issues.map((i) => i.waits)).toEqual([null, "waits for #3, acme/gadgets#2", "waits for its sub-issues (#6)", null]);
    expect(a.counts.waiting).toBe(2);
    expect(a.issues[2]!.flags).toEqual(["parent"]);
  });

  it("finds nothing queued, then hold labels, then vague and large issues, in that order", () => {
    const issues = [
      issue("1", ["blocked"]),
      issue("2", ["Blocked", "question"], "fix it"),
      issue("3", ["wip"]),
      issue("4", ["needs-info", "on hold"]),
      issue("5", [], "make it faster"),
      issue("6", [], `${DONE}\n${"y".repeat(7000)}`),
      issue("7", ["shogun:review"], "no plan here"),
      issue("8", ["bug"]),
    ];
    const a = audit(issues, { skipLabels: ["WIP"] });
    expect(a.findings).toEqual([
      { kind: "nothing-ready", detail: "nothing is queued: pick a first batch below", issues: [] },
      { kind: "skip-label", detail: "2 issues carry “blocked”: skip them, or they start as if nothing held them", issues: ["1", "2"], label: "blocked" },
      { kind: "skip-label", detail: "1 issue carries “needs-info”: skip it, or it starts as if nothing held it", issues: ["4"], label: "needs-info" },
      { kind: "skip-label", detail: "1 issue carries “on hold”: skip it, or it starts as if nothing held it", issues: ["4"], label: "on hold" },
      { kind: "skip-label", detail: "1 issue carries “question”: skip it, or it starts as if nothing held it", issues: ["2"], label: "question" },
      { kind: "no-done-when", detail: "2 issues say nothing about when they are done: plan them first", issues: ["2", "5"] },
      { kind: "large", detail: "1 issue looks larger than one pull request: plan it to split it", issues: ["6"] },
    ]);
    expect(a.issues.find((i) => i.id === "3")!.state).toBe("skipped");
  });

  it("leaves out findings that are empty, and issues queued to plan, at work or handed over from the vague ones", () => {
    const a = audit([issue("1", ["ready"]), issue("2", ["shogun:plan"], "rough idea"), issue("3", ["shogun:working"], "x"), issue("4", ["blocked"], "y")], { skipLabels: ["blocked"] });
    expect(a.findings).toEqual([]);
    const one = audit([issue("1", ["ready"], "just a line")]);
    expect(one.findings).toEqual([{ kind: "no-done-when", detail: "1 issue says nothing about when it is done: plan it first", issues: ["1"] }]);
    expect(audit([]).findings.map((f) => f.kind)).toEqual(["nothing-ready"]);
  });
});

describe("the issues audit through the API", () => {
  function setup(open: () => Issue[] = () => [issue("3", ["ready"]), issue("7", [], "make it faster"), issue("9", ["blocked"])]) {
    const home = tmp();
    const repo = tmp();
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }, home);
    const store = secretStore({}, home);
    const reads = { open: 0 };
    const marked: string[] = [];
    const created: Array<{ title: string; body: string }> = [];
    let failOn: string | null = null;
    let down = false;
    const tracker = {
      kind: "github",
      open: async () => {
        reads.open++;
        if (down) throw new Error("gh issue list: could not resolve host");
        return open();
      },
      ready: async () => [],
      next: async () => open().filter((i) => i.labels.includes("next")),
      mark: async (id: string, as: string) => {
        if (id === failOn) throw new Error("gh issue edit: not found");
        marked.push(`${id} ${as}`);
      },
      create: async (title: string, body: string) => {
        created.push({ title, body });
        return issue("12", [], body, { title });
      },
    } as unknown as Tracker;
    const dispatched = { n: 0, changed: 0 };
    const project: Served = {
      project: "acme/widgets",
      repo,
      baseBranch: "main",
      config,
      tracker,
      codeHost: {} as CodeHost,
      runs: {} as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    const app = makeApi({
      token: "test-token",
      db,
      sessions: {} as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => loadHome(home).maxAgents,
      home: () => loadHome(home),
      saveHome: (c) => saveHome(c, home),
      reserve: async () => {},
      secrets: store,
      dispatch: async () => void dispatched.n++,
      reload: async () => {},
      changed: () => void dispatched.changed++,
      listeners: new Set(),
    });
    const host = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
    const answer = async (r: Response) => ({ status: r.status, body: (await r.json()) as IssueAudit & { error?: string } });
    const get = async (path: string) => answer(await app.request(path, { headers: host }));
    const post = async (path: string, body: unknown = {}) => answer(await app.request(path, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify(body) }));
    const p = `/api/p/${encodeURIComponent("acme/widgets")}`;
    return { db, get, post, p, reads, marked, created, tracker, dispatched, config, fail: (id: string) => void (failOn = id), down: (v: boolean) => void (down = v) };
  }

  it("answers the audit, read once in 30 seconds, and 400 when the tracker cannot be read", async () => {
    const { get, p, reads } = setup();
    const first = await get(`${p}/issues/audit`);
    expect(first.status).toBe(200);
    expect(first.body.issues.map((i) => [i.id, i.state])).toEqual([
      ["3", "ready"],
      ["7", "open"],
      ["9", "open"],
    ]);
    expect(first.body.findings.map((f) => f.kind)).toEqual(["skip-label", "no-done-when"]);
    await get(`${p}/issues/audit`);
    expect(reads.open).toBe(1);

    const broken = setup();
    broken.down(true);
    expect(await broken.get(`${broken.p}/issues/audit`)).toEqual({ status: 400, body: { error: "gh issue list: could not resolve host" } });
    broken.down(false);
    expect((await broken.get(`${broken.p}/issues/audit`)).status).toBe(200);
    expect(broken.reads.open).toBe(2);
  });

  it("queues issues to build and to plan, writes one event, dispatches, and answers the fresh audit", async () => {
    const { db, get, post, p, reads, marked, dispatched } = setup();
    await get(`${p}/issues/audit`);
    const r = await post(`${p}/issues/mark`, { ready: ["3", "7", "7"], plan: ["9"] });
    expect(r.status).toBe(200);
    expect(r.body.issues).toHaveLength(3);
    expect(marked).toEqual(["3 ready", "7 ready", "9 plan"]);
    expect(reads.open).toBe(2);
    expect(dispatched).toEqual({ n: 1, changed: 1 });
    expect(db.events(10, "acme/widgets").map((e) => `${e.actor} ${e.type}: ${e.summary}`)).toContain("owner issues.mark: queued #3, #7 to build; #9 to plan");
    await post(`${p}/issues/mark`, { plan: ["ENG-12"] });
    expect(db.events(10, "acme/widgets")[0]!.summary).toBe("queued ENG-12 to plan");
  });

  it("shows the next list in the owner's rank with what the next pass pulls, switches the pull on and off, and ranks by drag", async () => {
    const { db, get, post, p, dispatched } = setup(() => [issue("3", ["ready"]), issue("20", ["next"]), issue("21", ["next"], "rough"), issue("22", ["next"], "rough")]);
    const first = await get(`${p}/issues/audit`);
    expect(first.body.issues.filter((i) => i.state === "next").map((i) => i.id)).toEqual(["20", "21", "22"]);
    expect(first.body.pull).toEqual({ on: false, target: 6, next: ["20", "21", "22"], line: "pull is off" });

    const on = await post(`${p}/pull`, { on: true });
    expect(on.status).toBe(200);
    // Written up already: #20 goes straight to build; the queue holds the one ready issue of a target of six.
    expect(on.body.pull).toEqual({ on: true, target: 6, next: ["20", "21", "22"], line: "the next pass pulls #20 to build: the queue holds 1 of 6" });
    expect(dispatched.n).toBe(1);
    expect(db.events(10, "acme/widgets")[0]!.summary).toBe("pull on: the next list feeds the queue while it is short");

    const ranked = await post(`${p}/next/rank`, { order: ["22", "20"] });
    // The harness has no planner role, so every pull goes to build.
    expect(ranked.body.pull).toMatchObject({ next: ["22", "20", "21"], line: "the next pass pulls #22 to build: the queue holds 1 of 6" });
    expect(db.setting("acme/widgets:next.rank")).toBe(JSON.stringify(["22", "20"]));
    expect(db.events(10, "acme/widgets")[0]!.summary).toBe("ranked the next list: #22, #20");
    expect((await post(`${p}/next/rank`, { order: ["3; rm"] })).status).toBe(400);

    const off = await post(`${p}/pull`, { on: false });
    expect(off.body.pull!.line).toBe("pull is off");
    expect(dispatched.n).toBe(1);
  });

  it("keeps the project's goal, with an event, and clears it on an empty text", async () => {
    const { db, get, post, p } = setup();
    const goal = async () => (await get(`${p}/goal`)).body as unknown as { goal: string };
    expect(await goal()).toEqual({ goal: "" });
    const set = await post(`${p}/goal`, { goal: "  Ship the export this month.\nNothing else.  " });
    expect(set.body as unknown).toEqual({ goal: "Ship the export this month.\nNothing else." });
    expect(db.events(10, "acme/widgets")[0]!.summary).toBe("the goal: Ship the export this month.");
    expect((await goal()).goal).toBe("Ship the export this month.\nNothing else.");
    await post(`${p}/goal`, { goal: "" });
    expect(db.setting("acme/widgets:goal")).toBeNull();
    expect(db.events(10, "acme/widgets")[0]!.summary).toBe("the goal was cleared");
    expect((await post(`${p}/goal`, { goal: "x".repeat(4001) })).status).toBe(400);
  });

  it("files a new issue on no queue, with an issue.opened event and no second one from the audit", async () => {
    const { db, get, post, p, created, dispatched } = setup();
    await get(`${p}/issues/audit`);
    const r = (await post(`${p}/issues/new`, { title: "  Pause the exam timer\n when the tab is hidden ", body: "It keeps counting.\nDone when: it pauses. " })) as unknown as { status: number; body: { issue: { id: string; title: string; url: string }; written: boolean } };
    expect(r).toEqual({ status: 200, body: { issue: { id: "12", title: "Pause the exam timer when the tab is hidden", url: "https://github.com/acme/widgets/issues/12" }, written: true } });
    expect(created).toEqual([{ title: "Pause the exam timer when the tab is hidden", body: "It keeps counting.\nDone when: it pauses." }]);
    expect(dispatched).toEqual({ n: 0, changed: 1 });
    const opened = () => db.events(20, "acme/widgets").filter((e) => e.type === "issue.opened").map((e) => `${e.actor}: ${e.summary}`);
    expect(opened()).toEqual(["owner: #12 Pause the exam timer when the tab is hidden"]);
    expect(JSON.parse(db.setting("acme/widgets:issues.seen")!)).toContain("12");
    expect(await post(`${p}/issues/new`, { title: " ", body: "" })).toEqual({ status: 400, body: { error: "the issue needs a title" } });
    expect((await post(`${p}/issues/new`, { title: "x".repeat(251) })).status).toBe(400);
    expect(created).toHaveLength(1);
  });

  it("refuses a new issue where the tracker cannot file one", async () => {
    const { post, p, tracker } = setup();
    delete (tracker as { create?: unknown }).create;
    expect(await post(`${p}/issues/new`, { title: "Something" })).toEqual({ status: 400, body: { error: "the github tracker cannot file an issue from the board" } });
  });

  it("takes issues off the queue, with an event of its own", async () => {
    const { db, post, p, marked, dispatched } = setup();
    const r = await post(`${p}/issues/mark`, { off: ["3"], plan: ["9"] });
    expect(r.status).toBe(200);
    expect(marked).toEqual(["9 plan", "3 off"]);
    expect(dispatched.n).toBe(1);
    expect(db.events(10, "acme/widgets").map((e) => `${e.type}: ${e.summary}`).slice(0, 2)).toEqual(["issues.unmark: took #3 off the queue", "issues.mark: queued #9 to plan"]);
    expect(await post(`${p}/issues/mark`, { off: ["3"], ready: ["3"] })).toEqual({ status: 400, body: { error: "#3: to build, to plan or off the queue, one of them" } });
  });

  it("refuses ids it cannot take, an id in both lists, nothing at all, and more than 50", async () => {
    const { post, p, marked, dispatched } = setup();
    expect((await post(`${p}/issues/mark`, { ready: ["3; rm -rf"] })).status).toBe(400);
    expect((await post(`${p}/issues/mark`, { ready: ["x".repeat(65)] })).status).toBe(400);
    expect(await post(`${p}/issues/mark`, { ready: ["3"], plan: ["3"] })).toEqual({ status: 400, body: { error: "#3: to build, to plan or off the queue, one of them" } });
    expect(await post(`${p}/issues/mark`, {})).toEqual({ status: 400, body: { error: "choose the issues to queue" } });
    const many = Array.from({ length: 30 }, (_, i) => String(i + 1));
    expect(await post(`${p}/issues/mark`, { ready: many, plan: many.map((n) => `ENG-${n}`) })).toEqual({ status: 400, body: { error: "at most 50 issues at a time" } });
    expect((await post(`${p}/issues/mark`, { ready: Array.from({ length: 51 }, (_, i) => String(i)) })).body.error).toBe("at most 50 issues at a time");
    expect(marked).toEqual([]);
    expect(dispatched.n).toBe(0);
  });

  it("says what was queued before the tracker refused one", async () => {
    const { db, post, p, marked, fail } = setup();
    fail("7");
    expect(await post(`${p}/issues/mark`, { ready: ["3", "7"], plan: ["9"] })).toEqual({ status: 400, body: { error: "queued #3 to build, then stopped: #7: gh issue edit: not found" } });
    expect(marked).toEqual(["3 ready"]);
    expect(db.events(10, "acme/widgets")[0]!.summary).toBe("queued #3 to build");
  });

  it("takes skip labels through the config, and reads the issues again after", async () => {
    const { get, post, p, reads, config, db } = setup();
    expect((await get(`${p}/issues/audit`)).body.findings[0]).toMatchObject({ kind: "skip-label", label: "blocked", issues: ["9"] });
    const r = await post(`${p}/config`, { patch: { tracker: { skipLabels: ["blocked"] } } });
    expect(r.status).toBe(200);
    expect(config.tracker.skipLabels).toEqual(["blocked"]);
    expect(db.events(10, "acme/widgets")[0]!.summary).toBe('tracker.skipLabels=["blocked"]');
    const after = await get(`${p}/issues/audit`);
    expect(reads.open).toBe(2);
    expect(after.body.skipLabels).toEqual(["blocked"]);
    expect(after.body.issues.find((i) => i.id === "9")!.state).toBe("skipped");
    expect(after.body.findings.map((f) => f.kind)).toEqual(["no-done-when"]);
    expect((await post(`${p}/config`, { patch: { tracker: { skipLabels: [""] } } })).status).toBe(400);
  });
});

describe("an audit of issues the planner cannot work on", () => {
  it("says how to fix them without planning", () => {
    const body = "Make it faster.";
    const a = auditIssues({ tracker: { readyLabel: "ready", planLabel: "shogun:plan", workingLabel: "shogun:working", reviewLabel: "shogun:review", skipLabels: [] }, issues: [{ id: "ENG-1", title: "Speed", body, url: "https://example.com/ENG-1", labels: [] }], live: [], canPlan: false, newIssue: newIssue({ kind: "linear", team: "ENG" }, "acme/widgets") });
    expect(a.canPlan).toBe(false);
    expect(a.findings.find((f) => f.kind === "no-done-when")?.detail).toBe("1 issue says nothing about when it is done: write a done when into it before queuing it");
  });
});

