import { describe, expect, it } from "vitest";
import { mentionsIn, MENTIONS_MAX } from "../src/jarvis-mentions.ts";
import { FLOATS_MAX, withMentions } from "../src/web/IssueFloat.tsx";

const projects = [{ project: "acme/widgets" }, { project: "acme/gadgets" }, { project: "acme/lms", linearTeam: "ENG" }];

describe("the issues a reply names", () => {
  it("finds Linear keys by their team, in any case", () => {
    expect(mentionsIn("card 180 on lms is the notes file on issue eng-856.", projects)).toEqual([{ project: "acme/lms", issue: "ENG-856" }]);
    expect(mentionsIn("ABC-12 is not ours", projects)).toEqual([]);
  });

  it("finds a GitHub number with its project, or the one project the reply names", () => {
    expect(mentionsIn("Issue 12 on widgets is stuck, and #7 on gadgets merged.", projects)).toEqual([
      { project: "acme/widgets", issue: "12" },
      { project: "acme/gadgets", issue: "7" },
    ]);
    expect(mentionsIn("On widgets, issue 12 waits for issue 9.", projects)).toEqual([
      { project: "acme/widgets", issue: "12" },
      { project: "acme/widgets", issue: "9" },
    ]);
    // Two projects named and none with the number: no guess.
    expect(mentionsIn("Widgets and gadgets: issue 12 waits.", projects)).toEqual([]);
    expect(mentionsIn("issue 12 in the queue", [{ project: "acme/widgets" }])).toEqual([{ project: "acme/widgets", issue: "12" }]);
    expect(mentionsIn("issue 12 on lms", projects)).toEqual([]);
    expect(mentionsIn("issue 12 waits", [{ project: "acme/widgets" }])).toEqual([{ project: "acme/widgets", issue: "12" }]);
  });

  it("names each once, the first few", () => {
    expect(mentionsIn("issue 1 on widgets, issue 1 on widgets", projects)).toHaveLength(1);
    expect(mentionsIn("issues 1, eng-2, eng-3, eng-4, eng-5, eng-6", projects)).toHaveLength(MENTIONS_MAX);
  });
});

describe("the floating cards", () => {
  it("puts the newly named first, each once, and keeps a few", () => {
    const m = (issue: string) => ({ project: "acme/widgets", issue });
    expect(withMentions([m("1"), m("2")], [m("3"), m("2"), m("3")])).toEqual([m("3"), m("2"), m("1")]);
    expect(withMentions([m("1"), m("2"), m("3")], [m("4")])).toHaveLength(FLOATS_MAX);
    expect(withMentions([{ project: "acme/lms", issue: "ENG-5" }], [{ project: "acme/lms", issue: "eng-5" }])).toHaveLength(1);
  });
});
