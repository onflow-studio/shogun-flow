import { describe, expect, it } from "vitest";
import { doneNames } from "../src/adapters/github.ts";
import { baseCardText, baseVerdict, failsOnBase, latestFailed, saidClears } from "../src/core/base.ts";

describe("the red base branch, in pure form", () => {
  it("blames the base only when every failing check of the pull request fails there too", () => {
    expect(failsOnBase(["test"], ["test", "lint"])).toBe(true);
    expect(failsOnBase(["test", "build"], ["test"])).toBe(false);
    expect(failsOnBase([], ["test"])).toBe(false);
    expect(failsOnBase(undefined, ["test"])).toBe(false);
    expect(failsOnBase(["test"], [])).toBe(false);
  });

  it("keeps a check failing by its latest finished run while the base's new head has not finished it", () => {
    // The head moved and nothing finished there yet: what failed before still fails.
    expect(latestFailed(["test"], { checks: "pending", failed: [], done: [] })).toEqual(["test"]);
    expect(latestFailed(["test"], { checks: "none", failed: [], done: [] })).toEqual(["test"]);
    // It finished green at the new head while another still runs: no longer failing.
    expect(latestFailed(["test"], { checks: "pending", failed: [], done: ["test"] })).toEqual([]);
    // It finished red again, with another one that did not finish yet.
    expect(latestFailed(["test", "lint"], { checks: "red", failed: ["test"], done: ["test"] })).toEqual(["test", "lint"]);
    // A green head carries nothing over, though a check that failed before is gone from it.
    expect(latestFailed(["test"], { checks: "green", failed: [], done: ["lint"] })).toEqual([]);
    // A code host that does not name what finished: the head alone.
    expect(latestFailed(["test"], { checks: "pending", failed: [] })).toEqual([]);
  });

  it("names the checks that finished, check runs and statuses alike", () => {
    expect(doneNames([{ name: "test", status: "COMPLETED", conclusion: "FAILURE" }, { name: "lint", status: "IN_PROGRESS" }, { context: "ci/deploy", state: "PENDING" }, { context: "ci/cov", state: "SUCCESS" }])).toEqual(["test", "ci/cov"]);
  });

  it("reads the checks a ci-fixer names on its BASE RED line", () => {
    expect(baseVerdict("The flaky test fails on main as well.\n\nBASE RED: test, `e2e (chromium)`.\nBLOCKED: test fails on main too")).toEqual(["test", "e2e (chromium)"]);
    expect(baseVerdict("**BASE RED:** budget\nBLOCKED: the budget check is over on main")).toEqual(["budget"]);
    expect(baseVerdict("BLOCKED: the failure comes from main, not from this pull request")).toBeNull();
    expect(baseVerdict("BASE RED:\nBLOCKED: no names")).toBeNull();
    expect(baseVerdict("the base red: test line is not at the start in capitals")).toBeNull();
  });

  it("ends a hold on a ci-fixer's word once the base moved and is green, or the pull request moved", () => {
    const said = { head: "1f3a9c0", base: "deadbeef1234", checks: ["test"] };
    expect(saidClears(said, "1f3a9c0", { head: "deadbeef1234", checks: "green" })).toBe(false);
    expect(saidClears(said, "1f3a9c0", { head: "0123456789ab", checks: "pending" })).toBe(false);
    expect(saidClears(said, "1f3a9c0", { head: "0123456789ab", checks: "red" })).toBe(false);
    expect(saidClears(said, "1f3a9c0", null)).toBe(false);
    expect(saidClears(said, "1f3a9c0", { head: "0123456789ab", checks: "green" })).toBe(true);
    expect(saidClears(said, "5a6b7c8", null)).toBe(true);
  });

  it("writes one card for every pull request waiting for the base, lowest first", () => {
    const one = baseCardText("main", ["test"], [{ pr: 41, title: "Add a health endpoint" }], "https://github.com/acme/widgets/commit/deadbeef1234");
    expect(one.question).toBe("main is red on test\npull request #41 waits for main to be green on test. It is updated and checked again on its own once it is; nobody is fixing main from here.");
    expect(one.detail).toBe("https://github.com/acme/widgets/commit/deadbeef1234\n\npull request #41: Add a health endpoint");
    const two = baseCardText("main", ["test", "lint"], [{ pr: 42, title: "Add a version endpoint" }, { pr: 41, title: "Add a health endpoint" }], null);
    expect(two.question).toBe("main is red on test, lint\npull requests #41, #42 wait for main to be green on test, lint. They are updated and checked again on their own once it is; nobody is fixing main from here.");
    expect(two.detail).toBe("pull request #41: Add a health endpoint\npull request #42: Add a version endpoint");
  });
});
