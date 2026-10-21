import { describe, expect, it } from "vitest";
import type { FinishedRun, MergedPr } from "../src/web/api.ts";
import { dayGroups, dayLabel, deployOf, doneRows, endedRows, firstSentence, liveMedianOf, mergedRows, prUrl, rowMatches, summaryText, windowStart, type DoneRow } from "../src/web/doneView.ts";

const MIN = 60_000;
// A Wednesday afternoon, local time.
const NOW = new Date(2026, 9, 21, 15, 0, 0).getTime();
const at = (days: number, h: number, m = 0) => new Date(2026, 9, 21 - days, h, m).getTime();

function pr(over: Partial<MergedPr>): MergedPr {
  return { project: "acme/widgets", issue: "12", title: "Sort the widget list", url: "https://github.com/acme/widgets/issues/12", pr: 40, merged_at: at(0, 10), run_id: "r1", touches: 0, auto: true, reverts: null, reverted_by: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...over };
}

const row = (over: Partial<DoneRow>): DoneRow => ({ kind: "merged", project: "acme/widgets", issue: "12", title: "Sort the widget list", url: "", pr: 40, at: at(0, 10), auto: false, deploy: null, revertedBy: null, ...over });

describe("Done's windows and days", () => {
  it("starts today at midnight, the week six days before, the month twenty-nine", () => {
    expect(windowStart("today", NOW)).toBe(new Date(2026, 9, 21).getTime());
    expect(windowStart("week", NOW)).toBe(new Date(2026, 9, 15).getTime());
    expect(windowStart("month", NOW)).toBe(new Date(2026, 8, 22).getTime());
  });

  it("names the days Today, Yesterday, then by weekday and date", () => {
    expect(dayLabel(at(0, 1), NOW)).toBe("Today");
    expect(dayLabel(at(1, 23), NOW)).toBe("Yesterday");
    expect(dayLabel(at(2, 9), NOW)).toBe("Mon 19 Oct");
  });

  it("keeps the window's rows, newest first, grouped by day", () => {
    const rows = [row({ issue: "1", at: at(0, 9) }), row({ issue: "2", at: at(1, 9) }), row({ issue: "3", at: at(0, 11) }), row({ issue: "4", at: at(9, 9) })];
    expect(doneRows(rows, { window: "today", now: NOW, query: "", ended: false }).map((r) => r.issue)).toEqual(["3", "1"]);
    const week = doneRows(rows, { window: "week", now: NOW, query: "", ended: false });
    expect(dayGroups(week, NOW).map((g) => [g.label, g.rows.map((r) => r.issue)])).toEqual([
      ["Today", ["3", "1"]],
      ["Yesterday", ["2"]],
    ]);
  });

  it("leaves out the failed and stopped unless asked", () => {
    const rows = [row({ issue: "1" }), row({ issue: "2", kind: "failed", pr: null })];
    expect(doneRows(rows, { window: "today", now: NOW, query: "", ended: false })).toHaveLength(1);
    expect(doneRows(rows, { window: "today", now: NOW, query: "", ended: true })).toHaveLength(2);
  });
});

describe("Done's search", () => {
  it("matches the ref or the title", () => {
    expect(rowMatches({ issue: "12", title: "Sort the widget list" }, "#12")).toBe(true);
    expect(rowMatches({ issue: "12", title: "Sort the widget list" }, "12")).toBe(true);
    expect(rowMatches({ issue: "WID-4", title: "Sort the widget list" }, "wid-4")).toBe(true);
    expect(rowMatches({ issue: "12", title: "Sort the widget list" }, "widget")).toBe(true);
    expect(rowMatches({ issue: "12", title: "Sort the widget list" }, "gadget")).toBe(false);
  });
});

describe("Done's summary", () => {
  it("says how many merged, how many on their own, and the median to live", () => {
    const live = (m: number) => ({ state: "live" as const, words: "", liveAt: at(0, 10) + m * MIN, url: null });
    const rows = [row({ auto: true, deploy: live(30) }), row({ auto: true, deploy: live(40) }), row({ auto: false, deploy: live(50) })];
    expect(liveMedianOf(rows)).toBe(40 * MIN);
    expect(summaryText(rows, "today")).toBe("3 merged today · 2 on their own · median 40 min from merge to live");
  });

  it("leaves out what the data cannot give", () => {
    expect(summaryText([row({})], "week")).toBe("1 merged this week");
    expect(summaryText([], "today")).toBe("Nothing merged today");
  });
});

describe("Done's rows", () => {
  it("reads the merged pull requests with their deploy", () => {
    const [r] = mergedRows([pr({ deploy: { state: "deploying", words: "deploying", liveAt: null, url: null } })]);
    expect(r).toMatchObject({ kind: "merged", issue: "12", pr: 40, auto: true });
    expect(deployOf(r!.deploy)).toEqual({ words: "deploying", tone: "accent" });
    expect(deployOf({ state: "failed", words: "", liveAt: null, url: null })).toEqual({ words: "deploy failed", tone: "danger" });
    expect(deployOf({ state: "live", words: "", liveAt: 1, url: null })).toEqual({ words: "live", tone: "muted" });
    expect(deployOf({ state: "waiting", words: "", liveAt: null, url: null })).toBeNull();
  });

  it("reads the issues that ended failed or stopped from History's runs, never a merged one", () => {
    const base = { project: "acme/widgets", title: "Name the empty state", url: "https://github.com/acme/widgets/issues/7", role: "builder", status: "failed", outcome: null, pr: null, merged_at: null, touches: 0 };
    const runs = [
      { ...base, id: "a", issue: "7", started_at: at(0, 8), ended_at: at(0, 9) },
      { ...base, id: "b", issue: "8", status: "done", outcome: "ready", pr: 41, started_at: at(0, 8), ended_at: at(0, 9), merged_at: at(0, 10) },
    ] as unknown as FinishedRun[];
    const rows = endedRows("acme/widgets", runs, []);
    expect(rows.map((r) => [r.issue, r.kind])).toEqual([["7", "failed"]]);
  });

  it("links the pull request on GitHub", () => {
    expect(prUrl("acme/widgets", "https://github.com/acme/widgets/issues/12", 40)).toBe("https://github.com/acme/widgets/pull/40");
    expect(prUrl("acme/widgets", "https://linear.app/acme/issue/WID-4", 40)).toBe("https://github.com/acme/widgets/pull/40");
  });

  it("says what changed in the description's first sentence", () => {
    expect(firstSentence("The list keeps its order. Then more.")).toBe("The list keeps its order.");
    expect(firstSentence("  there is no stop here  ")).toBe("there is no stop here");
    expect(firstSentence("What. The widget list keeps its order on a refresh. Done when. The tests pass.")).toBe("The widget list keeps its order on a refresh.");
    expect(firstSentence("Done when. Tests pass.")).toBe("");
    expect(firstSentence("")).toBe("");
    expect(firstSentence(`a b c ${"d".repeat(200)}`, 20)).toHaveLength(20);
  });
});
