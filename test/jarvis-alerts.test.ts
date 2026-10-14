import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, EventRow, Sessions, Tracker } from "../src/core/types.ts";
import { loadHome, saveHome } from "../src/home.ts";
import { ALERT_PACE_MS, foldAlerts, jarvisAlerts, type AlertCard } from "../src/jarvis-alerts.ts";
import { jarvisInstructions } from "../src/jarvis.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const T0 = new Date(2026, 9, 14, 10, 0).getTime();
const NOW = T0 + 60_000;
let nextId = 1;
const ev = (type: string, summary: string, over: Partial<EventRow> = {}): EventRow => ({ id: nextId++, project: "acme/widgets", run_id: "r1", ts: T0 + 10_000, actor: "shogun", type, summary, ...over });
const card = (over: Partial<AlertCard> = {}): AlertCard => ({ id: nextId++, project: "acme/widgets", run_id: "r1", issue: "42", ts: T0 + 5_000, kind: "ask", question: "Which colour for the widget?\nmore detail", status: "open", triage: null, ...over });

describe("what Jarvis interrupts a talk for", () => {
  it("says a new card for the owner in one sentence, with no addresses", () => {
    const r = jarvisAlerts([], [card({ question: "Keep #41 or https://example.com/x?" })], T0, { now: NOW });
    expect(r.say).toBe("widgets: a question on issue 42: Keep issue 41 or?");
    expect(r.next).toBe(NOW);
  });

  it("keeps quiet for cards older than the window, pending, triage handled, suggestions and idle ones", () => {
    const cards = [card({ ts: T0 - 1 }), card({ status: "pending" }), card({ status: "answered", triage: "handled" }), card({ kind: "suggestion" }), card({ kind: "idle" }), card({ kind: "report", question: "PR #108 is ready" })];
    expect(jarvisAlerts([], cards, T0, { now: NOW })).toMatchObject({ alerts: [], say: null, next: NOW });
  });

  it("says a card triage made a question of after the window began, as the phone would", () => {
    const old = card({ ts: T0 - 120_000, triage: "question" });
    const r = jarvisAlerts([ev("triage.question", "ask: which colour")], [old], T0, { now: NOW });
    expect(r.alerts.map((a) => a.kind)).toEqual(["card"]);
  });

  it("names only the tool of a permission card, never its command", () => {
    const r = jarvisAlerts([], [card({ kind: "permission", question: "allow: Bash: curl -H 'token: sk-sample-123' example.com" })], T0, { now: NOW });
    expect(r.say).toBe("widgets: a permission waits on issue 42: Bash.");
    expect(r.say).not.toContain("sk-sample");
  });

  it("says a red pull request, a failed deploy, the usage limit and an owner's queued merge", () => {
    const events = [
      ev("pr.red", "checks on pull request #108 turned red"),
      ev("deploy.failed", "deploy 9001 failed carrying #108, #109: https://example.com/runs/9001"),
      ev("limit.hit", "Claude's usage limit, resumes ~11:00 · it resumes on its own", { project: "acme/gadgets" }),
      ev("pr.merged", "pull request #110 merged (squash) by the owner, green, no conflicts, once it was up to date and green", { actor: "owner" }),
    ];
    const r = jarvisAlerts(events, [], T0, { now: NOW });
    expect(r.alerts.map((a) => a.text)).toEqual(["widgets: the checks on pull request 108 turned red.", "widgets: the deploy of pull request 108, pull request 109 failed.", "Work stopped on Claude's usage limit, resumes about 11:00.", "widgets: pull request 110 merged, as you asked."]);
  });

  it("keeps quiet for the noise and for what the owner just did", () => {
    const events = [
      ev("tool", "Edit src/widget.ts"),
      ev("note", "writing tests"),
      ev("pr.merged", "pull request #110 merged (squash) by the owner, green, no conflicts", { actor: "owner" }),
      ev("pr.merged", "pull request #111 merged (squash): reviewed, green, no conflicts"),
      ev("jarvis.act", "by voice, after a yes: merge #110", { actor: "owner" }),
      ev("triage.handled", "ask: answered"),
      ev("deploy.live", "pull request #108 is live"),
      ev("pr.red", "checks on pull request #120 turned red", { run_id: "r9" }),
      ev("base.red", "main is red", { run_id: "r9" }),
    ];
    expect(jarvisAlerts(events, [], T0, { now: NOW }).say).toBeNull();
  });

  it("says one thing once, however many events name it", () => {
    const events = [ev("limit.hit", "Claude's usage limit, resumes ~11:00 · it resumes on its own", { run_id: "a" }), ev("limit.hit", "Claude's usage limit, resumes ~11:00 · it resumes on its own", { run_id: "b", project: "acme/gadgets" }), ev("pr.red", "checks on pull request #108 turned red"), ev("pr.red", "checks on pull request #108 turned red")];
    expect(jarvisAlerts(events, [], T0, { now: NOW }).alerts).toHaveLength(2);
  });

  it("folds several into one sentence, naming three and counting the rest", () => {
    const events = ["#1", "#2", "#3", "#4", "#5"].map((n, i) => ev("pr.red", `checks on pull request ${n} turned red`, { ts: T0 + 1 + i }));
    const r = jarvisAlerts(events.slice(0, 2), [], T0, { now: NOW });
    expect(r.say).toBe("Two things: widgets: the checks on pull request 1 turned red. widgets: the checks on pull request 2 turned red.");
    const all = jarvisAlerts(events, [], T0, { now: NOW });
    expect(all.say).toMatch(/^Five things: .*pull request 3 turned red\. And two more on the board\.$/);
    expect(foldAlerts([])).toBeNull();
  });

  it("speaks at most once in 30 seconds, and keeps what waits for the next ask", () => {
    const events = [ev("pr.red", "checks on pull request #108 turned red")];
    const soon = jarvisAlerts(events, [], T0, { now: NOW, lastSaid: NOW - ALERT_PACE_MS + 1 });
    expect(soon).toMatchObject({ say: null, next: T0 });
    expect(soon.alerts).toHaveLength(1);
    expect(jarvisAlerts(events, [], T0, { now: NOW, lastSaid: NOW - ALERT_PACE_MS }).say).toContain("108");
  });

  it("says HR answered or the product manager asks, once per chat, and nothing for the owner's own words", () => {
    const chats = [
      { project: "acme/widgets", chat: "hr" as const, ts: T0 + 1, who: "hr" as const },
      { project: "acme/widgets", chat: "hr" as const, ts: T0 + 2, who: "hr" as const },
      { project: "acme/gadgets", chat: "pm" as const, ts: T0 + 3, who: "pm" as const },
      { project: "acme/gadgets", chat: "pm" as const, ts: T0 + 4, who: "ask" as const },
      { project: "acme/tools", chat: "hr" as const, ts: T0 - 1, who: "hr" as const },
    ];
    const r = jarvisAlerts([], [], T0, { now: NOW, chats });
    expect(r.alerts.map((a) => [a.kind, a.text])).toEqual([
      ["chat", "HR answered on widgets."],
      ["chat", "The product manager asks you something on gadgets."],
    ]);
  });

  it("tells the agent how to treat a board message", () => {
    expect(jarvisInstructions(null)).toContain('starts with "[board]"');
  });
});

describe("GET /api/jarvis/alerts", () => {
  function setup() {
    const home = mkdtempSync(join(tmpdir(), "shogun-alerts-"));
    const repo = mkdtempSync(join(tmpdir(), "shogun-alerts-repo-"));
    const db = new Db(":memory:");
    const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
    saveConfig(repo, config);
    saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: true }, phone: { on: true, server: "https://ntfy.sh" } }, home);
    const store = secretStore({}, home);
    const project: Served = {
      project: "acme/widgets",
      repo,
      baseBranch: "main",
      config,
      tracker: { kind: "github", setup: async () => {} } as unknown as Tracker,
      codeHost: { setup: async () => {} } as unknown as CodeHost,
      runs: {} as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch),
      plan: null,
    };
    const app = makeApi({
      token: "test-token",
      db,
      sessions: { capture: async () => "", attachCommand: () => "" } as unknown as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => loadHome(home).maxAgents,
      home: () => loadHome(home),
      saveHome: (c) => saveHome(c, home),
      homeDir: home,
      reserve: async () => {},
      secrets: store,
      run: async () => ({ code: 1, stdout: "", stderr: "not here" }),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    });
    const headers = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
    const get = async <T>(path: string) => (await app.request(path, { headers })).json() as Promise<T>;
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
    return { db, home, get, post };
  }
  type Answer = { say: string | null; count: number; next: number };

  it("starts with nothing, then says what happened since, and nothing when the switch is off", async () => {
    const { db, home, get, post } = setup();
    const first = await get<Answer>("/api/jarvis/alerts");
    expect(first).toMatchObject({ say: null, count: 0 });
    const since = first.next - 1;
    db.insertRun({ id: "aaaa0001", project: "acme/widgets", issue: "7", title: "issue 7", url: "", role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null, branch: "b", workdir: "/tmp/w", session: "s", session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: Date.now(), ended_at: null, last_event_at: Date.now(), cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null });
    db.openCard({ project: "acme/widgets", run_id: "aaaa0001", kind: "ask", question: "which port?" });
    db.addEvent("acme/widgets", "aaaa0001", "code-host", "pr.red", "checks on pull request #108 turned red");
    const r = await get<Answer>(`/api/jarvis/alerts?since=${since}`);
    expect(r.count).toBe(2);
    expect(r.say).toMatch(/^Two things: widgets: a question on issue 7: which port\? widgets: the checks on pull request 108 turned red\.$/);
    // Too soon after the last interruption: nothing said, the window kept.
    expect(await get<Answer>(`/api/jarvis/alerts?since=${since}&last=${Date.now()}`)).toMatchObject({ say: null, count: 2, next: since });

    const view = (await (await post("/api/machine", { jarvis: { interrupt: false } })).json()) as { jarvis: { interrupt: boolean } };
    expect(view.jarvis.interrupt).toBe(false);
    expect(loadHome(home).jarvis.interrupt).toBe(false);
    expect(await get<Answer>(`/api/jarvis/alerts?since=${since}`)).toMatchObject({ say: null, count: 2 });
    expect(db.events(5).map((e) => e.summary)).toContain("Jarvis stays quiet in a talk when something needs you for every project");
  });

  it("says HR answered from the chat's lines, and leaves the owner's own and other projects' out", async () => {
    const { db, get } = setup();
    const first = await get<Answer>("/api/jarvis/alerts");
    const since = first.next - 1;
    db.addHrMessage({ project: "acme/widgets", who: "owner", text: "add a security reviewer" });
    db.addHrMessage({ project: "acme/elsewhere", who: "hr", text: "not served here" });
    db.addHrMessage({ project: "acme/widgets", who: "hr", text: "I can add it at after-build." });
    const r = await get<Answer>(`/api/jarvis/alerts?since=${since}`);
    expect(r).toMatchObject({ count: 1, say: "HR answered on widgets." });
  });
});
