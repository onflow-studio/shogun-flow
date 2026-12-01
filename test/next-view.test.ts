import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi } from "../src/server/api.ts";
import { describe, expect, it } from "vitest";
import type { AuditIssue, IssueAudit, ParkView, PipelineView } from "../src/web/api.ts";
import { groupRows, matches, nextLists, onNow, projectLists, unusualFlags, waitWords } from "../src/web/next.ts";

const issue = (id: string, state: AuditIssue["state"], over: Partial<AuditIssue> = {}): AuditIssue => ({ id, title: `Sample issue ${id}`, url: `https://github.com/acme/widgets/issues/${id}`, labels: [], state, waits: null, flags: [], ...over });
const audit = (issues: AuditIssue[], over: Partial<IssueAudit> = {}): IssueAudit => ({ counts: { open: issues.length, ready: 0, plan: 0, working: 0, review: 0, skipped: 0, waiting: 0 }, findings: [], issues, skipLabels: ["blocked"], canPlan: true, newIssue: { url: "", where: "github" }, ...over });
const park = (id: string): ParkView => ({ issue: id, probe: { kind: "date", until: 0 }, since: 0, line: "waiting until 27 Oct", what: "27 Oct" });

describe("Next's lists", () => {
  const a = audit(
    [
      issue("1", "ready"),
      issue("2", "plan"),
      issue("3", "working"),
      issue("4", "review"),
      issue("5", "next"),
      issue("6", "next"),
      issue("7", "open", { flags: ["no-done-when", "large"] }),
      issue("8", "skipped", { labels: ["Blocked"] }),
      issue("9", "skipped", { labels: ["human task"] }),
      issue("10", "open"),
    ],
    { pull: { on: true, target: 6, next: ["6", "5"], line: "" } },
  );

  it("lists what is queued with what it is queued for, ranks Up next by the pull, puts parked and held issues on Waiting, and leaves the backlog and what an agent has in hand out", () => {
    const l = projectLists("acme/widgets", a, [park("10")]);
    expect(l.queued.map((r) => [r.issue.id, r.to])).toEqual([["1", "build"], ["2", "plan"]]);
    expect(l.upNext.map((r) => r.issue.id)).toEqual(["6", "5"]);
    expect([...l.queued, ...l.upNext, ...l.waiting].map((r) => r.issue.id)).not.toContain("7");
    expect(l.waiting.map((r) => [r.issue.id, r.why])).toEqual([
      ["8", "held by “Blocked”"],
      ["10", "waiting until 27 Oct"],
    ]);
  });

  it("leaves out an issue already on Now, though the audit still calls it open, but not a merged one", () => {
    const item = (issue: string, over: object = {}) => ({ issue, title: "", url: "", run: null, role: null, pr: null, held: null, ...over }) as unknown as PipelineView["stages"][number]["items"][number];
    const stage = (key: string, items: Array<string | ReturnType<typeof item>>) => ({ key, count: items.length, detail: "", state: "moving", items: items.map((i) => (typeof i === "string" ? item(i) : i)) }) as unknown as PipelineView["stages"][number];
    const pipeline = { stages: [stage("ready", ["7"]), stage("building", ["6"]), stage("merged", ["5"])], merged: { day: 0, week: 0, auto: 0 } } as PipelineView;
    const l = projectLists("acme/widgets", a, [park("10")], pipeline);
    expect(l.upNext.map((r) => r.issue.id)).toEqual(["5"]);
    expect([...onNow(pipeline)].sort()).toEqual(["6", "7"]);
  });

  it("queues in the pipeline's order, saying what holds each beyond a free place; a planner at work is Now's", () => {
    const item = (issue: string, over: object = {}) => ({ issue, title: `Sample issue ${issue}`, url: "", run: null, role: null, pr: null, held: null, ...over }) as unknown as PipelineView["stages"][number]["items"][number];
    const stage = (key: string, items: Array<ReturnType<typeof item>>) => ({ key, count: items.length, detail: "", state: "moving", items }) as unknown as PipelineView["stages"][number];
    const b = audit([issue("1", "ready"), issue("2", "plan"), issue("3", "plan"), issue("4", "ready"), issue("5", "ready")]);
    const pipeline = {
      stages: [
        stage("waiting", [item("4", { held: "waits for #9" }), item("1", { held: "the cap of 3 is reached" })]),
        stage("planning", [item("3", { run: "r3", role: "planner" }), item("2", { held: "to plan once a place is free" })]),
      ],
      merged: { day: 0, week: 0, auto: 0 },
    } as PipelineView;
    const l = projectLists("acme/widgets", b, [], pipeline);
    expect(l.queued.map((r) => [r.issue.id, r.to, r.why])).toEqual([
      ["4", "build", "waits for #9"],
      ["1", "build", undefined],
      ["2", "plan", "to plan once a place is free"],
      ["5", "build", undefined],
    ]);
    expect(onNow(pipeline).has("3")).toBe(true);
  });

  it("ranks by the audit's own next issues where the tracker has no pull", () => {
    expect(projectLists("acme/widgets", { ...a, pull: undefined }).upNext.map((r) => r.issue.id)).toEqual(["5", "6"]);
  });

  it("shows only the unusual flags", () => {
    expect(unusualFlags(["no-done-when", "large", "parent"])).toEqual(["large", "parent"]);
    expect(unusualFlags(["no-done-when"])).toEqual([]);
  });

  it("filters by ref and title, across projects in their order", () => {
    expect(matches(issue("12", "open", { title: "[Billing] Retry the charge" }), "#12")).toBe(true);
    expect(matches(issue("ENG-4", "open"), "eng-4")).toBe(true);
    expect(matches(issue("12", "open", { title: "Retry the charge" }), "charge")).toBe(true);
    expect(matches(issue("12", "open"), "export")).toBe(false);
    const both = nextLists(["acme/gadgets", "acme/widgets"], { "acme/widgets": a, "acme/gadgets": audit([issue("40", "open", { title: "Document the API" }), issue("41", "ready")]) }, {}, "");
    expect(both.queued.map((r) => `${r.project} ${r.issue.id}`)).toEqual(["acme/gadgets 41", "acme/widgets 1", "acme/widgets 2"]);
    expect(nextLists(["acme/widgets"], { "acme/widgets": a }, {}, "#2").queued.map((r) => r.issue.id)).toEqual(["2"]);
  });

  it("groups rows by project, cut to five with how many more", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ project: "acme/widgets", issue: issue(String(i), "open") }));
    const g = groupRows([...rows, { project: "acme/tools", issue: issue("1", "open") }], ["acme/tools", "acme/widgets", "acme/gadgets"], 5);
    expect(g.map((x) => [x.project, x.rows.length, x.total, x.more])).toEqual([
      ["acme/tools", 1, 1, 0],
      ["acme/widgets", 5, 7, 2],
    ]);
  });
});

describe("the park field", () => {
  it("makes the park field's words a wait", () => {
    expect(waitWords("3 days")).toBe("wait 3 days");
    expect(waitWords(" wait for pkg@1.2.3 ")).toBe("wait for pkg@1.2.3");
  });
});

describe("Next's moves through issues/mark", () => {
  function setup(withClose: boolean) {
    const tmp = () => mkdtempSync(join(tmpdir(), "shogun-next-"));
    const home = tmp();
    const repo = tmp();
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: false, server: "https://ntfy.sh" } }, home);
    const store = secretStore({}, home);
    const done: string[] = [];
    const tracker = {
      kind: "github",
      open: async () => [{ id: "7", title: "Sample issue 7", body: "", url: "https://github.com/acme/widgets/issues/7", labels: [] }],
      ready: async () => [],
      next: async () => [],
      mark: async (id: string, as: string) => void done.push(`${id} ${as}`),
      ...(withClose ? { close: async (id: string) => void done.push(`${id} closed`) } : {}),
    };
    const project = { project: "acme/widgets", repo, baseBranch: "main", config, tracker, codeHost: {}, runs: {}, roles: () => [], rolesDir: "", phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch), plan: null };
    const app = makeApi({
      token: "test-token", db, sessions: {} as never, projects: () => [project as never], problems: () => [], mode: () => "dry", setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }), maxAgents: () => 3, home: () => loadHome(home), saveHome: (c) => saveHome(c, home),
      reserve: async () => {}, secrets: store, dispatch: async () => {}, reload: async () => {}, changed: () => {}, listeners: new Set(),
    });
    const post = async (body: unknown) => {
      const r = await app.request(`/api/p/${encodeURIComponent("acme/widgets")}/issues/mark`, { method: "POST", headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token", "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as { error?: string } };
    };
    return { post, done, db };
  }

  it("lines an issue up next, and drops one by closing it where the tracker closes, else as won't do", async () => {
    const a = setup(true);
    expect((await a.post({ next: ["7"], drop: ["9"] })).status).toBe(200);
    expect(a.done).toEqual(["7 next", "9 closed"]);
    expect(a.db.events(10, "acme/widgets").map((e) => `${e.type}: ${e.summary}`)).toEqual(expect.arrayContaining(["issues.mark: lined up #7 next", "issues.drop: dropped #9"]));
    const b = setup(false);
    await b.post({ drop: ["9"] });
    expect(b.done).toEqual(["9 wont-do"]);
    expect((await b.post({ next: ["7"], off: ["7"] })).body.error).toBe("#7: to build, to plan or off the queue, one of them");
  });
});
