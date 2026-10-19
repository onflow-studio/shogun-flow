import { describe, expect, it } from "vitest";
import type { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, PrState, Run, Sessions, Tracker } from "../src/core/types.ts";
import { TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { issueStory, readPr, readRun, spoken, type PrInfo } from "../src/jarvis-tools/see.ts";
import { plainText, spokenIssue } from "../src/jarvis-tools/issue.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import type { TimelineView } from "../src/timeline.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function run(id: string, over: Partial<Run> = {}): Run {
  return {
    id, project: "acme/widgets", issue: "42", title: "Fix the widget", url: "https://example.com/acme/widgets/issues/42", role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null,
    branch: "shogun/42", workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: NOW - 25 * MIN, ended_at: null,
    last_event_at: NOW, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
  };
}

const prState: PrState = { number: 41, url: "https://example.com/acme/widgets/pull/41", state: "open", checks: "red", branch: "shogun/42", head: "abc", mergeable: true, held: false, files: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts", "src/f.ts", "test/a.test.ts"], failed: ["lint", "test (node 22)"] };

/** A fake board: each path answers from its fixture; the calls are kept. */
function fake(answers: Record<string, unknown>): ToolCtx & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async call<T>(method: string, path: string): Promise<T> {
      asked.push(`${method} ${path}`);
      if (!(path in answers)) throw new Error(`no fixture for ${path}`);
      return answers[path] as T;
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => NOW,
  };
}
const P = `/api/p/${encodeURIComponent("acme/widgets")}`;

describe("Jarvis sees everything", () => {
  it("lists the three tools, none of them acting", () => {
    for (const name of ["read_pr", "read_run", "issue_story"]) expect(TOOLS.find((t) => t.name === name)?.acts).toBeFalsy();
    expect(readPr.mark({ pr: "#41" })).toBe("reading PR 41");
    expect(readRun.mark({ issue: "42" })).toBe("watching the run on 42");
    expect(issueStory.mark({ issue: "SKL-12" })).toBe("reading the story of SKL-12");
  });

  it("reads a red pull request: which checks failed, conflicts, the review, the merge line and the top files", async () => {
    const info: PrInfo = {
      pr: prState,
      runs: [
        { id: "r1", issue: "42", title: "Fix the widget", role: "builder", status: "done", stage: null, ending: "handed over" },
        { id: "r2", issue: "42", title: "Fix the widget", role: "reviewer", status: "done", stage: null, ending: "changes asked" },
      ],
      review: { verdict: "changes", reason: "the widget test does not cover the empty case" },
      line: { place: null, issue: "42", title: "Fix the widget", url: "", run: "r3", role: "ci-fixer", pr: 41, state: "red", text: "red: the ci-fixer is at work" },
    };
    const ctx = fake({ [`${P}/pr/41`]: info });
    const said = await readPr.run({ project: "widgets", pr: "#41" }, ctx);
    expect(ctx.asked).toEqual([`GET ${P}/pr/41`]);
    expect(said).toContain("Pull request #41 for #42: Fix the widget.");
    expect(said).toContain("Checks red: lint, test (node 22) failed.");
    expect(said).toContain("No conflicts.");
    expect(said).toContain("The reviewer asked for changes: the widget test does not cover the empty case");
    expect(said).toContain("Merge line: red: the ci-fixer is at work.");
    expect(said).toContain("It changes 7 files: src/a.ts, src/b.ts, src/c.ts, src/d.ts, src/e.ts and 2 more.");
    expect(said).toContain("builder ended: handed over; reviewer ended: changes asked");
    expect(said).not.toMatch(/https?:/);
  });

  it("says when the code host did not answer, or the project or number is wrong", async () => {
    const ctx = fake({ [`${P}/pr/9`]: { pr: null, runs: [], review: null, line: null } });
    expect(await readPr.run({ project: "acme/widgets", pr: "9" }, ctx)).toContain("The code host did not answer, and no run on this board worked on it.");
    expect(await readPr.run({ project: "acme/widgets", pr: "nine" }, ctx)).toBe("That is not a pull request number.");
    expect(await readPr.run({ project: "nothing", pr: "9" }, ctx)).toContain('No project "nothing"');
  });

  it("watches the live run on an issue: status, stage, how long, its latest lines and its open card", async () => {
    const live = run("r2", { stage: "running the tests", pr: 41 });
    const ctx = fake({
      [`${P}/issues/42/runs`]: { runs: [{ ...run("r1", { status: "done", ended_at: NOW - 60 * MIN }), ending: "handed over" }, { ...live, ending: null }] },
      [`${P}/runs/r2`]: {
        run: live,
        events: [
          { id: 5, ts: NOW - 2 * MIN, type: "tool", summary: "Bash: pnpm test" },
          { id: 4, ts: NOW - 3 * MIN, type: "note", summary: "The widget needs a guard for the empty list" },
          { id: 3, ts: NOW - 4 * MIN, type: "hook", summary: "plumbing" },
        ],
        cards: [{ id: 7, kind: "ask", status: "open", question: "Keep the old API?\nmore below" }],
      },
    });
    const said = await readRun.run({ project: "acme/widgets", issue: "#42" }, ctx);
    expect(said).toContain("The builder on #42, Fix the widget, is working, 25 minutes in.");
    expect(said).toContain("Now: running the tests.");
    expect(said).toContain("Its pull request is #41.");
    expect(said).toContain("1 other run on this issue before it.");
    expect(said).toContain("3 minutes ago: The widget needs a guard for the empty list");
    expect(said).not.toContain("plumbing");
    expect(said).toContain("Open card, ask: Keep the old API?");
  });

  it("reads the latest run when none is live, and says when there is none", async () => {
    const ended = run("r1", { status: "done", outcome: "ok", role: "reviewer", ended_at: NOW - 2 * 60 * MIN, started_at: NOW - 140 * MIN });
    const ctx = fake({ [`${P}/issues/42/runs`]: { runs: [{ ...ended, ending: "review ok" }] }, [`${P}/runs/r1`]: { run: ended, events: [], cards: [] }, [`${P}/issues/43/runs`]: { runs: [] } });
    expect(await readRun.run({ project: "acme/widgets", issue: "42" }, ctx)).toContain("The reviewer on #42, Fix the widget, ended 2 hours ago: review ok. It ran 20 minutes.");
    expect(await readRun.run({ project: "acme/widgets", issue: "43" }, ctx)).toBe("No run on #43 in acme/widgets yet.");
  });

  it("tells an issue's story from its timeline line, or from its runs once it fell off", async () => {
    const view: TimelineView = {
      count: 1,
      moving: 1,
      days: [
        {
          day: "today",
          ts: NOW,
          items: [
            {
              issue: "42", title: "Fix the widget", url: "", pr: 41, stage: "reviewing", line: "built → PR #41 → checks red", now: "checks red", at: NOW, merged: false, auto: false, live: false, page: "/development",
              steps: [
                { text: "queued", at: NOW - 90 * MIN, stage: "waiting" },
                { text: "built", at: NOW - 30 * MIN, stage: "building" },
                { text: "PR #41", at: NOW - 30 * MIN, stage: "reviewing" },
                { text: "checks red", at: null, stage: "reviewing" },
              ],
              runs: [{ id: "r1", role: "builder", status: "done", ending: "handed over", started_at: NOW - 80 * MIN, ended_at: NOW - 30 * MIN, pr: 41, tier: null, agent: "claude", account: null }],
              cards: [],
            },
          ],
        },
      ],
    };
    const ctx = fake({ [`${P}/timeline`]: view, [`${P}/issues/7/runs`]: { runs: [{ ...run("r9", { issue: "7", title: "Old one", status: "done", ended_at: NOW - 12 * 1440 * MIN, pr: 3 }), ending: "merged" }] }, [`${P}/issues/8/runs`]: { runs: [] } });
    const said = await issueStory.run({ project: "acme/widgets", issue: "42" }, ctx);
    expect(said).toContain("#42: Fix the widget. Stage: reviewing.");
    expect(said).toContain("Now: checks red.");
    expect(said).toContain("queued, 1 hour ago");
    expect(said).toContain("built, 30 minutes ago");
    expect(said).toContain("Runs: builder handed over.");
    expect(await issueStory.run({ project: "acme/widgets", issue: "7" }, ctx)).toBe("#7: Old one. Nothing moved on it in the last week. Its runs, oldest first: builder ended: merged, 12 days ago. Its pull request is #3.");
    expect(await issueStory.run({ project: "acme/widgets", issue: "8" }, ctx)).toContain("Nothing on this board has moved #8");
  });

  it("says spans the way they are spoken", () => {
    expect([spoken(20_000), spoken(MIN), spoken(25 * MIN), spoken(60 * MIN), spoken(30 * 60 * MIN), spoken(3 * 1440 * MIN)]).toEqual(["under a minute", "1 minute", "25 minutes", "1 hour", "30 hours", "3 days"]);
  });
});

describe("the API Jarvis sees through", () => {
  function setup() {
    const db = new Db(":memory:");
    const codeHost = { pr: async (n: number) => (n === 41 ? prState : null) } as unknown as CodeHost;
    const served: Served = {
      project: "acme/widgets",
      repo: "/src/acme/widgets",
      baseBranch: "main",
      config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
      tracker: {} as Tracker,
      codeHost,
      runs: {
        reviewOf: (pr: number) => (pr === 41 ? { verdict: "ok", reason: null } : { verdict: "none", reason: null }),
        mergeLineView: () => [{ place: 1, issue: "42", title: "Fix the widget", url: "", run: "r2", role: "reviewer", pr: 41, state: "next", text: "next to merge" }],
        parks: () => [],
      } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Phone,
      plan: null,
    };
    db.insertRun(run("r1", { status: "done", pr: 41, ended_at: NOW - 30 * MIN }));
    db.insertRun(run("r2", { role: "reviewer", status: "done", outcome: "ok", pr: 41, started_at: NOW - 20 * MIN, ended_at: NOW - 10 * MIN }));
    db.insertRun({ ...run("g1"), project: "acme/gadgets" });
    const app = makeApi({
      token: "test-token",
      db,
      sessions: { capture: async () => "", attachCommand: (s: string) => `attach ${s}` } as unknown as Sessions,
      projects: () => [served],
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
    const get = async (path: string) => {
      const res = await app.request(path, { headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token" } });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    return { get };
  }

  it("gives a pull request with its runs, its review and its place in the merge line", async () => {
    const { get } = setup();
    const { status, body } = await get(`${P}/pr/41`);
    expect(status).toBe(200);
    expect(body.pr).toMatchObject({ number: 41, checks: "red", failed: ["lint", "test (node 22)"] });
    expect((body.runs as Array<{ role: string; ending: string }>).map((r) => [r.role, r.ending])).toEqual([
      ["builder", "handed over"],
      ["reviewer", "review ok"],
    ]);
    expect(body.review).toEqual({ verdict: "ok", reason: null });
    expect(body.line).toMatchObject({ place: 1, text: "next to merge" });
    expect((await get(`${P}/pr/abc`)).status).toBe(400);
    const unknown = await get(`${P}/pr/9`);
    expect(unknown.body).toEqual({ pr: null, runs: [], review: null, line: null });
  });

  it("gives an issue's runs, of this project only", async () => {
    const { get } = setup();
    const { body } = await get(`${P}/issues/42/runs`);
    expect((body.runs as Array<{ id: string }>).map((r) => r.id)).toEqual(["r1", "r2"]);
    expect((await get(`${P}/issues/%2342/runs`)).body.runs).toHaveLength(2);
    expect((await get(`/api/p/${encodeURIComponent("acme/gadgets")}/issues/42/runs`)).status).toBe(404);
  });

  it("watches a live run even when an outcome is written before it ends", async () => {
    const live = run("r2", { status: "checking", outcome: "ok", stage: "waiting on checks" });
    const ctx = fake({
      [`${P}/issues/42/runs`]: { runs: [{ ...live, ending: "review ok" }, { ...run("r3", { status: "done", ended_at: NOW - MIN, outcome: "ok", role: "reviewer" }), ending: "review ok" }] },
      [`${P}/runs/r2`]: { run: live, events: [], cards: [] },
    });
    expect(await readRun.run({ project: "acme/widgets", issue: "42" }, ctx)).toContain("The builder on #42, Fix the widget, is waiting on its pull request's checks");
    expect(ctx.asked).toContain(`GET ${P}/runs/r2`);
  });
});

describe("read_issue for the ear", () => {
  it("makes a markdown description plain sentences, code and links gone, cut near 600", () => {
    const md = "## Why\nThe **widget** breaks on [empty lists](https://example.com/x).\n\n```ts\nconst a = 1;\n```\n- [ ] add a guard\n- keep `list()` fast\n| a | b |\n|---|---|\n| 1 | 2 |\n<!-- hidden -->";
    const t = plainText(md);
    expect(t).toBe("Why. The widget breaks on empty lists. (a code block). add a guard. keep list() fast. a, b. 1, 2.");
    expect(t).not.toMatch(/https?:|[`#*|]/);
    const long = plainText("word ".repeat(400));
    expect(long.length).toBeLessThanOrEqual(600);
    expect(long.endsWith("…")).toBe(true);
  });

  it("keeps the issue's head and makes only the description plain", () => {
    const raw = "#42: Fix the widget\nOpen.\nLabels: ready.\n\n# Steps\n1. open `widgets`";
    expect(spokenIssue(raw)).toBe("#42: Fix the widget\nOpen.\nLabels: ready.\n\nSteps. open widgets.");
    expect(spokenIssue("#42: x\nOpen.\n\n(no description)")).toBe("#42: x\nOpen.\n\n(no description)");
  });
});
