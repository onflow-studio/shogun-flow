// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ActivityRow, activityGroups, spanAgo } from "../src/activity.ts";
import { Activity } from "../src/web/Activity.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T = new Date(2026, 9, 9, 15, 0, 0).getTime();
let id = 1000;
const MIN = 60_000;

/** One event, `at` minutes before T, of a run of `issue` when given. */
function ev(project: string, at: number, type: string, summary: string, issue?: number, over: Partial<ActivityRow> = {}): ActivityRow {
  return {
    id: id--, project, ts: T - at * MIN, actor: issue ? "agent" : "owner", type, summary,
    run_id: issue ? `${project.split("/")[1]}-${issue}` : null, issue: issue ? String(issue) : null, title: issue ? `issue ${issue} of ${project}` : null, role: issue ? "builder" : null, ...over,
  };
}

/** Three projects interleaved, newest first, over two days, with a status change right after a turn's end. */
function rows(): ActivityRow[] {
  id = 1000;
  return [
    ev("acme/widgets", 1, "tool", "Bash: pnpm test", 7),
    ev("acme/widgets", 2, "tool", "Edit: src/a.ts", 7),
    { ...ev("acme/widgets", 3, "status", "working → done", 7), actor: "shogun", ts: T - 3 * MIN + 1000 },
    ev("acme/widgets", 3, "turn.end", "READY PR 41", 7),
    ev("acme/widgets", 4, "settings", "maxAgents=2"),
    ev("acme/widgets", 5, "tool", "Read: README.md", 8),
    ev("acme/gadgets", 6, "tool", "Bash: make", 3),
    ...Array.from({ length: 8 }, (_, i) => ev("acme/gadgets", 7 + i, "tool", `step ${i}`, 3)),
    ev("acme/gizmos", 20, "pr.merged", "pull request #2 merged", 1),
    ev("acme/widgets", 21, "mode", "went live"),
    ev("acme/widgets", 24 * 60, "tool", "yesterday's work", 6),
  ];
}

describe("activity grouped", () => {
  it("across projects: days, then one block per project a day, then each issue's runs under it", () => {
    const days = activityGroups(rows(), true);
    expect(days.map((d) => d.blocks.map((b) => `${b.project} ${b.count}`))).toEqual([["acme/widgets 7", "acme/gadgets 9", "acme/gizmos 1"], ["acme/widgets 1"]]);
    const widgets = days[0]!.blocks[0]!;
    expect(widgets.newest - widgets.oldest).toBe(20 * MIN);
    expect(widgets.parts.map((p) => ("group" in p ? `#${p.group.issue}: ${p.group.items.length}` : p.item.row.type))).toEqual(["#7: 3", "settings", "#8: 1", "mode"]);
  });

  it("folds every run of an issue, interleaved with another's, under its one header a day", () => {
    id = 100;
    const runOf = (r: ActivityRow, run: string): ActivityRow => ({ ...r, run_id: run });
    const mixed = [
      runOf(ev("acme/widgets", 1, "tool", "a", 271), "r6"),
      runOf(ev("acme/widgets", 2, "tool", "b", 266), "q1"),
      runOf(ev("acme/widgets", 3, "turn.end", "REVIEW OK", 271), "r5"),
      runOf(ev("acme/widgets", 4, "tool", "c", 266), "q1"),
      runOf(ev("acme/widgets", 5, "tool", "d", 271), "r4"),
      runOf(ev("acme/widgets", 24 * 60, "tool", "e", 271), "r1"),
    ];
    const days = activityGroups(mixed, false);
    const groups = days.map((d) => d.blocks.flatMap((b) => b.parts.map((p) => ("group" in p ? `#${p.group.issue} ${p.group.runs.join(",")} ${p.group.items.length}` : "row"))));
    expect(groups).toEqual([["#271 r6,r5,r4 3", "#266 q1 2"], ["#271 r1 1"]]);
    const first = days[0]!.blocks[0]!.parts[0]!;
    expect("group" in first && first.group.run_id).toBe("r6");
  });

  it("folds a status change into the event that caused it", () => {
    const days = activityGroups(rows(), true);
    const group = days[0]!.blocks[0]!.parts[0]!;
    if (!("group" in group)) throw new Error("not a group");
    expect(group.group.items.map((i) => [i.row.type, i.statuses])).toEqual([
      ["tool", []],
      ["tool", []],
      ["turn.end", ["working → done"]],
    ]);
  });

  it("keeps a status change with no event beside it as a row", () => {
    id = 10;
    const lone = [ev("acme/widgets", 1, "tool", "x", 7), { ...ev("acme/widgets", 30, "status", "working → idle", 7), actor: "shogun" }];
    const [day] = activityGroups(lone, false);
    const part = day!.blocks[0]!.parts[0]!;
    expect("group" in part && part.group.items.map((i) => i.row.type)).toEqual(["tool", "status"]);
  });

  it("on a single project's page: one block of no project, issue groups only", () => {
    const days = activityGroups(rows().filter((r) => r.project === "acme/widgets"), false);
    expect(days[0]!.blocks).toHaveLength(1);
    expect(days[0]!.blocks[0]!.project).toBeNull();
    expect(days[0]!.blocks[0]!.parts.map((p) => ("group" in p ? `#${p.group.issue}` : p.item.row.type))).toEqual(["#7", "settings", "#8", "mode"]);
  });

  it("keeps a group's key while newer rows of it arrive", () => {
    const all = rows();
    const before = activityGroups(all.slice(1), true)[0]!.blocks[0]!.parts[0]!;
    const after = activityGroups(all, true)[0]!.blocks[0]!.parts[0]!;
    expect("group" in before && before.group.key).toBe("group" in after && after.group.key);
  });

  it("says a block's span", () => {
    const a = (ts: number) => `${Math.round((T - ts) / MIN)}m`;
    expect(spanAgo(T - 3 * MIN, T - 14 * MIN, a)).toBe("3m–14m ago");
    expect(spanAgo(T - 3 * MIN, T - 3 * MIN, a)).toBe("3m ago");
  });
});

describe("the page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  async function render(project: string | null, events: ActivityRow[], filter: string | null = null) {
    vi.useFakeTimers({ toFake: ["Date"], now: T });
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ events, more: false }), { status: 200 });
    });
    const el = document.createElement("div");
    document.body.append(el);
    await act(async () => createRoot(el).render(h(Activity, { project, filter, tick: 0 })));
    await act(async () => {});
    return { el, urls };
  }

  it("shows project blocks with their header, issue groups, folding and days", async () => {
    const { el } = await render(null, rows());
    const blocks = [...el.querySelectorAll("[data-project]")];
    expect(blocks.map((b) => b.getAttribute("data-project"))).toEqual(["acme/widgets", "acme/gadgets", "acme/gizmos", "acme/widgets"]);
    expect(blocks[0]!.querySelector('[role="listitem"]')!.textContent).toBe("widgets1m–21m ago7 events");
    expect(el.querySelectorAll("[data-day]")).toHaveLength(2);
    // The turn's end carries its status change; the status is no row of its own.
    expect(el.querySelector('[data-type="turn.end"] [data-status]')!.textContent).toContain("working → done");
    expect(el.querySelector('[data-type="status"]')).toBeNull();
    // The issue's title heads its rows, which no longer repeat it.
    const gadgets = blocks[1]!.querySelector("[data-run]")!;
    expect(gadgets.querySelector("a")!.textContent).toBe("#3issue 3 of acme/gadgets");
    expect(gadgets.querySelectorAll("[data-type]")).toHaveLength(5);
    const more = gadgets.querySelector("button")!;
    expect(more.textContent).toBe("4 more");
    await act(async () => more.click());
    expect(gadgets.querySelectorAll("[data-type]")).toHaveLength(9);
    expect(gadgets.querySelector("button")).toBeNull();
  });

  it("groups what the kind chips and the search keep, across projects", async () => {
    const kept = rows().filter((r) => r.run_id);
    const { el, urls } = await render(null, kept, "runs");
    expect(urls).toEqual(["/api/activity?kind=runs"]);
    expect([...el.querySelectorAll("[data-project]")].map((b) => b.getAttribute("data-project"))).toEqual(["acme/widgets", "acme/gadgets", "acme/gizmos", "acme/widgets"]);
    const search = el.querySelector<HTMLInputElement>('input[type="search"]')!;
    vi.useFakeTimers({ now: T });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "#3");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTime(300));
    await act(async () => {});
    expect(urls.at(-1)).toBe("/api/activity?kind=runs&q=%233");
  });

  it("on a single project: no project blocks, issue groups only", async () => {
    const { el } = await render("acme/widgets", rows().filter((r) => r.project === "acme/widgets"));
    expect(el.querySelector("[data-project]")).toBeNull();
    expect([...el.querySelectorAll("[data-run]")].map((g) => g.getAttribute("data-run"))).toEqual(["widgets-7", "widgets-8", "widgets-6"]);
  });
});
