import { describe, expect, it } from "vitest";
import { hoverStatus, type IssueCardData, refOfCode, refSegments } from "../src/web/IssueHover.tsx";
import type { Run } from "../src/web/api.ts";

const prefixOf = (key: string) => (key.startsWith("WID-") ? "acme/widgets" : null);

describe("references in text", () => {
  it("makes Linear keys hoverable anywhere, when the board knows their prefix", () => {
    expect(refSegments("after WID-12, WID-14 and UTF-8", null, prefixOf)).toEqual([
      "after ",
      { text: "WID-12", project: "acme/widgets", issue: "WID-12", pr: false },
      ", ",
      { text: "WID-14", project: "acme/widgets", issue: "WID-14", pr: false },
      " and UTF-8",
    ]);
  });

  it("makes #123 and PR #123 hoverable only where the project is known", () => {
    expect(refSegments("fixes #42", null, prefixOf)).toEqual(["fixes #42"]);
    expect(refSegments("fixes #42 in PR #7.", "acme/gadgets", prefixOf)).toEqual([
      "fixes ",
      { text: "#42", project: "acme/gadgets", issue: "42", pr: false },
      " in ",
      { text: "PR #7", project: "acme/gadgets", issue: "7", pr: true },
      ".",
    ]);
  });

  it("leaves a URL's fragment and words that only look like refs alone", () => {
    expect(refSegments("see https://example.com/acme/pull/3#issuecomment-1 and abc#4", "acme/gadgets", prefixOf)).toEqual(["see https://example.com/acme/pull/3#issuecomment-1 and abc#4"]);
    expect(refSegments("WID-12x", null, prefixOf)).toEqual(["WID-12x"]);
  });

  it("links inline code that is only a ref, never code with more in it", () => {
    expect(refOfCode("WID-3", null, prefixOf)).toEqual({ text: "WID-3", project: "acme/widgets", issue: "WID-3", pr: false });
    expect(refOfCode("#9", "acme/gadgets", prefixOf)).toMatchObject({ issue: "9", pr: false });
    expect(refOfCode("git log #9", "acme/gadgets", prefixOf)).toBeNull();
    expect(refOfCode("#9", null, prefixOf)).toBeNull();
  });
});

describe("where an issue stands on its card", () => {
  const card = (over: Partial<IssueCardData>): IssueCardData => ({ project: "acme/widgets", issue: "12", title: "Sample issue 12", url: "https://github.com/acme/widgets/issues/12", state: "open", labels: [], summary: "", body: "", line: null, ...over });
  it("says Backlog for an open issue nobody queued, Closed for a closed one", () => {
    expect(hoverStatus(card({}), [])).toMatchObject({ name: "Backlog", extra: "nobody committed" });
    expect(hoverStatus(card({ state: "closed" }), [])).toMatchObject({ name: "Closed" });
  });
  it("names the stage in the board's words, and the agent on it", () => {
    const line = { line: "built → PR #3", now: "waiting on checks", stage: "reviewing" as const, pr: 3, page: "/merge" };
    expect(hoverStatus(card({ line }), [])).toEqual({ name: "Review", hue: "var(--color-stage-reviewing)", extra: "waiting on checks" });
    const run = { project: "acme/widgets", issue: "12", role: "ci-fixer", status: "working" } as Run;
    expect(hoverStatus(card({ line }), [run]).extra).toBe("ci fixer on it");
    expect(hoverStatus(card({ line: { ...line, stage: "waiting" } }), []).name).toBe("Queued");
  });
});
