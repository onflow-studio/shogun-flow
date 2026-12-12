import { describe, expect, it } from "vitest";
import { afterRed, carResult, emptyTrain, fastView, formBatch, leftOf, matchCheck, readTrain, RERUN_GRACE_MS, splitBatch, staleBranches, stuckCardText, TRAIN_NO_CHECKS_MS, trainBranch, trainOf, trainText, whyWaits, type Car, type Waiting } from "../src/core/train.ts";
import type { PrState } from "../src/core/types.ts";

const pr = (over: Partial<PrState> = {}): PrState => ({ number: 41, url: "https://github.com/acme/widgets/pull/41", state: "open", checks: "green", branch: "shogun/7-x", head: "aaa", mergeable: true, held: false, files: [], failed: [], pending: [], ...over });
const waiting = (...prs: number[]): Waiting[] => prs.map((n) => ({ pr: n, head: `h${n}`, run: `r${n}`, title: `change ${n}` }));
const car = (prs: number[], over: Partial<Car> = {}): Car => ({ n: 7, branch: "shogun/train-7", pr: 90, url: "https://github.com/acme/widgets/pull/90", head: "ttt", riders: waiting(...prs), at: 1_000, reruns: 0, rerunAt: null, ...over });

describe("a train's branch", () => {
  it("is named after its number, and only such a branch is a train's", () => {
    expect(trainBranch(12)).toBe("shogun/train-12");
    expect(trainOf("shogun/train-12")).toBe(12);
    expect(trainOf("shogun/7-add-a-health-endpoint")).toBeNull();
    expect(trainOf("shogun/train-12-fix")).toBeNull();
    expect(trainOf("main")).toBeNull();
  });

  it("left behind is every train branch but the one out now", () => {
    expect(staleBranches(["shogun/train-3", "shogun/train-4", "shogun/9-x", "main"], "shogun/train-4")).toEqual(["shogun/train-3"]);
    expect(staleBranches(["shogun/train-3"], null)).toEqual(["shogun/train-3"]);
  });
});

describe("the slow checks", () => {
  it("are named whole, any case, with * for any run of characters", () => {
    expect(matchCheck("E2E (*)", "E2E (3)")).toBe(true);
    expect(matchCheck("e2e*", "E2E (3)")).toBe(true);
    expect(matchCheck("build", "build")).toBe(true);
    expect(matchCheck("build", "build-docs")).toBe(false);
    expect(matchCheck("E2E (*)", "lint")).toBe(false);
  });

  it("neither hold a pull request nor make it red", () => {
    const slow = ["E2E (*)"];
    expect(fastView(pr({ checks: "pending", pending: ["E2E (1)", "E2E (2)"] }), slow).checks).toBe("green");
    expect(fastView(pr({ checks: "red", failed: ["E2E (4)"] }), slow)).toMatchObject({ checks: "green", failed: [] });
    expect(fastView(pr({ checks: "red", failed: ["E2E (4)"], pending: ["lint"] }), slow)).toMatchObject({ checks: "pending", pending: ["lint"] });
  });

  it("leave a fast check its say", () => {
    const slow = ["E2E (*)"];
    expect(fastView(pr({ checks: "red", failed: ["lint", "E2E (1)"] }), slow)).toMatchObject({ checks: "red", failed: ["lint"] });
    expect(fastView(pr({ checks: "pending", pending: ["typecheck", "E2E (1)"] }), slow).checks).toBe("pending");
  });

  it("change nothing without patterns, without checks, or where nothing names what fails or still runs", () => {
    const red = pr({ checks: "red", failed: ["E2E (1)"] });
    expect(fastView(red, [])).toBe(red);
    expect(fastView(pr({ checks: "none" }), ["E2E (*)"]).checks).toBe("none");
    expect(fastView(pr({ checks: "red", failed: undefined }), ["E2E (*)"]).checks).toBe("red");
    // Red or pending with no name to it (a run still waiting for a runner) cannot be told to be slow.
    expect(fastView(pr({ checks: "red" }), ["E2E (*)"]).checks).toBe("red");
    expect(fastView(pr({ checks: "pending" }), ["E2E (*)"]).checks).toBe("pending");
  });
});

describe("forming a batch", () => {
  const base = { batches: [], since: {}, max: 5, waitMs: 180_000, near: 0, now: 1_000_000 };

  it("takes nobody when nobody waits", () => {
    expect(formBatch({ ...base, waiting: [] }).take).toBeNull();
  });

  it("leaves at once when full, in the line's order, the rest waiting for the next", () => {
    const b = formBatch({ ...base, near: 3, max: 3, waiting: waiting(41, 42, 43, 44) });
    expect(b.take?.map((w) => w.pr)).toEqual([41, 42, 43]);
    expect(b.why).toBe("it is full");
  });

  it("never waits when nothing else is close to ready", () => {
    const b = formBatch({ ...base, waiting: waiting(41) });
    expect(b.take?.map((w) => w.pr)).toEqual([41]);
    expect(b.why).toBe("nothing else is close to ready");
  });

  it("waits a few minutes to fill while a reviewer still reads another, then leaves", () => {
    const since = { "41": 1_000_000 - 60_000, "42": 1_000_000 - 10_000 };
    const early = formBatch({ ...base, near: 1, since, waiting: waiting(41, 42) });
    expect(early).toMatchObject({ take: null, why: "the train fills (2 of 5)" });
    const late = formBatch({ ...base, near: 1, since, now: 1_000_000 + 120_000, waiting: waiting(41, 42) });
    expect(late.take?.map((w) => w.pr)).toEqual([41, 42]);
    expect(late.why).toBe("it waited 3 min for more");
  });

  it("checks a half of a split train first, as it was, without those that left the line", () => {
    const b = formBatch({ ...base, near: 2, batches: [[41, 42], [43]], waiting: waiting(42, 43, 44) });
    expect(b.take?.map((w) => w.pr)).toEqual([42]);
    expect(b.batches).toEqual([[43]]);
    // A half nobody is left of is skipped.
    const next = formBatch({ ...base, batches: [[41], [43]], waiting: waiting(43, 44) });
    expect(next.take?.map((w) => w.pr)).toEqual([43]);
    expect(next.batches).toEqual([]);
  });
});

describe("a red train", () => {
  it("splits in two, the order kept, the first half taking the odd one", () => {
    expect(splitBatch([1, 2, 3, 4, 5])).toEqual([[1, 2, 3], [4, 5]]);
    expect(splitBatch([1, 2])).toEqual([[1], [2]]);
  });

  it("runs its failed checks once more before anything else", () => {
    expect(afterRed(car([41, 42]), 1)).toEqual({ do: "rerun" });
    expect(afterRed(car([41, 42]), 0)).toEqual({ do: "split", halves: [[41], [42]] });
  });

  it("is split once the run again was red too, and a train of one names its pull request", () => {
    expect(afterRed(car([41, 42, 43], { reruns: 1 }), 1)).toEqual({ do: "split", halves: [[41, 42], [43]] });
    expect(afterRed(car([42], { reruns: 1 }), 1)).toEqual({ do: "blame", pr: 42 });
  });

  it("finds the one red pull request among five in five trains", () => {
    // 43 is the red one: each step is a train, red when it carries 43.
    let batches: number[][] = [[41, 42, 43, 44, 45]];
    const blamed: number[] = [];
    let trains = 0;
    while (batches.length) {
      const riders = batches.shift()!;
      trains++;
      if (!riders.includes(43)) continue;
      const step = afterRed(car(riders, { reruns: 1 }), 1);
      if (step.do === "split") batches.unshift(...step.halves);
      else if (step.do === "blame") blamed.push(step.pr);
    }
    expect(blamed).toEqual([43]);
    // The first, then {41,42,43}, {41,42}, {43}, {44,45}.
    expect(trains).toBe(5);
  });
});

describe("what a train's pull request says", () => {
  it("is its checks: green and red are verdicts, pending waits", () => {
    expect(carResult(car([41]), pr({ checks: "green" }), 2_000)).toBe("green");
    expect(carResult(car([41]), pr({ checks: "pending" }), 2_000)).toBe("pending");
    expect(carResult(car([41]), pr({ checks: "red", failed: ["E2E (1)"] }), 2_000)).toBe("red");
  });

  it("waits for checks to start, and no checks at all after ten minutes is said", () => {
    expect(carResult(car([41]), pr({ checks: "none" }), 1_000 + 60_000)).toBe("pending");
    expect(carResult(car([41]), pr({ checks: "none" }), 1_000 + TRAIN_NO_CHECKS_MS)).toBe("late");
  });

  it("is not believed red just after its failed checks were asked again", () => {
    const again = car([41], { reruns: 1, rerunAt: 50_000 });
    expect(carResult(again, pr({ checks: "red" }), 50_000 + 30_000)).toBe("pending");
    expect(carResult(again, pr({ checks: "red" }), 50_000 + RERUN_GRACE_MS)).toBe("red");
    expect(carResult(again, pr({ checks: "green" }), 50_000 + 30_000)).toBe("green");
  });

  it("names what was done to it from outside, and a base it no longer merges into", () => {
    expect(carResult(car([41]), null, 2_000)).toBe("closed");
    expect(carResult(car([41]), pr({ state: "closed" }), 2_000)).toBe("closed");
    expect(carResult(car([41]), pr({ state: "merged" }), 2_000)).toBe("merged");
    expect(carResult(car([41]), pr({ mergeable: false, checks: "green" }), 2_000)).toBe("conflict");
  });
});

describe("the riders", () => {
  it("leave when they are out of the line or at another commit", () => {
    const moved = waiting(41, 42).map((w) => (w.pr === 42 ? { ...w, head: "new" } : w));
    expect(leftOf(car([41, 42, 43]), moved)).toEqual([
      { pr: 42, why: "its branch moved" },
      { pr: 43, why: "it left the merge line" },
    ]);
    expect(leftOf(car([41, 42]), waiting(41, 42, 44))).toEqual([]);
  });
});

describe("why a reviewed pull request waits", () => {
  it("says which train it is on and with whom", () => {
    const s = { ...emptyTrain(), car: car([41, 42, 43]) };
    expect(whyWaits(s, 42, "main")).toBe("on train 7 with #41, #43: the full checks run once for all (#90)");
    expect(whyWaits({ ...s, car: car([41], { pr: null }) }, 41, "main")).toBe("on train 7 alone: its branch is being built");
    expect(whyWaits({ ...s, car: car([41, 42], { reruns: 1 }) }, 41, "main")).toBe("on train 7 with #42: its failed checks run once more (#90)");
    expect(whyWaits(s, 44, "main")).toBe("waits for the next train (train 7 is being checked)");
  });

  it("says a split, a red base, being left out, and a train stopped for the owner", () => {
    expect(whyWaits(emptyTrain(), 41, "main")).toBe("waits for the next train");
    expect(whyWaits({ ...emptyTrain(), batches: [[41], [42]] }, 42, "main")).toBe("its train was red and split in two: its half is checked next");
    expect(whyWaits({ ...emptyTrain(), base: { n: 7, checks: ["E2E (1)"] } }, 41, "main")).toBe("the train waits for main's checks (E2E (1) fail there too)");
    expect(whyWaits({ ...emptyTrain(), left: { "41": { n: 7, why: "it conflicts with #40 ahead of it" } } }, 41, "main")).toBe("left out of train 7 (it conflicts with #40 ahead of it): it takes the next one");
    expect(whyWaits({ ...emptyTrain(), stuck: { card: 3, why: "x" } }, 41, "main")).toBe("the train is stopped: the owner decides");
    expect(whyWaits({ ...emptyTrain(), landed: { n: 7, pr: 90, url: null, riders: waiting(41), at: 0 } }, 41, "main")).toBe("train 7 merged as #90: it is closed with it");
  });
});

describe("the train's words", () => {
  it("names every rider in its pull request, so the code host links them", () => {
    const text = trainText(car([41, 42]), "main");
    expect(text.title).toBe("Train 7: #41, #42");
    expect(text.body).toContain("- #41 change 41");
    expect(text.body).toContain("- #42 change 42");
  });

  it("asks the owner one thing on the card of a stopped train", () => {
    const text = stuckCardText(car([41, 42]), "it is green, but its pull request #90 could not be merged: not allowed", "main");
    expect(text.question.split("\n")[0]).toBe("train 7 (#41, #42) is stopped");
    expect(text.detail).toContain("pull request #41: change 41");
  });
});

describe("the state kept", () => {
  it("reads back what was written, and starts empty on anything else", () => {
    const s = { ...emptyTrain(), next: 8, car: car([41]) };
    expect(readTrain(JSON.stringify(s))).toEqual(s);
    expect(readTrain(null)).toEqual(emptyTrain());
    expect(readTrain("{not json")).toEqual(emptyTrain());
    expect(readTrain(JSON.stringify({ next: 0, batches: [[], [41]] }))).toMatchObject({ next: 1, batches: [[41]] });
  });
});
