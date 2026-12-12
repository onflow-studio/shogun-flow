import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import { dayStarts, figureWords, median, prLives, type ScoreCard, type ScoreEvent, type ScoreInput, scorecard, scoreLines, settledBy } from "../src/core/scorecard.ts";
import { scorecardOf } from "../src/scorecard.ts";
import { ScoreTable } from "../src/web/Scorecard.tsx";

const P = "acme/widgets";
const MIN = 60_000;
const HOUR = 60 * MIN;
// Noon, local time, so a day's figures never straddle a midnight whatever the machine's zone.
const NOW = new Date(2026, 9, 8, 12).getTime();
const YESTERDAY = NOW - 24 * HOUR;

const card = (over: Partial<ScoreCard> = {}): ScoreCard => ({ project: P, kind: "ask", ts: NOW - HOUR, status: "answered", answer: "yes", answered_at: NOW - 30 * MIN, triage: null, pattern: null, cto: null, run_id: "r1", run_ended_at: null, run_pr: null, ...over });
const event = (type: string, summary: string, ts: number, actor = "shogun"): ScoreEvent => ({ project: P, ts, actor, type, summary });
const input = (over: Partial<ScoreInput> = {}): ScoreInput => ({ now: NOW, cap: 4, cards: [], runs: [], events: [], samples: [], rules: [], ...over });
const row = (s: ReturnType<typeof scorecard>, key: string) => s.rows.find((r) => r.key === key)!;

describe("who settled a card", () => {
  it("is the owner for their answer, their dismissal and their overrule of the CTO", () => {
    expect(settledBy(card())).toBe("owner");
    expect(settledBy(card({ status: "dismissed", answer: null }))).toBe("owner");
    expect(settledBy(card({ cto: { verdict: "decided", overruled: { answer: "no" } } }))).toBe("owner");
    expect(settledBy(card({ kind: "report", answer: "merged by the owner" }))).toBe("owner");
    expect(settledBy(card({ kind: "report", answer: "merged" }), [], true)).toBe("owner");
  });

  it("is triage, a confirmed rule, the CTO or the daemon otherwise", () => {
    expect(settledBy(card({ triage: "handled" }))).toBe("triage");
    expect(settledBy(card({ triage: "handled", pattern: "Which option" }), [{ project: P, kind: "ask", pattern: "which option" }])).toBe("rule");
    expect(settledBy(card({ triage: "note", status: "dismissed", answer: "closed as a duplicate" }))).toBe("triage");
    expect(settledBy(card({ cto: { verdict: "decided" } }))).toBe("cto");
    expect(settledBy(card({ cto: { verdict: "escalated" } }))).toBe("owner");
    expect(settledBy(card({ status: "dismissed", answer: "the issue was queued" }))).toBe("daemon");
    expect(settledBy(card({ kind: "report", answer: "merged" }))).toBe("daemon");
    expect(settledBy(card({ status: "open", answer: null, answered_at: null }))).toBe("open");
    expect(settledBy(card({ status: "pending", answer: null, answered_at: null }))).toBe("reading");
  });
});

describe("the scorecard", () => {
  it("covers seven local days, today last", () => {
    const edges = dayStarts(NOW);
    expect(edges).toHaveLength(8);
    expect(new Date(edges[6]!).getHours()).toBe(0);
    expect(edges[6]!).toBeLessThanOrEqual(NOW);
    expect(edges[7]!).toBeGreaterThan(NOW);
    expect(scorecard(input()).days).toHaveLength(7);
  });

  it("counts the cards that reached the owner by kind and those settled without them by who, on the day each opened", () => {
    const s = scorecard(
      input({
        cards: [
          card(),
          card({ kind: "blocked", status: "open", answer: null, answered_at: null }),
          card({ triage: "handled" }),
          card({ cto: { verdict: "decided" } }),
          card({ status: "dismissed", answer: "the issue was queued" }),
          card({ status: "dismissed", answer: "replaced" }),
          card({ kind: "suggestion" }),
          card({ ts: YESTERDAY, answered_at: YESTERDAY + HOUR }),
        ],
      }),
    );
    expect(row(s, "reached").days.slice(-2)).toEqual([1, 2]);
    expect(row(s, "reached").week).toBe(3);
    expect(row(s, "reached.blocked").days.at(-1)).toBe(1);
    expect(row(s, "without").days.at(-1)).toBe(3);
    expect(row(s, "without.triage").days.at(-1)).toBe(1);
    expect(row(s, "without.cto").days.at(-1)).toBe(1);
    expect(row(s, "without.daemon").days.at(-1)).toBe(1);
  });

  it("moves a recommendation the daemon took from the owner's count to its own", () => {
    const s = scorecard(input({ cards: [card()], events: [event("ask.recommended", "took the planner's recommendation", NOW - 10 * MIN)] }));
    expect(row(s, "reached").days.at(-1)).toBe(0);
    expect(row(s, "without.daemon").days.at(-1)).toBe(1);
  });

  it("says how long cards waited for the owner and how long runs sat blocked, on the day of the answer", () => {
    const s = scorecard(
      input({
        cards: [
          card({ ts: NOW - 3 * HOUR, answered_at: NOW - HOUR }),
          card({ ts: NOW - 2 * HOUR, answered_at: NOW - 90 * MIN }),
          card({ ts: NOW - 5 * HOUR, answered_at: NOW - HOUR }),
          // The run ended an hour into the wait: it sat blocked for that hour only.
          card({ kind: "blocked", ts: NOW - 4 * HOUR, answered_at: NOW - HOUR, run_ended_at: NOW - 3 * HOUR, triage: "handled" }),
          // A report holds no run.
          card({ kind: "report", ts: NOW - 6 * HOUR, answered_at: NOW - HOUR, answer: "merged" }),
        ],
      }),
    );
    expect(row(s, "wait.median").days.at(-1)).toBe(2 * HOUR);
    expect(row(s, "wait.worst").days.at(-1)).toBe(4 * HOUR);
    expect(row(s, "blocked.median").days.at(-1)).toBe(1.5 * HOUR);
    expect(row(s, "blocked.total").days.at(-1)).toBe(2 * HOUR + 30 * MIN + 4 * HOUR + HOUR);
    expect(row(s, "wait.median").days[0]).toBeNull();
  });

  it("counts the CTO's decisions, escalations and overrules, with the rate", () => {
    const s = scorecard(input({ events: [event("cto.decided", "a", NOW - HOUR), event("cto.decided", "b", NOW - HOUR), event("cto.escalated", "c", NOW - HOUR), event("cto.failed", "d", NOW - HOUR), event("cto.overruled", "e", NOW - HOUR, "owner")] }));
    expect(row(s, "cto.decided").days.at(-1)).toBe(2);
    expect(row(s, "cto.escalated").days.at(-1)).toBe(2);
    expect(row(s, "cto.overruled").days.at(-1)).toBe(1);
    expect(row(s, "cto.rate").days.at(-1)).toBe(0.5);
    expect(row(s, "cto.rate").days[0]).toBeNull();
  });

  it("reads a pull request's life from its events: opened, merged, and the time on checks", () => {
    const events = [
      event("pr", "pull request #41", NOW - 4 * HOUR, "agent"),
      event("pr", "pull request #41", NOW - 3.9 * HOUR, "agent"),
      event("checks.wait", "pull request #41: waiting for its checks", NOW - 4 * HOUR),
      event("review.start", "pull request #41 goes to reviewer (its checks are green)", NOW - 3.5 * HOUR),
      event("merge.update", "pull request #41 was not merged (it is behind main)", NOW - 2 * HOUR),
      event("pr.merged", "pull request #41 merged (squash)", NOW - 1.5 * HOUR),
      // Opened before the window, merged yesterday.
      event("pr", "pull request #40", NOW - 20 * 24 * HOUR, "agent"),
      event("pr.merged", "pull request #40 merged", YESTERDAY),
      event("pr", "pull request #42", NOW - HOUR, "agent"),
    ];
    expect(prLives(events).find((l) => l.pr === 41)).toEqual({ project: P, pr: 41, opened: NOW - 4 * HOUR, merged: NOW - 1.5 * HOUR, checks: HOUR });
    const s = scorecard(input({ events }));
    expect(row(s, "pr.opened").days.slice(-2)).toEqual([0, 2]);
    expect(row(s, "pr.merged").days.slice(-2)).toEqual([1, 1]);
    expect(row(s, "pr.time").days.at(-1)).toBe(2.5 * HOUR);
    expect(row(s, "pr.checks").days.at(-1)).toBeCloseTo(0.4);
    expect(row(s, "pr.merged").week).toBe(2);
  });

  it("counts the runs started, failed and stopped, the places used and what the gate held", () => {
    const s = scorecard(
      input({
        runs: [
          { project: P, role: "builder", status: "done", started_at: NOW - 2 * HOUR, ended_at: NOW - HOUR },
          { project: P, role: "builder", status: "failed", started_at: YESTERDAY, ended_at: NOW - HOUR },
          { project: P, role: "builder", status: "stopped", started_at: NOW - HOUR, ended_at: NOW - 30 * MIN },
        ],
        samples: [{ ts: NOW - 3 * MIN, agents: 4 }, { ts: NOW - 2 * MIN, agents: 2 }, { ts: NOW - MIN, agents: 5 }, { ts: NOW - 30 * MIN, agents: 1 }],
        events: [event("dispatch.held", "held: CPU 92% busy (limit 85%)", NOW - 2 * HOUR, "dispatcher"), event("dispatch.resumed", "the machine has room again", NOW - 90 * MIN, "dispatcher"), event("dispatch.held", "held: 2% memory free", NOW - 10 * MIN, "dispatcher")],
      }),
    );
    expect(row(s, "runs.started").days.slice(-2)).toEqual([1, 2]);
    expect(row(s, "runs.failed").days.at(-1)).toBe(1);
    expect(row(s, "runs.stopped").days.at(-1)).toBe(1);
    expect(row(s, "places.peak").days.at(-1)).toBe(5);
    expect(row(s, "places.peak").label).toContain("of 4");
    expect(row(s, "places.cap").days.at(-1)).toBe(0.5);
    expect(row(s, "places.cap").label).toBe("time at the machine's cap of 4");
    expect(row(s, "places.held").days.at(-1)).toBe(2);
    // Half an hour held and resumed, and ten minutes still held now.
    expect(row(s, "places.heldFor").days.at(-1)).toBe(40 * MIN);
    expect(row(s, "places.peak").days[0]).toBeNull();
  });

  it("says its figures in words, and the digest's two lines only when something happened", () => {
    expect(figureWords(null, "ms")).toBe("–");
    expect(figureWords(130 * MIN, "ms")).toBe("2 h 10 min");
    expect(figureWords(3 * 24 * HOUR, "ms")).toBe("3 d");
    expect(figureWords(0.384, "share")).toBe("38%");
    expect(median([3, 1, 2, 10])).toBe(2.5);
    expect(scoreLines(scorecard(input()))).toEqual([]);
    const lines = scoreLines(scorecard(input({ cards: [card(), card({ triage: "handled" })], events: [event("pr", "pull request #41", NOW - 3 * HOUR, "agent"), event("pr.merged", "pull request #41 merged", NOW - HOUR)] })));
    expect(lines).toEqual(["Today: 1 cards reached you (0 a day before), 1 settled without you (1 triage)", "1 merged (0 a day before), 2 h from opened to merged; a card waited 30 min for you"]);
  });
});

describe("the scorecard from the database", () => {
  it("reports time at the cap per project, against the project's own cap", () => {
    const s = scorecard(
      input({
        cap: 10,
        caps: [{ project: P, cap: 6 }, { project: "acme/gadgets", cap: 2 }, { project: "acme/gizmos", cap: 20 }],
        samples: [
          // The machine is never at 10, while one project sits at its own 6 half the time and the other is over its 2 once.
          { ts: NOW - 4 * MIN, agents: 7, projects: { [P]: 6, "acme/gadgets": 1 } },
          { ts: NOW - 3 * MIN, agents: 8, projects: { [P]: 6, "acme/gadgets": 2 } },
          { ts: NOW - 2 * MIN, agents: 5, projects: { [P]: 5, "acme/gadgets": 0 } },
          { ts: NOW - MIN, agents: 3, projects: { [P]: 3, "acme/gadgets": 0 } },
          // A sample from before each project's places were kept counts for the machine only.
          { ts: NOW - 30 * MIN, agents: 10 },
        ],
      }),
    );
    expect(row(s, "places.cap").days.at(-1)).toBe(0.2);
    expect(row(s, `places.cap.${P}`)).toMatchObject({ group: "places", unit: "share", label: `· ${P} at its own cap of 6` });
    expect(row(s, `places.cap.${P}`).days.at(-1)).toBe(0.5);
    expect(row(s, "places.cap.acme/gadgets").days.at(-1)).toBe(0.25);
    expect(row(s, "places.cap.acme/gadgets").week).toBe(0.25);
    // A project's cap is never more than the machine's, and a project no sample kept shows nothing.
    expect(row(s, "places.cap.acme/gizmos").label).toBe("· acme/gizmos at its own cap of 10");
    expect(row(s, "places.cap.acme/gizmos").days.at(-1)).toBeNull();
    expect(row(s, `places.cap.${P}`).days[0]).toBeNull();
    // Without the projects' caps there is the machine's row alone.
    expect(scorecard(input()).rows.filter((r) => r.key.startsWith("places.cap"))).toHaveLength(1);
  });

  it("is scoped to the projects asked for", () => {
    const db = new Db(":memory:");
    const now = Date.now();
    for (const project of [P, "acme/gadgets"]) {
      const c = db.openCard({ project, run_id: null, issue: "7", kind: "stuck", question: "what now" });
      db.closeCard(c.id, "answered", "skip the wait");
      db.addEvent(project, null, "agent", "pr", "pull request #41", now - 1000);
      db.addEvent(project, null, "shogun", "pr.merged", "pull request #41 merged", now);
    }
    db.sample({ ts: now - 2000, agents: 3, merges: 0, opened: 0, answered: 0, load: 0, memory: 1, headroom: {} });
    db.sample({ ts: now - 1000, agents: 3, merges: 0, opened: 0, answered: 0, load: 0, memory: 1, headroom: {}, projects: { [P]: 2, "acme/gadgets": 1 } });
    const caps = [{ project: P, cap: 2 }, { project: "acme/gadgets", cap: 3 }];
    const one = scorecardOf(db, { projects: [P], cap: 4, caps, now });
    const both = scorecardOf(db, { projects: [P, "acme/gadgets"], cap: 4, caps, now });
    // Each project against its own cap, from the samples that kept its places; a project not asked for has no row.
    expect(row(one, `places.cap.${P}`).days.at(-1)).toBe(1);
    expect(one.rows.some((r) => r.key === "places.cap.acme/gadgets")).toBe(false);
    expect(row(both, "places.cap.acme/gadgets").days.at(-1)).toBe(0);
    expect(row(both, "places.cap").days.at(-1)).toBe(0);
    expect(row(one, "reached").week).toBe(1);
    expect(row(both, "reached").week).toBe(2);
    expect(row(one, "pr.merged").days.at(-1)).toBe(1);
    expect(row(both, "pr.merged").days.at(-1)).toBe(2);
    expect(row(one, "places.peak").days.at(-1)).toBe(3);
    expect(scorecardOf(db, { projects: [], cap: 4, now }).rows.find((r) => r.key === "reached")!.week).toBe(0);
    db.close();
  });
});

describe("the scorecard on the board", () => {
  it("is one table: a heading per group, a row per figure with its bars, today, yesterday and the week", () => {
    const html = renderToStaticMarkup(h(ScoreTable, { score: scorecard(input({ cards: [card(), card({ ts: YESTERDAY, answered_at: YESTERDAY + HOUR })] })) }));
    expect(html).toContain("data-scorecard");
    expect(html).toContain('data-group="pull requests"');
    expect(html).toMatch(/data-row="reached".*?data-spark="reached".*?>1<.*?>1<.*?>2</s);
    expect(html).toContain("cards that reached you, day by day");
  });

  it("keeps its first and last columns off the page's edges, and scrolls in its own pane when too narrow", () => {
    const html = renderToStaticMarkup(h(ScoreTable, { score: scorecard(input({ cards: [card()] })) }));
    // Every cell of the first column starts a page's padding in, every cell of the last ends one before the edge.
    const rows = html.match(/<tr[^>]*>.*?<\/tr>/gs)!;
    expect(rows.length).toBeGreaterThan(3);
    for (const tr of rows) {
      const cells = tr.match(/<t[hd][^>]*>/g)!;
      expect(cells[0]).toMatch(/class="[^"]*\bpl-page\b/);
      if (cells.length > 1) expect(cells.at(-1)).toMatch(/class="[^"]*\bpr-page\b/);
    }
    expect(html).toMatch(/^<div class="overflow-x-auto"><table/);
  });

  it("uses no page-padding class the stylesheet does not define: a name with no rule pads nothing, and the text sits under the rail's edge", () => {
    const web = join(import.meta.dirname, "../src/web");
    const css = readFileSync(join(web, "index.css"), "utf8");
    const used = new Set<string>();
    for (const f of readdirSync(web).filter((f) => f.endsWith(".tsx"))) for (const m of readFileSync(join(web, f), "utf8").matchAll(/(?<![\w-])((?:p|m)[xytrblse]?-page)(?![\w-])/g)) used.add(m[1]!);
    expect([...used].sort()).toEqual(expect.arrayContaining(["pl-page", "pr-page", "px-page"]));
    for (const name of used) expect(css, name).toContain(`@utility ${name} {`);
  });
});
