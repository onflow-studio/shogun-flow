import { describe, expect, it } from "vitest";
import type { BoardCard, PipelineItem, PipelineView, Run } from "../src/web/api.ts";
import { capNote, firstSentence, groups, humanTask, inboxButton, matches, needsVerb, nowBoard, panelSteps, placeOnly, pulseOf, queuedOnly, SHOW, shownLabels, TRACK, trackAt } from "../src/web/now.ts";

const P = "acme/widgets";
const item = (issue: string, over: Partial<PipelineItem> = {}): PipelineItem => ({ issue, title: `Sample issue ${issue}`, url: `https://github.com/${P}/issues/${issue}`, run: null, role: null, pr: null, held: null, at: null, ...over });
const view = (stages: Partial<Record<"waiting" | "planning" | "building" | "reviewing" | "ready" | "merged", PipelineItem[]>>, week = 0): PipelineView => ({
  stages: (["waiting", "planning", "building", "reviewing", "ready", "merged"] as const).map((key) => ({ key, count: stages[key]?.length ?? 0, detail: "", state: "moving", items: stages[key] ?? [] })),
  merged: { day: 0, week, auto: 0 },
});
const run = (id: string, issue: string, over: Partial<Run> = {}): Run => ({ id, project: P, issue, role: "builder", status: "working", ...over }) as Run;
const card = (id: number, over: Partial<BoardCard> = {}): BoardCard => ({ id, project: P, run_id: null, issue: null, ts: 0, kind: "ask", question: "Which table? The widgets one or the gadgets one.", detail: null, choices: [], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run: null, ...over }) as BoardCard;
const col = (cols: ReturnType<typeof nowBoard>, key: string) => cols.find((c) => c.key === key)!;

describe("Now's board", () => {
  it("lays out four columns, leaving merged out and what only waits for an agent to Next", () => {
    const cols = nowBoard({ pipelines: [{ project: P, view: view({ merged: [item("1")], waiting: [item("2")], planning: [item("3"), item("4", { run: "r4", role: "planner" })], building: [item("5")] }) }], runs: [], cards: [] });
    expect(cols.map((c) => c.name)).toEqual(["Writing up", "Building", "Review", "To merge"]);
    expect(cols.flatMap((c) => c.cards.map((x) => x.issue))).toEqual(["4", "5"]);
    expect(queuedOnly("waiting", item("2"))).toBe(true);
    expect(queuedOnly("planning", item("3"))).toBe(true);
    expect(queuedOnly("planning", item("4", { run: "r4" }))).toBe(false);
    expect(queuedOnly("building", item("5"))).toBe(false);
    expect(TRACK.map((c) => c.name)).toEqual(["Writing up", "Queued", "Building", "Review", "To merge"]);
  });

  it("marks a live run with the light and what it does; an idle one is not live", () => {
    const cols = nowBoard({
      pipelines: [{ project: P, view: view({ building: [item("1", { run: "r1", role: "builder" }), item("2", { run: "r2", role: "builder" })], reviewing: [item("3", { run: "r3", role: "builder" })] }) }],
      runs: [run("r1", "1"), run("r2", "2", { status: "idle" }), run("r3", "3", { status: "checking" })],
      cards: [],
    });
    const b = col(cols, "building").cards;
    expect(b[0]!.state.live?.id).toBe("r1");
    expect(b[0]!.state.doing).toBe("at work");
    expect(b[1]!.state.live).toBeNull();
    expect(col(cols, "reviewing").cards[0]!.state.doing).toBe("waiting for checks");
  });

  it("puts a card that needs the owner first, with its first sentence, the role paused and the verb", () => {
    const cols = nowBoard({
      pipelines: [{ project: P, view: view({ reviewing: [item("1", { run: "r1", role: "reviewer" }), item("2", { run: "r2", role: "ci-fixer" })], ready: [item("5", { run: "r5", role: "reviewer", pr: 9 })] }) }],
      runs: [run("r1", "1", { role: "reviewer" }), run("r2", "2", { role: "ci-fixer", status: "waiting" })],
      cards: [card(7, { run_id: "r2" }), card(8, { run_id: "r5", kind: "report", question: "PR #9 is ready, reviewed." })],
    });
    const r = col(cols, "reviewing").cards;
    expect(r.map((c) => c.issue)).toEqual(["2", "1"]);
    expect(r[0]!.state).toMatchObject({ summary: "Which table?", role: "ci-fixer", doing: "paused", verb: "answer the agent", live: null });
    expect(col(cols, "ready").cards[0]!.state.verb).toBe("decide on the merge");
  });

  it("says what an issue waits for, but nothing for a place, which Queued's header says once", () => {
    const cols = nowBoard({
      pipelines: [{ project: P, view: view({ building: [item("1", { held: "waits for #4, #5", waitsOn: { ids: ["4", "5"], sub: false } }), item("2", { held: "the cap of 3 is reached" }), item("3", { held: "the machine's cap of 4 is reached" }), item("6", { held: "labelled shogun:hold" })] }) }],
      runs: [],
      cards: [],
    });
    const w = col(cols, "building").cards;
    expect(w[0]!.state.after).toEqual(["4", "5"]);
    expect(w[1]!.state).toMatchObject({ after: null, hold: null });
    expect(w[2]!.state.hold).toBeNull();
    expect(w[3]!.state.hold).toBe("labelled shogun:hold");
    expect(placeOnly("the cap of 3 is reached")).toBe(true);
    expect(placeOnly("waits for #4")).toBe(false);
    expect(capNote(3)).toBe("3 at a time");
    expect(capNote(0)).toBeNull();
  });

  it("shows the later hold for planned issues with blockers and sub-issues alike", () => {
    const cols = nowBoard({ pipelines: [{ project: P, view: view({ planning: [
      item("2", { run: "p2", held: "to plan once a place is free (then waits for #4)" }),
      item("3", { run: "p3", held: "to plan once a place is free (then waits for its sub-issues (#5))" }),
    ] }) }], runs: [], cards: [] });
    expect(col(cols, "planning").cards.map((c) => c.state.hold)).toEqual([
      "to plan once a place is free (then waits for #4)",
      "to plan once a place is free (then waits for its sub-issues (#5))",
    ]);
  });

  it("leaves parents and the owner's tasks out, and keeps a parent's parts together under it", () => {
    const parent = item("10", { title: "[Export] Export in three formats", held: "waits for its sub-issues (#11, #12)", waitsOn: { ids: ["11", "12"], sub: true } });
    const cols = nowBoard({
      pipelines: [{ project: P, view: view({ building: [parent, item("11"), item("20"), item("12", { run: null }), item("13", { held: "labelled human task" })] }) }],
      runs: [],
      cards: [card(1, { issue: "12" })],
    });
    const w = col(cols, "building");
    // The part that needs the owner lifts its whole group to the top.
    expect(w.cards.map((c) => c.issue)).toEqual(["12", "11", "20"]);
    const g = groups(w, false);
    expect(g[0]).toMatchObject({ parent: { issue: "10", total: 2 }, inColumn: 2 });
    expect(g[0]!.cards.map((c) => c.issue)).toEqual(["12", "11"]);
    expect(g[1]!.parent).toBeNull();
    expect(humanTask({ held: "labelled human task" })).toBe(true);
  });

  it("folds a long column after six", () => {
    const many = Array.from({ length: 9 }, (_, i) => item(String(i + 1)));
    const w = col(nowBoard({ pipelines: [{ project: P, view: view({ building: many }) }], runs: [], cards: [] }), "building");
    expect(groups(w, false).flatMap((g) => g.cards)).toHaveLength(SHOW);
    expect(groups(w, true).flatMap((g) => g.cards)).toHaveLength(9);
  });

  it("filters by ref and by title", () => {
    const c = { issue: "42", title: "Retry a failed upload" };
    expect(matches(c, "#42")).toBe(true);
    expect(matches(c, "42")).toBe(true);
    expect(matches(c, "upload")).toBe(true);
    expect(matches(c, "export")).toBe(false);
    expect(matches({ issue: "WID-7", title: "x" }, "wid-7")).toBe(true);
    const cols = nowBoard({ pipelines: [{ project: P, view: view({ building: [item("1"), item("2", { title: "Export the list" })] }) }], runs: [], cards: [], query: "export" });
    expect(col(cols, "building").cards.map((x) => x.issue)).toEqual(["2"]);
  });

  it("counts the pulse for one project or all", () => {
    const pipelines = [
      { project: P, view: view({}, 5) },
      { project: "acme/gadgets", view: view({}, 3) },
    ];
    const runs = [run("a", "1"), run("b", "2", { status: "idle" }), run("c", "3", { project: "acme/gadgets" } as Partial<Run>)];
    const cards = [card(1), card(2, { project: "acme/gadgets" })];
    expect(pulseOf(null, runs, cards, pipelines)).toEqual({ agents: 2, needs: 2, merged: 8 });
    expect(pulseOf(P, runs, cards, pipelines.slice(0, 1))).toEqual({ agents: 1, needs: 1, merged: 5 });
  });
});

describe("the words", () => {
  it("takes a card's first sentence, past the issue line of a card without a run", () => {
    expect(firstSentence({ question: "I couldn't apply it. The worktree has no key.", run_id: "r" })).toBe("I couldn't apply it.");
    expect(firstSentence({ question: "#12 Fix the list\nShould I queue #4 first? It blocks this.", run_id: null })).toBe("Should I queue #4 first?");
    expect(firstSentence({ question: "no full stop here", run_id: "r" })).toBe("no full stop here");
    expect(firstSentence({ question: "PR #5 https://github.com/acme/widgets/pull/5 is ready, reviewed.", run_id: "r" })).toBe("PR #5 is ready, reviewed.");
  });

  it("names what the owner does and the inbox's button", () => {
    expect(needsVerb("permission", "building")).toBe("allow or deny");
    expect(needsVerb("report", "ready")).toBe("decide on the merge");
    expect(needsVerb("idle", "building")).toBe("answer the agent");
    expect(inboxButton("decide on the merge")).toBe("Decide in the inbox");
    expect(inboxButton("answer the agent")).toBe("Answer in the inbox");
  });
});

describe("the issue panel's pieces", () => {
  it("hides shogun-flow's own labels", () => {
    expect(shownLabels(["Export", "shogun:plan", "ready", "tier:high", "bug", "bug"])).toEqual(["Export", "bug"]);
  });

  it("keeps the last five steps that happened and counts the earlier ones", () => {
    const steps = [{ text: "…", at: 1 }, ...Array.from({ length: 7 }, (_, i) => ({ text: `step ${i}`, at: i + 10 })), { text: "queued", at: null }];
    const out = panelSteps(steps);
    expect(out.steps.map((s) => s.text)).toEqual(["step 2", "step 3", "step 4", "step 5", "step 6"]);
    expect(out.earlier).toBe(2);
  });

  it("lights the track at the issue's stage", () => {
    expect(trackAt("planning")).toBe(0);
    expect(trackAt("ready")).toBe(4);
    expect(trackAt("merged")).toBe(-1);
    expect(trackAt(null)).toBe(-1);
  });
});
