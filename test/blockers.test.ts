import { describe, expect, it } from "vitest";
import { blockersCardText, blockersIn, groupBlockers, groupsIn, pairsOf, queueable, refsText, samePairs, seenBefore, withoutBlockers, withoutIssue } from "../src/core/blockers.ts";
import { planDispatch, stuckOn } from "../src/core/dispatcher.ts";
import type { Issue } from "../src/core/types.ts";

const issue = (id: string, blockedBy: string[] = []): Issue => ({ id, title: `Issue ${id}`, body: "", url: `https://github.com/acme/widgets/issues/${id}`, labels: ["ready"], blockedBy }) as Issue;
const about = Object.fromEntries(["7", "8", "12"].map((id) => [id, { title: `Issue ${id}`, url: `https://github.com/acme/widgets/issues/${id}` }]));

describe("the one question on blockers nobody queued", () => {
  it("groups the waiting issues under each missing blocker, oldest first", () => {
    const pairs = pairsOf([{ issue: issue("12"), blockers: ["9", "8"] }, { issue: issue("7"), blockers: ["8"] }, { issue: issue("ENG-3"), blockers: ["ENG-1"] }]);
    expect(pairs).toEqual({ "12": ["9", "8"], "7": ["8"], "ENG-3": ["ENG-1"] });
    expect(blockersIn(pairs)).toEqual(["ENG-1", "8", "9"]);
    expect(groupBlockers(pairs)).toEqual([
      { blocker: "ENG-1", issues: ["ENG-3"] },
      { blocker: "8", issues: ["7", "12"] },
      { blocker: "9", issues: ["12"] },
    ]);
    expect(groupBlockers({})).toEqual([]);
  });

  it("asks one question for a chain of issues waiting on the same blocker", () => {
    const pairs = Object.fromEntries(["2", "3", "4", "5", "6", "7", "8"].map((id) => [id, ["1"]]));
    const card = blockersCardText(pairs, {}, true);
    expect(card.question).toBe("Waiting on #1, which isn't queued\n#2, #3, #4 and 4 more wait for it. Queue it too, plan it first, or skip the wait?");
    expect(card.choices.map((c) => c.label)).toEqual(["queue #1 too", "plan it first", "skip the wait"]);
    expect(groupsIn(card.detail)).toEqual([{ blocker: "1", issues: ["2", "3", "4", "5", "6", "7", "8"] }]);
  });

  it("writes the card: what is missing, who waits, the choices for all, and each blocker with what it holds up", () => {
    const card = blockersCardText({ "7": ["8", "9"], "12": ["8"] }, about, true);
    expect(card.question).toBe("Waiting on #8 and #9, which aren't queued\n#7 and #12 wait for them. Queue them too, plan them first, or skip the wait?");
    expect(card.detail).toBe("#8 Issue 8\nhttps://github.com/acme/widgets/issues/8\nholds up:\n- #7 Issue 7\n- #12 Issue 12\n\n#9\nholds up:\n- #7 Issue 7");
    expect(card.choices).toEqual([
      { label: "queue #8 and #9 too", description: "#8 and #9 are queued to build; #7 and #12 start once they are done" },
      { label: "plan them first", description: "a planner writes #8 and #9 up first; the plan comes back to you to build" },
      { label: "skip the wait", description: "#7 and #12 start on the next pass; #8 and #9 stay as they are" },
    ]);
    const alone = blockersCardText({ "ENG-7": ["ENG-8"] }, {}, false);
    expect(alone.question).toBe("Waiting on ENG-8, which isn't queued\nENG-7 waits for it. Queue it too, or skip the wait?");
    expect(alone.choices).toEqual([
      { label: "queue ENG-8 too", description: "ENG-8 is queued to build; ENG-7 starts once it is done" },
      { label: "skip the wait", description: "ENG-7 starts on the next pass; ENG-8 stays as it is" },
    ]);
  });

  it("says a blocker no agent takes is the owner's own, and offers only to skip the wait", () => {
    const card = blockersCardText({ "ENG-7": ["ENG-8"] }, { "ENG-8": { title: "Sign the contract", url: "https://linear.example.com/ENG-8" } }, true, { "ENG-8": "human task" });
    expect(card.question).toBe("Waiting on ENG-8, which is yours to do\nENG-7 waits for it. No agent takes it (human task): do it, or skip the wait?");
    expect(card.choices).toEqual([{ label: "skip the wait", description: "ENG-7 starts on the next pass; ENG-8 stays as it is" }]);
    expect(card.detail).toBe("ENG-8 Sign the contract\nhttps://linear.example.com/ENG-8\nyours to do: no agent takes an issue labelled human task\nholds up:\n- ENG-7");
    expect(groupsIn(card.detail)).toEqual([{ blocker: "ENG-8", issues: ["ENG-7"] }]);
  });

  it("says which blockers of a mixed card are the owner's own, and offers to queue only the others", () => {
    const pairs = { "7": ["8", "9"], "12": ["8"] };
    const own = { "9": "Human Task" };
    const card = blockersCardText(pairs, about, true, own);
    expect(card.question).toBe("Waiting on #8 and #9, which aren't queued\n#7 and #12 wait for them. #9 is yours to do, no agent takes it. Queue #8 too, plan it first, or skip the wait?");
    expect(card.choices).toEqual([
      { label: "queue #8 too", description: "#8 is queued to build; #9 stays yours to do" },
      { label: "plan it first", description: "a planner writes #8 up first; the plan comes back to you to build; #9 stays yours to do" },
      { label: "skip the wait", description: "#7 and #12 start on the next pass; #8 and #9 stay as they are" },
    ]);
    expect(groupsIn(card.detail)).toEqual(groupBlockers(pairs));
    expect(queueable(pairs, own)).toEqual({ "7": ["8"], "12": ["8"] });
    expect(queueable({ "7": ["9"] }, own)).toEqual({});
  });

  it("reads the detail back, whatever the tracker's ids look like", () => {
    const pairs = { "ENG-7": ["ENG-8", "ENG-9"], "ENG-12": ["ENG-8"] };
    expect(groupsIn(blockersCardText(pairs, { "ENG-8": { title: "Write the runbook", url: "https://linear.example.com/ENG-8" } }, true).detail)).toEqual(groupBlockers(pairs));
    expect(groupsIn(null)).toEqual([]);
    expect(groupsIn("https://github.com/acme/widgets/issues/7\n\n#8 Add the gadget")).toEqual([]);
  });

  it("counts the references past four, and never names more blockers on a choice than that", () => {
    expect(refsText([])).toBe("");
    expect(refsText(["1"])).toBe("#1");
    expect(refsText(["1", "2", "3", "4"])).toBe("#1, #2, #3 and #4");
    expect(refsText(["1", "2", "3", "4", "5"])).toBe("#1, #2, #3 and 2 more");
    expect(blockersCardText({ "9": ["1", "2", "3", "4", "5"] }, {}, true).choices[0]!.label).toBe("queue all 5 too");
  });

  it("asks about a wait only on its second sighting", () => {
    expect(seenBefore({ "7": ["8", "9"], "12": ["8"] }, { "7": ["8"] })).toEqual({ "7": ["8"] });
    expect(seenBefore({ "7": ["8"] }, {})).toEqual({});
  });

  it("leaves out the blockers the owner dismissed, for every issue", () => {
    expect(withoutBlockers({ "7": ["8", "9"], "12": ["8"] }, ["8"])).toEqual({ "7": ["9"] });
    expect(withoutBlockers({ "7": ["8"] }, [])).toEqual({ "7": ["8"] });
  });

  it("leaves out what the owner skipped the wait on: only the new blocker is asked about", () => {
    const held = planDispatch({ mode: "live", cap: 1, ready: [issue("7", ["8", "9"]), issue("12", ["8"])], live: [], unblock: { "7": ["8"] } });
    expect(pairsOf(stuckOn(held, new Set(), { "7": ["8"] }))).toEqual({ "7": ["9"], "12": ["8"] });
  });

  it("tells the same pairs in another order from other pairs", () => {
    expect(samePairs({ "7": ["8", "9"], "12": ["8"] }, { "12": ["8"], "7": ["9", "8"] })).toBe(true);
    expect(samePairs({ "7": ["8"] }, { "7": ["8", "9"] })).toBe(false);
    expect(samePairs({ "7": ["8"] }, { "12": ["8"] })).toBe(false);
    expect(withoutIssue({ "7": ["8"], "12": ["8"] }, "12")).toEqual({ "7": ["8"] });
  });
});
