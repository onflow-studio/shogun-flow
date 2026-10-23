import { describe, expect, it } from "vitest";
import { parseReportAnswer, REPORT_CHOICES } from "../src/core/report-answer.ts";

describe("what an answer to a report card asks", () => {
  it("understands each choice's label", () => {
    expect(REPORT_CHOICES.map((c) => parseReportAnswer(c.label))).toEqual([["back"], ["reread"], ["merge"]]);
  });

  it("understands the owner's typed words", () => {
    expect(parseReportAnswer("Send it back to a builder: the deactivated case has no test")).toEqual(["back"]);
    expect(parseReportAnswer("Re-review it.")).toEqual(["reread"]);
    expect(parseReportAnswer("Listed it in the PR description. Re-review it.")).toEqual(["reread"]);
    expect(parseReportAnswer("Read it again, I changed the test")).toEqual(["reread"]);
    expect(parseReportAnswer("Merge it once it is green")).toEqual(["merge"]);
    expect(parseReportAnswer("merge once green")).toEqual(["merge"]);
  });

  it("does both, the re-review first, when the words ask both", () => {
    expect(parseReportAnswer("The screenshot is done in commit abc1234. Re-review the PR and merge it once it is green.")).toEqual(["reread", "merge"]);
    expect(parseReportAnswer("Merge it once it is green, but read it again first")).toEqual(["reread", "merge"]);
    expect(parseReportAnswer("Review it again and then merge")).toEqual(["reread", "merge"]);
  });

  it("starts a builder with words that match none, rather than losing them", () => {
    expect(parseReportAnswer("Fix it: the membership check must also require the active flag. Add a test for the deactivated case.")).toEqual(["back"]);
    expect(parseReportAnswer("looks odd to me")).toEqual(["back"]);
  });

  it("does not take a word in a fix for an instruction, nor merge what the owner said not to", () => {
    expect(parseReportAnswer("Fix the merge conflict handling in the update path")).toEqual(["back"]);
    expect(parseReportAnswer("The merge queue ignores the hold label, fix that")).toEqual(["back"]);
    expect(parseReportAnswer("Read it again, but do not merge yet")).toEqual(["reread"]);
  });

  it("sends it back when the words ask for work as well as a merge or a re-review", () => {
    expect(parseReportAnswer("Add a test for the deactivated case, then merge it")).toEqual(["back"]);
    expect(parseReportAnswer("Fix the typo and merge")).toEqual(["back"]);
    expect(parseReportAnswer("Merge it once green, but first rename the helper")).toEqual(["back"]);
    expect(parseReportAnswer("Remove the debug log. Re-review it and merge it once it is green.")).toEqual(["back"]);
    expect(parseReportAnswer("Change the label, then read it again")).toEqual(["back"]);
  });

  it("does not take a report of work done for work asked", () => {
    expect(parseReportAnswer("The fix is in abc1234, re-review it and merge once green")).toEqual(["reread", "merge"]);
    expect(parseReportAnswer("Added the test in abc1234. Merge it once it is green.")).toEqual(["merge"]);
  });

  it("sends it back whenever it says so, whatever else it mentions", () => {
    expect(parseReportAnswer("Send it back to a builder and re-review it after")).toEqual(["back"]);
  });
});
