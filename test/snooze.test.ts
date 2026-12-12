import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import type { Phone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import { RunManager, SNOOZE_MS } from "../src/core/runs.ts";
import type { Card, CodeHost, Issue, Notifier, Run, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { Snoozed } from "../src/web/Inbox.tsx";
import { HELD } from "../src/core/types.ts";

const P = "acme/widgets";
const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };

function row(id: string, n: number, over: Partial<Run> = {}): Run {
  const now = Date.now();
  return {
    id, project: P, issue: String(n), title: `issue ${n}`, url: `https://github.com/${P}/issues/${n}`, role: "builder", role_version: "v1", agent: "claude", status: "waiting", stage: null, pr: null,
    branch: `shogun/${n}`, workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now, ended_at: null,
    last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
  };
}

describe("the runs that wait for the owner", () => {
  it("are the idle or held runs with a card only the owner closes, snoozed or not, and no other", () => {
    const db = new Db(":memory:");
    const ids = (project?: string) => db.waitingRuns(project).map((r) => r.id);
    db.insertRun(row("aaaa0001", 1, { status: "idle" }));
    db.insertRun(row("aaaa0002", 2, { status: "waiting" }));
    db.insertRun(row("aaaa0003", 3, { status: "idle" }));
    db.insertRun(row("aaaa0004", 4, { status: "working" }));
    db.insertRun(row("aaaa0005", 5, { status: "idle" }));
    db.insertRun(row("aaaa0006", 6, { status: "idle" }));
    db.insertRun(row("aaaa0007", 7, { status: "idle", project: "acme/gadgets" }));
    const blocked = db.openCard({ project: P, run_id: "aaaa0001", kind: "blocked", question: "No database" });
    db.openCard({ project: P, run_id: "aaaa0002", kind: "ask", question: "Which port?" });
    // Idle with no card (a turn that just ended, a session stopped on the usage limit): it still holds its place.
    // At work again with its card not closed yet: it holds its place.
    db.openCard({ project: P, run_id: "aaaa0004", kind: "idle", question: "the agent stopped" });
    // A card triage still reads is not the owner's yet, and a report asks for no answer the run waits on.
    db.openCard({ project: P, run_id: "aaaa0005", kind: "blocked", question: "No key", status: "pending" });
    db.openCard({ project: P, run_id: "aaaa0006", kind: "report", question: "pull request #4 is ready" });
    db.openCard({ project: "acme/gadgets", run_id: "aaaa0007", kind: "plan", question: "the plan is written, build it?" });
    expect(ids(P)).toEqual(["aaaa0001", "aaaa0002"]);
    expect(ids()).toEqual(["aaaa0001", "aaaa0002", "aaaa0007"]);
    // Snoozed, the run waits for the owner all the same.
    db.snoozeCard(blocked.id, Date.now() + SNOOZE_MS);
    expect(ids(P)).toEqual(["aaaa0001", "aaaa0002"]);
    // Answered, and the run back at work: it counts again.
    db.closeCard(blocked.id, "answered", "use sqlite");
    db.updateRun("aaaa0001", { status: "working" });
    expect(ids(P)).toEqual(["aaaa0002"]);
  });
});

describe("a snoozed card in the database", () => {
  it("leaves the open cards until its time, is listed as snoozed meanwhile, and wakes once due", () => {
    const db = new Db(":memory:");
    db.insertRun(row("aaaa0001", 7));
    const card = db.openCard({ project: P, run_id: "aaaa0001", kind: "ask", question: "Which port?" });
    const other = db.openCard({ project: P, run_id: "aaaa0001", kind: "blocked", question: "No database" });
    const now = 1_000_000;
    expect(db.snoozeCard(card.id, now + SNOOZE_MS)).toBe(true);
    expect(db.openCards(undefined, P, false, now).map((c) => c.id)).toEqual([other.id]);
    expect(db.openCards("aaaa0001", undefined, true, now).map((c) => c.id)).toEqual([other.id]);
    expect(db.snoozedCards(P, now).map((c) => [c.id, c.snoozed_until])).toEqual([[card.id, now + SNOOZE_MS]]);
    expect(db.getCard(card.id)!.status).toBe("open");
    // Not due yet: nothing wakes.
    expect(db.wakeSnoozed(P, now + SNOOZE_MS - 1)).toEqual([]);
    const woken = db.wakeSnoozed(P, now + SNOOZE_MS);
    expect(woken.map((c) => [c.id, c.snoozed_until])).toEqual([[card.id, null]]);
    expect(db.openCards(undefined, P, false, now + SNOOZE_MS).map((c) => c.id)).toEqual([card.id, other.id]);
    expect(db.snoozedCards(P, now + SNOOZE_MS)).toEqual([]);
    // Only an open card can be snoozed.
    db.closeCard(other.id, "dismissed", null);
    expect(db.snoozeCard(other.id, now + SNOOZE_MS)).toBe(false);
  });

  it("is a column added to an older table", () => {
    const db = new Db(join(mkdtempSync(join(tmpdir(), "shogun-snooze-")), "shogun.db"));
    const card = db.openCard({ project: P, run_id: null, issue: "7", kind: "stuck", question: "#7 waits for #3" });
    expect(db.getCard(card.id)!.snoozed_until).toBeNull();
  });
});

describe("the run manager", () => {
  function manager() {
    const db = new Db(":memory:");
    const sent: Array<{ card: Card; run: Run | null }> = [];
    const notifier: Notifier = { kind: "fake", cardOpened: async (card, run) => void sent.push({ card, run }) };
    const tracker = { kind: "fake", claim: async () => {}, release: async () => {}, handOver: async () => {}, pr: async () => null, prForBranch: async () => null } as unknown as Tracker;
    const workspace: Workspace = { kind: "fake", prepare: async () => tmpdir(), head: async () => null, release: async () => "removed" };
    const sessions = { start: async () => {}, list: async () => new Map(), capture: async () => "", sendText: async () => {}, sendKeys: async () => {}, kill: async () => {}, attachCommand: () => "" } as Sessions;
    const runs = new RunManager({
      db,
      project: P,
      baseBranch: "main",
      dataDir: mkdtempSync(join(tmpdir(), "shogun-test-")),
      tracker,
      codeHost: tracker as unknown as CodeHost,
      workspace,
      agent: new ClaudeAgent(),
      sessions,
      notifiers: [notifier],
      roles: () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}", "built-in")],
      settings: () => ({ permissions: "auto", model: null, off: ["reviewer", "triage"], merge: { auto: false, method: "squash" } }),
      mayStart: () => true,
      hookCommand: (e) => `hook ${e}`,
      guardCommand: "guard",
      env: () => ({}),
      changed: () => {},
    });
    return { db, runs, sent };
  }

  it("snoozes an open card with an event, leaves its run as it is, and wakes it on the monitor pass with the notifiers told again", async () => {
    const { db, runs, sent } = manager();
    const started = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(started.id, "Stop", { last_assistant_message: "BLOCKED: the tests need a database" });
    const [card] = db.openCards();
    expect(card).toBeDefined();
    expect(sent).toHaveLength(1);
    const now = Date.now();
    runs.snooze(card!.id, "owner", now);
    expect(db.openCards()).toEqual([]);
    expect(db.getRun(started.id)!.status).toBe("idle");
    const events = () => db.runEvents(started.id).map((e) => [e.actor, e.type, e.summary]);
    expect(events().find((e) => e[1] === "card.snoozed")?.[0]).toBe("owner");
    expect(events().find((e) => e[1] === "card.snoozed")?.[2]).toMatch(/^blocked: back at \d\d:\d\d: the tests need a database/);
    // Snoozing it again, or a card that is not open, does nothing.
    runs.snooze(card!.id, "owner", now);
    expect(events().filter((e) => e[1] === "card.snoozed")).toHaveLength(1);
    // Before its time the monitor leaves it; at its time the card is back and the phone told again.
    await runs.monitor();
    expect(db.openCards()).toEqual([]);
    db.snoozeCard(card!.id, now - 1);
    await runs.monitor();
    expect(db.openCards().map((c) => c.id)).toEqual([card!.id]);
    expect(events().find((e) => e[1] === "card.woke")?.[2]).toBe("blocked: back from its snooze: the tests need a database");
    expect(sent).toHaveLength(2);
    expect(sent[1]!.card.id).toBe(card!.id);
    expect(sent[1]!.run?.id).toBe(started.id);
  });
});

describe("the API", () => {
  const host = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
  const appOf = (db: Db, runs: Partial<RunManager>, mode: "dry" | "live" = "dry") => {
    const project: Served = {
      project: P,
      repo: "/src/widgets",
      baseBranch: "main",
      config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
      tracker: {} as Tracker,
      codeHost: {} as CodeHost,
      runs: { mergeLineView: () => [], parks: () => [], ...runs } as unknown as RunManager,
      roles: () => [],
      rolesDir: "",
      phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as Phone,
      plan: null,
    };
    return makeApi({
      token: "test-token",
      db,
      sessions: { capture: async () => "", attachCommand: (s: string) => `attach ${s}` } as unknown as Sessions,
      projects: () => [project],
      problems: () => [],
      mode: () => mode,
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
  };

  it("snoozes a card of the project through its route, and lists the snoozed ones apart from the open ones", async () => {
    const db = new Db(":memory:");
    db.setSetting(`${P}:started`, "yes");
    db.insertRun(row("aaaa0001", 7));
    const card = db.openCard({ project: P, run_id: "aaaa0001", kind: "ask", question: "Which port?" });
    const other = db.openCard({ project: P, run_id: "aaaa0001", kind: "blocked", question: "No database" });
    const snoozed: number[] = [];
    const app = appOf(db, { snooze: (id: number) => void (snoozed.push(id), db.snoozeCard(id, Date.now() + SNOOZE_MS)) });
    const p = `/api/p/${encodeURIComponent(P)}`;
    expect((await app.request(`${p}/cards/${card.id}/snooze`, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: "{}" })).status).toBe(200);
    expect(snoozed).toEqual([card.id]);
    expect((await app.request(`${p}/cards/999/snooze`, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: "{}" })).status).toBe(404);
    const inbox = (await (await app.request("/api/inbox", { headers: host })).json()) as { cards: Card[]; snoozed: Card[] };
    expect(inbox.cards.map((c) => c.id)).toEqual([other.id]);
    expect(inbox.snoozed.map((c) => c.id)).toEqual([card.id]);
    const overview = (await (await app.request("/api/overview", { headers: host })).json()) as { cards: Card[]; snoozed: Card[]; projects: Array<{ pulse: { doing: string } }> };
    expect(overview.cards.map((c) => c.id)).toEqual([other.id]);
    expect(overview.snoozed.map((c) => c.id)).toEqual([card.id]);
    expect(overview.projects[0]!.pulse.doing).toBe("1 question for you");
  });

  it("counts the owner's own task in the inbox, never in Home's sentence nor the project's dot", async () => {
    const db = new Db(":memory:");
    db.setSetting(`${P}:started`, "yes");
    const task = db.openCard({ project: P, run_id: null, issue: "120", kind: "task", question: "#120 Rotate the keys\nis yours: an issue labelled human task, which no agent takes.", detail: "https://github.com/acme/widgets/issues/120" });
    const app = appOf(db, {}, "live");
    const overview = (await (await app.request("/api/overview", { headers: host })).json()) as { cards: Card[]; sentence: { kind: string; text: string }; projects: Array<{ pulse: { state: string; sentence: { kind: string } } }> };
    expect(overview.cards.map((c) => c.id)).toEqual([task.id]);
    expect(overview.sentence.kind).not.toBe("questions");
    expect(overview.sentence.text).not.toMatch(/question/);
    expect(overview.projects[0]!.pulse.state).not.toBe("needs");
    expect(overview.projects[0]!.pulse.sentence.kind).not.toBe("questions");
  });
});

describe("the inbox's snoozed fold", () => {
  it("names each snoozed card with its verb, issue and title and when it is back; nothing with none", () => {
    const run = row("aaaa0001", 7);
    const at = Date.UTC(2026, 9, 9, 12, 20);
    const cards = [
      { id: 1, project: P, run_id: run.id, issue: null, ts: 0, kind: "ask" as const, question: "Which port?", detail: null, choices: [], recommended: null, status: "open" as const, answer: null, answered_at: null, triage: null, before: null, snoozed_until: at, run },
    ];
    // Folded by default: the label alone; opened, the rows.
    expect(renderToStaticMarkup(h(Snoozed, { cards, named: true }))).toContain("snoozed · 1");
    const html = renderToStaticMarkup(h(Snoozed, { cards, named: true, open: true }));
    expect(html).toContain("issue 7");
    expect(html).toContain("ANSWER");
    expect(html).toMatch(/back at \d\d:\d\d/);
    expect(html).toContain("widgets");
    expect(renderToStaticMarkup(h(Snoozed, { cards: [], named: false }))).toBe("");
  });

  it("folds a merge set aside while its pull request is checked under checking, back once it can be merged", () => {
    const run = row("aaaa0002", 8);
    const card = { id: 2, project: P, run_id: run.id, issue: null, ts: 0, kind: "report" as const, question: "#8: ready", detail: null, choices: [], recommended: null, status: "open" as const, answer: null, answered_at: null, triage: null, before: null, snoozed_until: HELD, run };
    const html = renderToStaticMarkup(h(Snoozed, { cards: [card], named: false, open: true }));
    expect(html).toContain("checking · 1");
    expect(html).toContain("back once it can be merged");
    expect(html).not.toContain("snoozed · ");
  });
});
