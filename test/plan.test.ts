// @vitest-environment happy-dom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AuditIssue } from "../src/audit.ts";
import type { HrView } from "../src/core/hr.ts";
import type { IssueProposal, Move } from "../src/core/proposals.ts";
import { foldChanges, type PlanCard, type PlanInput, planView } from "../src/plan.ts";
import { CurrentCard, DecidedCard, Intro, Summary } from "../src/web/PlanView.tsx";

const chat: HrView = { status: "none", messages: [], attach: null, quietSince: null };

const issue = (id: string, over: Partial<AuditIssue> = {}): AuditIssue => ({ id, title: `Issue ${id}`, url: `https://example.com/acme/widgets/issues/${id}`, labels: [], state: "open", waits: null, flags: [], ...over });
const proposal = (id: string, move: Move, why = "the product manager's reason"): IssueProposal => ({ kind: "issue", move, issue: id, rank: null, of: null, titles: [], why, what: `queue #${id}` });
const prop = (card: number, id: string, move: Move, ts = 1000) => ({ card: { id: card, ts }, proposal: proposal(id, move) });

const input = (over: Partial<PlanInput> = {}): PlanInput => ({ goal: "", role: { exists: true, on: true }, briefing: null, goalSuggestion: null, pipeline: null, issues: [], bodies: new Map(), proposals: [], error: null, chat, ...over });

describe("planView (pure)", () => {
  it("keeps only the unqueued issues: not ready, plan, working, review, next or skipped", () => {
    const issues: AuditIssue[] = [issue("1", { state: "open" }), issue("2", { state: "ready" }), issue("3", { state: "plan" }), issue("4", { state: "working" }), issue("5", { state: "next" }), issue("6", { state: "skipped" }), issue("7", { state: "open" })];
    const v = planView(input({ issues }));
    expect(v.cards.map((c) => c.id)).toEqual(["1", "7"]);
    expect(v.waiting).toBe(2);
  });

  it("puts the issues the product manager weighed in on first, newest proposal first", () => {
    const issues = [issue("1"), issue("2"), issue("3")];
    // #3 has an older proposal, #2 a newer one; #1 none.
    const proposals = [prop(10, "3", "build", 1000), prop(11, "2", "plan", 2000)];
    const v = planView(input({ issues, proposals }));
    expect(v.cards.map((c) => c.id)).toEqual(["2", "3", "1"]);
    expect(v.cards[0]!.fromPm).toBe(true);
    expect(v.cards[2]!.fromPm).toBe(false);
  });

  it("takes the recommendation and why from the product manager's proposal, with its card", () => {
    const v = planView(input({ issues: [issue("1")], proposals: [prop(42, "1", "build", 1000)] }));
    expect(v.cards[0]).toMatchObject({ rec: "build", why: "the product manager's reason", card: 42, fromPm: true });
  });

  it("maps later, won't-do and next to not yet", () => {
    for (const move of ["later", "wont-do", "next"] as Move[]) {
      const v = planView(input({ issues: [issue("1")], proposals: [prop(1, "1", move)] }));
      expect(v.cards[0]!.rec).toBe("later");
    }
  });

  it("falls back to a heuristic with no proposal: a plan for anything flagged, else build", () => {
    const flagged = planView(input({ issues: [issue("1", { flags: ["large"] })] })).cards[0]!;
    expect(flagged).toMatchObject({ rec: "plan", fromPm: false });
    expect(flagged.why).toContain("larger than one pull request");
    const clean = planView(input({ issues: [issue("2")] })).cards[0]!;
    expect(clean).toMatchObject({ rec: "build", fromPm: false });
  });

  it("ignores moves that are not one of the three (duplicate, split, file) and uses the heuristic", () => {
    const v = planView(input({ issues: [issue("1")], proposals: [prop(1, "1", "split")] }));
    expect(v.cards[0]).toMatchObject({ rec: "build", fromPm: false });
  });

  it("carries the body excerpt and reports no cards when the tracker did not answer", () => {
    const withBody = planView(input({ issues: [issue("1")], bodies: new Map([["1", "A clear description."]]) }));
    expect(withBody.cards[0]!.body).toBe("A clear description.");
    const unread = planView(input({ issues: null, error: "could not read the issues: boom" }));
    expect(unread.cards).toEqual([]);
    expect(unread.error).toContain("boom");
  });

  it("passes the briefing through, and drops the pipeline when the tracker did not answer", () => {
    const brief = { text: "Clear the merge line first.", ts: 1000 };
    const pipeline = { building: 2, reviewing: 1, ready: 0, queued: 3 };
    const v = planView(input({ issues: [issue("1")], briefing: brief, pipeline }));
    expect(v.briefing).toEqual(brief);
    expect(v.pipeline).toEqual(pipeline);
    // The briefing survives an unreadable tracker, but the pipeline does not.
    const unread = planView(input({ issues: null, error: "boom", briefing: brief, pipeline }));
    expect(unread.briefing).toEqual(brief);
    expect(unread.pipeline).toBeNull();
  });

  it("carries the suggested goal only while the project has no goal", () => {
    const goal = { text: "Ship the export by June.", ts: 1000 };
    expect(planView(input({ goalSuggestion: goal })).goalSuggestion).toEqual(goal);
    expect(planView(input({ issues: null, error: "boom", goalSuggestion: goal })).goalSuggestion).toEqual(goal);
    expect(planView(input({ goal: "Ship the export.", goalSuggestion: goal })).goalSuggestion).toBeNull();
  });
});

const card = (over: Partial<PlanCard> = {}): PlanCard => ({ id: "58", ref: "#58", title: "Flaky checkout test", url: "https://example.com/i/58", labels: ["bug"], flags: [], body: "The test is flaky.", rec: "build", why: "small and clear", card: null, fromPm: false, ...over });

const dom = (markup: string) => new DOMParser().parseFromString(markup, "text/html");

describe("the Plan cards (pure render)", () => {
  it("shows the three buttons with the recommended one lit, and an overflow trigger", () => {
    const doc = dom(renderToStaticMarkup(h(CurrentCard, { card: card({ rec: "build" }), last: false, busy: false, onDecide: () => {}, onOverflow: () => {} })));
    expect(doc.querySelector("[data-plan-card='58']")).toBeTruthy();
    const acts = [...doc.querySelectorAll(".plan-act")].map((b) => b.textContent);
    expect(acts.some((t) => t?.includes("Write up first"))).toBe(true);
    expect(acts.some((t) => t?.includes("Build now"))).toBe(true);
    expect(acts.some((t) => t?.includes("Not yet"))).toBe(true);
    const rec = doc.querySelector(".plan-act.rec");
    expect(rec?.textContent).toContain("Build now");
    expect(rec?.textContent).toContain("recommended");
    expect(doc.querySelector(".plan-act.more")).toBeTruthy();
  });

  it("collapses a decided card to its verdict, with a Continue button while it is the gate", () => {
    const gated = dom(renderToStaticMarkup(h(DecidedCard, { d: { card: card(), move: "plan" }, last: false, gate: true, onContinue: () => {} })));
    expect(gated.querySelector(".plan-card.done")).toBeTruthy();
    expect(gated.querySelector(".into.plan")?.textContent).toBe("queued to be written up");
    expect(gated.querySelector(".plan-continue")?.textContent).toContain("Continue");
    const last = dom(renderToStaticMarkup(h(DecidedCard, { d: { card: card(), move: "build" }, last: true, gate: true, onContinue: () => {} })));
    expect(last.querySelector(".plan-continue")?.textContent).toContain("See the summary");
    const past = dom(renderToStaticMarkup(h(DecidedCard, { d: { card: card(), move: "build" }, last: false, gate: false, onContinue: () => {} })));
    expect(past.querySelector(".plan-continue")).toBeNull();
  });

  it("opens with the product manager's briefing and the pipeline at a glance", () => {
    const doc = dom(renderToStaticMarkup(h(Intro, { project: "acme/widgets", goalSuggestion: null, onError: () => {}, briefing: { text: "Clear the merge line, then sort the rest.", ts: Date.now() }, pipeline: { building: 2, reviewing: 1, ready: 0, queued: 3 }, waiting: 4 })));
    expect(doc.querySelector("[data-briefing]")?.textContent).toContain("Clear the merge line");
    const line = doc.querySelector("[data-pipeline]")?.textContent ?? "";
    expect(line).toContain("2 building");
    expect(line).toContain("1 in review");
    expect(line).not.toContain("ready to merge"); // zero stages are dropped
    expect(line).toContain("4 to sort");
  });

  it("falls back to a plain opener when the product manager has written no briefing", () => {
    const doc = dom(renderToStaticMarkup(h(Intro, { project: "acme/widgets", goalSuggestion: null, onError: () => {}, briefing: null, pipeline: { building: 0, reviewing: 0, ready: 0, queued: 0 }, waiting: 2 })));
    expect(doc.querySelector("[data-briefing-none]")?.textContent).toContain("not queued yet");
    expect(doc.querySelector("[data-briefing]")).toBeNull();
    expect(doc.querySelector("[data-goal-suggestion]")).toBeNull();
  });

  it("offers the goal the product manager suggests under the briefing, with a button to use it", () => {
    const doc = dom(renderToStaticMarkup(h(Intro, { project: "acme/widgets", briefing: { text: "Clear the merge line.", ts: Date.now() }, goalSuggestion: { text: "Ship the export by June.", ts: Date.now() }, pipeline: null, waiting: 1, onError: () => {} })));
    const offer = doc.querySelector("[data-goal-suggestion]");
    expect(offer?.textContent).toContain("No goal yet — I'd aim for: Ship the export by June.");
    expect(doc.querySelector("[data-use-goal]")?.textContent).toBe("Use this goal");
    // It sits under the briefing, above the pipeline line.
    const order = [...doc.querySelectorAll("[data-briefing], [data-goal-suggestion], [data-pipeline]")].map((n) => (n.hasAttribute("data-briefing") ? "briefing" : n.hasAttribute("data-goal-suggestion") ? "goal" : "pipeline"));
    expect(order).toEqual(["briefing", "goal", "pipeline"]);
  });

  it("tallies the batch in the summary, leaving out the moves nobody used", () => {
    const doc = dom(renderToStaticMarkup(h(Summary, { tally: { build: 3, plan: 1, later: 0, done: 0, human: 0 } })));
    const rows = [...doc.querySelectorAll(".rows div")].map((d) => d.textContent);
    expect(rows.some((t) => t?.includes("3") && t?.includes("queued to build"))).toBe(true);
    expect(rows.some((t) => t?.includes("written up first"))).toBe(true);
    expect(rows.some((t) => t?.includes("set aside"))).toBe(false);
  });
});

describe("the conversation's bookkeeping", () => {
  it("folds three or more change lines in a row into one, and leaves the talk as it is", () => {
    const m = (id: number, who: string, text = "x") => ({ id, who, text, ts: 0, choices: [], status: null }) as never;
    const items = foldChanges([m(1, "owner"), m(2, "pm"), m(3, "change"), m(4, "change"), m(5, "owner"), m(6, "change"), m(7, "change"), m(8, "change"), m(9, "change"), m(10, "note")]);
    expect(items.map((i) => (i.kind === "changes" ? `changes ${i.lines.length}` : `line ${i.message.id}`))).toEqual(["line 1", "line 2", "line 3", "line 4", "line 5", "changes 4", "line 10"]);
    expect(foldChanges([m(1, "change"), m(2, "change"), m(3, "change")]).map((i) => i.kind)).toEqual(["changes"]);
    expect(foldChanges([])).toEqual([]);
  });
});
