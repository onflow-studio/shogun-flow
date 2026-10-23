import { describe, expect, it } from "vitest";
import { isHumanTask, TASK_BODY_MAX, taskChoices, taskSync, taskText } from "../src/core/tasks.ts";
import type { Card, Issue } from "../src/core/types.ts";

const ISSUE: Issue = { id: "12", title: "Rotate the staging keys", body: "Goal. New keys in staging.", url: "https://github.com/acme/widgets/issues/12", labels: ["Human Task", "area: infra"] };

let id = 0;
const card = (issue: Issue, over: Partial<Card> = {}): Card => ({ id: ++id, project: "acme/widgets", run_id: null, issue: issue.id, ts: 0, kind: "task", ...taskText(issue), choices: [], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, ...over });

describe("the owner's own tasks", () => {
  it("knows the label in any case, and nothing else", () => {
    expect(isHumanTask(["human task"])).toBe(true);
    expect(isHumanTask(["bug", " HUMAN TASK "])).toBe(true);
    expect(isHumanTask(["human-task", "task"])).toBe(false);
    expect(isHumanTask(null)).toBe(false);
  });

  it("names the issue on the card's first line, and keeps its address and description in the detail", () => {
    expect(taskText(ISSUE)).toEqual({ question: "#12 Rotate the staging keys\nis yours: an issue labelled human task, which no agent takes.", detail: "https://github.com/acme/widgets/issues/12\n\nGoal. New keys in staging." });
    expect(taskText({ ...ISSUE, body: "  \n" }).detail).toBe("https://github.com/acme/widgets/issues/12");
    const long = taskText({ ...ISSUE, body: "x".repeat(TASK_BODY_MAX + 10) }).detail;
    expect(long.endsWith(`${"x".repeat(10)}…`)).toBe(true);
    expect(long.length).toBe(ISSUE.url.length + 2 + TASK_BODY_MAX + 1);
    expect(taskText({ ...ISSUE, title: "t".repeat(700) }).question).toHaveLength(600);
  });

  it("offers Done and Not mine as far as the tracker can do them, Done on a second press", () => {
    expect(taskChoices(ISSUE, { complete: true, unlabel: true })).toEqual([
      { label: "Done", description: "closes #12 as done in the tracker, with a comment", confirm: true },
      { label: "Not mine", description: "takes the human task label off #12: back to the backlog" },
    ]);
    expect(taskChoices(ISSUE, { complete: false, unlabel: true }).map((c) => c.label)).toEqual(["Not mine"]);
    expect(taskChoices(ISSUE, { complete: false, unlabel: false })).toEqual([]);
  });

  it("opens a card for each labelled issue without one, writes an edited one again, and lets go of the others", () => {
    const kept = { ...ISSUE, id: "13", url: "https://github.com/acme/widgets/issues/13" };
    const edited = { ...ISSUE, id: "14", url: "https://github.com/acme/widgets/issues/14" };
    const fresh = { ...ISSUE, id: "15", url: "https://github.com/acme/widgets/issues/15" };
    const cards = [card(kept), card({ ...edited, body: "the old words" }), card({ ...ISSUE, id: "16" }), card({ ...ISSUE, id: "17" })];
    const open: Issue[] = [kept, edited, fresh, { ...ISSUE, id: "16", labels: ["bug"] }, { ...ISSUE, id: "18", labels: ["ready"] }, { ...ISSUE, id: "19", closed: true }];
    const sync = taskSync(open, cards);
    expect(sync.open.map((i) => i.id)).toEqual(["15"]);
    expect(sync.update).toEqual([{ card: cards[1]!.id, ...taskText(edited) }]);
    // #16 lost its label; #17 is not in the list at all.
    expect(sync.gone.map((c) => c.issue)).toEqual(["16", "17"]);
    expect(taskSync(open, [card(kept), card(edited), card(fresh)])).toEqual({ open: [], update: [], gone: [] });
  });
});
