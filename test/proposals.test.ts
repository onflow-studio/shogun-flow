import { describe, expect, it } from "vitest";
import { AUTO_ACCEPT_MS, autoAccepts, moveLine, moveWords, parseProposals, proposalCardText, proposalsByIssue, withoutProposals, withRank } from "../src/core/proposals.ts";

describe("the product manager's proposals", () => {
  it("reads the PROPOSE lines of a report, in every form, one per issue", () => {
    const report = [
      "I read twelve issues against the goal.",
      "",
      "PROPOSE next #12 at 2: the checkout bug blocks the goal's first outcome",
      "PROPOSE later ENG-13: a nice idea for next quarter",
      "PROPOSE won't-do #14: duplicates what the settings page does",
      "PROPOSE duplicate #15 of #9: the same crash, reported twice",
      "PROPOSE split #16: Add the export endpoint | Add the export button | Document the export",
      "PROPOSE next 17: ranked at the end",
      "propose next #12 at 1: a later line on the same issue replaces the earlier",
      "PROPOSE duplicate #18: no original named",
      "PROPOSE split #19: only one piece",
      "PROPOSE next #20:",
      "PROPOSE sideways #21: no such move",
    ].join("\n");
    const out = parseProposals(report);
    expect(out.map((p) => [p.move, p.issue, p.rank, p.of, p.titles.length])).toEqual([
      ["later", "ENG-13", null, null, 0],
      ["wont-do", "14", null, null, 0],
      ["duplicate", "15", null, "9", 0],
      ["split", "16", null, null, 3],
      ["next", "17", null, null, 0],
      ["next", "12", 1, null, 0],
    ]);
    expect(out[5]!.why).toBe("a later line on the same issue replaces the earlier");
    expect(out[3]!.why).toBe("split into: Add the export endpoint; Add the export button; Document the export");
    expect(out.map((p) => p.what)).toEqual(["move ENG-13 to later", "mark #14 as won't do", "close #15 as a duplicate of #9", "split #16 into 3 issues", "move #17 to next", "move #12 to next, at 1"]);
    expect(parseProposals("READY PR 41")).toEqual([]);
  });

  it("reads the moves that start work, to build and to plan, and says each in plain words", () => {
    const out = parseProposals("Two are ready.\n\nPROPOSE build #10: written up and small\nPROPOSE plan ENG-11: it says nothing about when it is done\nPROPOSE build #12 at 2: no rank on a build");
    expect(out.map((p) => [p.move, p.issue, p.rank, p.what])).toEqual([
      ["build", "10", null, "queue #10 to build"],
      ["plan", "ENG-11", null, "queue ENG-11 to plan"],
      ["build", "12", null, "queue #12 to build"],
    ]);
    const line = (text: string) => moveLine(parseProposals(text)[0]!);
    expect(line("PROPOSE build #10: x")).toBe("build it now");
    expect(line("PROPOSE plan #10: x")).toBe("plan it first");
    expect(line("PROPOSE next #10 at 2: x")).toBe("line it up next, at 2");
    expect(line("PROPOSE next #10: x")).toBe("line it up next");
    expect(line("PROPOSE later #10: x")).toBe("later");
    expect(line("PROPOSE wont-do #10: x")).toBe("won't do");
    expect(line("PROPOSE duplicate #10 of #9: x")).toBe("duplicate of #9");
    expect(line("PROPOSE split #10: A | B | C")).toBe("split into 3");
    // Neither starts on its own: they wait for the click.
    for (const move of ["build", "plan"] as const) expect(autoAccepts({ move }, { ts: 0 }, () => false, 10 * AUTO_ACCEPT_MS)).toBe(false);
  });

  it("leaves the words of a chat turn without its PROPOSE lines", () => {
    expect(withoutProposals("Build the checkout first.\n\nPROPOSE build #10: it blocks the goal\nPROPOSE later #13: next quarter")).toBe("Build the checkout first.");
    expect(withoutProposals("PROPOSE plan #10: x")).toBe("");
    expect(withoutProposals("Nothing to move.")).toBe("Nothing to move.");
  });

  it("writes the card: the issue and its title, the move, and why", () => {
    const [p] = parseProposals("PROPOSE next #12 at 2: it blocks the goal");
    expect(proposalCardText(p!, "Fix the checkout")).toEqual({ question: "#12 Fix the checkout\nThe product manager proposes to move #12 to next, at 2.", detail: "it blocks the goal" });
    const [split] = parseProposals("PROPOSE split #16: A | B");
    expect(proposalCardText(split!, null).detail).toBe("split into: A; B\n\nPieces:\n- A\n- B");
    expect(moveWords({ move: "duplicate", issue: "15", rank: null, of: null, titles: [] })).toBe("close #15 as a duplicate of another issue");
  });

  it("accepts a harmless move on its own after two hours, unless the owner asked to be asked every time; never a close, a duplicate or a split", () => {
    const now = 10_000_000;
    const old = { ts: now - AUTO_ACCEPT_MS - 1 };
    const young = { ts: now - AUTO_ACCEPT_MS + 60_000 };
    const never = () => false;
    expect(autoAccepts({ move: "next" }, old, never, now)).toBe(true);
    expect(autoAccepts({ move: "later" }, old, never, now)).toBe(true);
    expect(autoAccepts({ move: "next" }, young, never, now)).toBe(false);
    expect(autoAccepts({ move: "next" }, old, (pattern) => pattern === "proposal: next", now)).toBe(false);
    expect(autoAccepts({ move: "later" }, old, (pattern) => pattern === "proposal: next", now)).toBe(true);
    for (const move of ["wont-do", "duplicate", "split"] as const) expect(autoAccepts({ move }, old, never, now)).toBe(false);
  });

  it("groups the open proposals by issue for the Planning page, leaving HR's own out", () => {
    const cards = [
      { id: 1, kind: "suggestion" as const, status: "open" as const },
      { id: 2, kind: "suggestion" as const, status: "open" as const },
      { id: 3, kind: "suggestion" as const, status: "answered" as const },
      { id: 5, kind: "proposal" as const, status: "open" as const },
      { id: 4, kind: "ask" as const, status: "open" as const },
    ];
    const [a, b] = parseProposals("PROPOSE next #12 at 1: a\nPROPOSE later #13: b");
    const by = proposalsByIssue(cards, (c) => (c.id === 1 || c.id === 5 ? a! : c.id === 2 ? b! : null));
    expect([...by.entries()]).toEqual([
      ["12", [{ card: 1, move: "next", what: "move #12 to next, at 1" }]],
      ["13", [{ card: 2, move: "later", what: "move #13 to later" }]],
    ]);
  });

  it("puts an issue at its rank on the next list, or at the end, keeping the rest in order", () => {
    expect(withRank(["20", "21", "22"], "12", 2)).toEqual(["20", "12", "21", "22"]);
    expect(withRank(["20", "21", "22"], "21", 1)).toEqual(["21", "20", "22"]);
    expect(withRank(["20", "21"], "12", null)).toEqual(["20", "21", "12"]);
    expect(withRank(["20", "21"], "12", 9)).toEqual(["20", "21", "12"]);
    expect(withRank([], "12", 1)).toEqual(["12"]);
  });
});
