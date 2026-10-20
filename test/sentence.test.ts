import { describe, expect, it } from "vitest";
import { homeSentence, MOVING_MS, projectDoing, projectLine, projectPulse, type PulseInput, workingSentence } from "../src/attention.ts";
import type { PipelineItem, PipelineStage, StageKey } from "../src/pipeline.ts";
import type { Run } from "../src/core/types.ts";

const NOW = Date.UTC(2026, 9, 8, 12);
const MIN = 60_000;
const HOUR = 60 * MIN;

const item = (issue: string, over: Partial<PipelineItem> = {}): PipelineItem => ({ issue, title: `issue ${issue}`, url: "", run: null, role: null, pr: null, held: null, at: null, ...over });
const stage = (key: StageKey, items: PipelineItem[] = []): PipelineStage => ({ key, count: items.length, detail: "", state: items.length ? "moving" : "empty", items });
const live = (over: Partial<Run> = {}): Run => ({ id: "r1", project: "acme/widgets", issue: "585", title: "issue 585", url: "", role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null, branch: "b", workdir: "/tmp/w", session: "s", session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: NOW - HOUR, ended_at: null, last_event_at: NOW - MIN, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over });
const project = (over: Partial<PulseInput> = {}): PulseInput => ({ project: "acme/widgets", started: true, mode: "live", needs: 0, stopped: [], stages: [], next: { line: "nothing ready: label an issue `ready`", items: [] }, live: [], lastActivity: null, ...over });
const stopped = (reason: string, over = {}) => ({ kind: "issue" as const, issue: "204", title: "issue 204", reason, quiet: false, run: null, pr: null, page: "/planning", since: null, ...over });

describe("home's one sentence", () => {
  it("counts the questions first: anything that waits on the owner, over every project", () => {
    expect(homeSentence([project({ needs: 1 })], NOW)).toEqual({ kind: "questions", text: "1 question for you" });
    expect(homeSentence([project({ needs: 2, stopped: [stopped("stuck")] }), project({ project: "acme/gadgets", needs: 1 })], NOW)).toEqual({ kind: "questions", text: "3 questions for you" });
  });

  it("says moving when something worked in the last 30 minutes and nothing waits on the owner", () => {
    expect(homeSentence([project({ live: [live()] })], NOW)).toEqual({ kind: "moving", text: "Moving" });
    expect(homeSentence([project({ lastActivity: NOW - 10 * MIN })], NOW)).toEqual({ kind: "moving", text: "Moving" });
    expect(homeSentence([project({ lastActivity: NOW - MOVING_MS + 1 })], NOW).kind).toBe("moving");
    // A run paused on the owner, or idle, is not work.
    expect(homeSentence([project({ live: [live({ status: "waiting" })] })], NOW).kind).toBe("stalled");
  });

  it("names the one reason when a project stalled: what stopped, else why nothing works", () => {
    expect(homeSentence([project({ live: [live()], stopped: [stopped("stuck: waits for #331, which isn't queued")] })], NOW)).toEqual({ kind: "stalled", text: "Stalled: stuck: waits for #331, which isn't queued" });
    expect(homeSentence([project()], NOW)).toEqual({ kind: "stalled", text: "Stalled: no issues ready" });
    expect(homeSentence([project({ next: { line: "nothing can start: 1 issue waits · labelled blocked", items: [] } })], NOW).text).toBe("Stalled: nothing can start: 1 issue waits · labelled blocked");
    expect(homeSentence([project({ next: { line: "the next pass starts 2 issues", items: [{ issue: "1", title: "", plan: false }, { issue: "2", title: "", plan: false }] } })], NOW).text).toBe("Stalled: 2 issues wait for the next pass");
    expect(homeSentence([project({ mode: "dry" })], NOW).text).toBe("Stalled: off");
    // A project still on its setup page never stalls.
    expect(homeSentence([project({ started: false })], NOW)).toEqual({ kind: "moving", text: "Moving" });
    expect(homeSentence([project({ live: [live({ last_event_at: NOW - 45 * MIN })] })], NOW).text).toBe("Stalled: nothing has moved for 45 min");
    // The agent's usage limit speaks first and as its own line; a pull request held by a red base says what it waits for.
    const limit = stopped("2 sessions wait on it and no new one starts; everything resumes on its own", { kind: "limit", issue: null, title: "stalled: Claude's usage limit, resumes ~11:00" });
    expect(homeSentence([project({ live: [live()], stopped: [stopped("stuck: waits for #331, which isn't queued"), limit] })], NOW).text).toBe("Stalled: Claude's usage limit, resumes ~11:00");
    expect(homeSentence([project({ live: [live()], stopped: [stopped("pull request #41 waits for main's checks: the failing ones fail on main too", { kind: "pr", pr: 41 })] })], NOW).text).toBe("Stalled: pull request #41 waits for main's checks");
    // What only waits for a place is quiet, not a stall.
    expect(homeSentence([project({ lastActivity: NOW - MIN, stopped: [stopped("only waits for a place", { quiet: true })] })], NOW).kind).toBe("moving");
  });

  it("leaves a project still being set up out of the stall: no stop, no quiet clock, its row says setup", () => {
    const setup = project({ project: "acme/tools", started: false, mode: "dry", live: [live({ last_event_at: NOW - 3 * HOUR })], stopped: [stopped("stuck: waits for #331, which isn't queued")] });
    expect(homeSentence([setup, project({ lastActivity: NOW - MIN })], NOW)).toEqual({ kind: "moving", text: "Moving" });
    expect(workingSentence([setup], NOW)).toEqual({ kind: "moving", text: "Moving" });
    expect(projectPulse(setup, NOW)).toMatchObject({ state: "setup", doing: "setting up", line: "Setting up.", sentence: { kind: "moving" } });
    // Its questions are still questions: the inbox shows them.
    expect(homeSentence([{ ...setup, needs: 1 }], NOW)).toEqual({ kind: "questions", text: "1 question for you" });
  });

  it("names the project with more than one, and the first stalled one speaks", () => {
    const rows = [project({ lastActivity: NOW - MIN }), project({ project: "acme/gadgets", stopped: [stopped("pull request #41 has been red for 3 hours", { kind: "pr", pr: 41 })] }), project({ project: "acme/tools" })];
    expect(homeSentence(rows, NOW)).toEqual({ kind: "stalled", text: "Stalled: gadgets · pull request #41 has been red for 3 hours" });
    expect(homeSentence(rows.map((r) => ({ ...r, stopped: [], lastActivity: NOW - MIN })), NOW)).toEqual({ kind: "moving", text: "Moving" });
    expect(homeSentence([], NOW)).toEqual({ kind: "moving", text: "Moving" });
  });
});

describe("what a project is doing, in five words or fewer", () => {
  const words = (s: string) => s.split(/\s+/).length;
  it("says the questions, else what stopped, else the busiest stage, else what waits", () => {
    const cases: Array<[PulseInput, string]> = [
      [project({ started: false }), "setting up"],
      [project({ needs: 2 }), "2 questions for you"],
      [project({ stopped: [stopped("stuck", { fix: { ids: ["331"], plan: true } })] }), "stuck on #331"],
      [project({ stopped: [stopped("conflicts with a run")] }), "#204 cannot start"],
      [project({ stopped: [stopped("", { kind: "place", issue: null, title: "1 place idle for 45 min" })] }), "a place idle"],
      [project({ stopped: [stopped("", { kind: "pr", pr: 41 })] }), "pr #41 red"],
      [project({ stopped: [stopped("pull request #41 waits for main's checks: the failing ones fail on main too", { kind: "pr", pr: 41 })] }), "waiting on main"],
      [project({ stopped: [stopped("", { kind: "limit", issue: null, title: "stalled: Claude's usage limit, resumes ~11:00" })] }), "usage limit"],
      [project({ stopped: [stopped("", { kind: "run", run: "r1" })] }), "#204 gone quiet"],
      [project({ stages: [stage("building", [item("585", { run: "r1" }), item("590", { run: "r2" })]), stage("reviewing", [item("591", { run: "r3" })])] }), "building #585, #590"],
      [project({ stages: [stage("building", [item("1", { run: "a" }), item("2", { run: "b" }), item("3", { run: "c" })])] }), "building 3 issues"],
      [project({ stages: [stage("reviewing", [item("591", { run: "r3" })])] }), "reviewing #591"],
      [project({ stages: [stage("planning", [item("12", { run: "r4", role: "planner" })])] }), "planning #12"],
      [project({ stages: [stage("ready", [item("34", { run: "r5", pr: 34, line: "waiting for checks" })])] }), "merging #34"],
      [project({ stages: [stage("waiting", [item("12")])] }), "#12 waiting to start"],
      [project({ mode: "dry", stages: [stage("waiting", [item("12")])] }), "off"],
      [project({ stages: [stage("merged", [item("100", { run: "r6", pr: 500, at: NOW - 2 * MIN }), item("99", { run: "r7", pr: 499, at: NOW - 2 * HOUR })])] }), "merged #100"],
      [project(), "nothing queued"],
    ];
    for (const [p, text] of cases) {
      expect(projectDoing(p, NOW)).toBe(text);
      expect(words(text), text).toBeLessThanOrEqual(5);
    }
  });

  it("gives a project its pulse: what it does, when it last worked, and its own sentence", () => {
    expect(projectPulse(project({ lastActivity: NOW - 5 * MIN, live: [live()], stages: [stage("building", [item("585", { run: "r1" })]), stage("merged", [item("100", { at: NOW - 2 * HOUR }), item("99", { at: NOW - 30 * HOUR })])] }), NOW)).toEqual({ doing: "building #585", line: "Building: issue 585", shippedToday: 1, state: "working", lastActivity: NOW - 5 * MIN, sentence: { kind: "moving", text: "Moving" } });
  });

  it("says what a project does in one plain line, by the work's titles, never its numbers", () => {
    const cases: Array<[PulseInput, string]> = [
      [project({ started: false }), "Setting up."],
      [project({ mode: "dry", stages: [stage("waiting", [item("12")])] }), "Off."],
      [project({ stopped: [stopped("everything resumes on its own", { kind: "limit", issue: null, title: "stalled: Claude's usage limit" })] }), "Paused: everything resumes on its own."],
      [project({ stages: [stage("building", [item("585", { run: "r1" }), item("590", { run: "r2" })]), stage("reviewing", [item("591", { run: "r3" })])] }), "Building: issue 585 and 1 more · Reviewing: issue 591"],
      [project({ stages: [stage("ready", [item("34", { run: "r5", pr: 34, line: "waiting for checks" })])] }), "Merging: issue 34"],
      [project({ stages: [stage("planning", [item("12", { run: "r4", role: "planner" })])] }), "Planning: issue 12"],
      [project({ stopped: [stopped("stuck")] }), "Stopped: issue 204"],
      [project({ needs: 3, stages: [stage("building", [item("585", { run: "r1" })])] }), "Waiting on you: 3 decisions."],
      [project({ stages: [stage("merged", [item("100", { at: NOW - 2 * HOUR })])] }), "Shipped today: issue 100"],
      [project({ stages: [stage("waiting", [item("12"), item("13")])] }), "2 issues wait for a place."],
      [project({ stages: [stage("merged", [item("99", { at: NOW - 30 * HOUR })])] }), "Quiet."],
    ];
    for (const [p, text] of cases) expect(projectLine(p, NOW)).toBe(text);
  });

  it("says whether the work moves, leaving out the projects waiting on the owner and the quiet ones", () => {
    expect(workingSentence([project({ needs: 2, live: [live()] })], NOW)).toEqual({ kind: "moving", text: "Moving" });
    // A project waiting on the owner is not stalled here: what it waits for is listed above the line.
    expect(workingSentence([project({ needs: 1, stopped: [stopped("stuck")] })], NOW)).toEqual({ kind: "moving", text: "Moving" });
    // A project with nothing to do is quiet, not stalled; one whose queued work does not move is.
    expect(workingSentence([project({ needs: 2 })], NOW)).toEqual({ kind: "moving", text: "Moving" });
    expect(workingSentence([project({ stopped: [stopped("stuck")] })], NOW).kind).toBe("stalled");
    expect(workingSentence([project({ stages: [stage("waiting", [item("12")])], live: [live({ last_event_at: NOW - 45 * MIN })] })], NOW).text).toBe("Stalled: nothing has moved for 45 min");
    expect(workingSentence([project({ stopped: [stopped("", { kind: "place", issue: null, title: "1 place idle for 45 min" })] })], NOW)).toEqual({ kind: "moving", text: "Moving" });
  });
});
