import { describe, expect, it } from "vitest";
import { pullDecision, pullLine, pullTarget, rankNext, rerank, type PullInput } from "../src/core/pull.ts";
import type { Issue } from "../src/core/types.ts";
import { nextView } from "../src/web/queue.ts";

const issue = (id: string, body = ""): Issue => ({ id, title: `Issue ${id}`, body, url: `https://github.com/acme/widgets/issues/${id}`, labels: ["next"] });
const planned = (i: Issue) => /done when/i.test(i.body);
const base = (over: Partial<PullInput> = {}): PullInput => ({ on: true, target: 4, queued: 1, next: [issue("20"), issue("21", "## Done when\n\n- it works"), issue("22")], rank: [], planned, canPlan: true, ...over });

describe("the backlog pull", () => {
  it("targets twice the cap unless the config says otherwise", () => {
    expect(pullTarget(null, 3)).toBe(6);
    expect(pullTarget(undefined, 1)).toBe(2);
    expect(pullTarget(5, 3)).toBe(5);
  });

  it("ranks the next list by the owner's order first, then the tracker's", () => {
    expect(rankNext([issue("20"), issue("21"), issue("22")], ["22", "99", "20"]).map((i) => i.id)).toEqual(["22", "20", "21"]);
    expect(rankNext([issue("20"), issue("21")], []).map((i) => i.id)).toEqual(["20", "21"]);
  });

  it("moves an issue in the rank over the ids the list holds now, dropping the gone and appending the new", () => {
    expect(rerank(["22", "99", "20"], ["20", "21", "22"], "21", 0)).toEqual(["21", "22", "20"]);
    expect(rerank([], ["20", "21", "22"], "22", 1)).toEqual(["20", "22", "21"]);
    expect(rerank(["20"], ["20", "21"], "nope", 0)).toEqual(["20", "21"]);
    expect(rerank(["20", "21"], ["20", "21"], "20", 9)).toEqual(["21", "20"]);
  });

  it("pulls the top of the ranked list while the queue is short, to plan unless it is written up already", () => {
    expect(pullDecision(base())).toMatchObject({ issue: { id: "20" }, as: "plan", why: "the queue holds 1 of 4" });
    expect(pullDecision(base({ rank: ["21"] }))).toMatchObject({ issue: { id: "21" }, as: "ready" });
    // Without a planner, or on a tracker the planner cannot work on, everything goes to build.
    expect(pullDecision(base({ canPlan: false }))).toMatchObject({ issue: { id: "20" }, as: "ready" });
  });

  it("pulls nothing when off, when the queue is full, when the list is empty, or when all of it is excluded", () => {
    expect(pullDecision(base({ on: false }))).toBeNull();
    expect(pullDecision(base({ queued: 4 }))).toBeNull();
    expect(pullDecision(base({ next: [] }))).toBeNull();
    expect(pullDecision(base({ exclude: ["20", "21", "22"] }))).toBeNull();
    expect(pullDecision(base({ exclude: ["20"] }))).toMatchObject({ issue: { id: "21" } });
  });

  it("says what the next pass does, for the board", () => {
    expect(pullLine(base())).toBe("the next pass pulls #20 to plan: the queue holds 1 of 4");
    expect(pullLine(base({ rank: ["21"] }))).toBe("the next pass pulls #21 to build: the queue holds 1 of 4");
    expect(pullLine(base({ on: false }))).toBe("pull is off");
    expect(pullLine(base({ queued: 6 }))).toBe("the queue holds 6 of 4: nothing to pull");
    expect(pullLine(base({ next: [] }))).toBe("nothing on the next list");
  });

  it("gives Planning the next list's rows in rank, marking the one the next pass pulls", () => {
    const audit = {
      issues: [
        { id: "20", title: "Twenty", url: "u20", labels: [], state: "next" as const, waits: null, flags: [] },
        { id: "22", title: "Twenty-two", url: "u22", labels: [], state: "next" as const, waits: null, flags: [] },
      ],
      pull: { on: true, target: 4, next: ["22", "20", "21"], line: "the next pass pulls #22 to plan: the queue holds 1 of 4" },
    };
    expect(nextView(audit)).toEqual([
      { issue: "22", title: "Twenty-two", url: "u22", rank: 1, pulls: true },
      { issue: "20", title: "Twenty", url: "u20", rank: 2, pulls: false },
    ]);
    expect(nextView({ issues: [], pull: undefined })).toEqual([]);
  });
});
