import { describe, expect, it } from "vitest";
import { alreadyThere, AUTO_ACCEPT_MS, autoAccepts, DECIDED_MAX, decidedText, lapsed, movedOn, sameIssue, sameProposal, suggestionsText, SUGGESTION_LAPSE_MS, BODY_MAX, BRIEFING_MAX, fileRefusal, GOAL_MAX, moveLine, moveWords, parseBriefing, parseGoal, parseProposals, proposalCardText, proposalsByIssue, TITLE_MAX, withoutProposals, withRank } from "../src/core/proposals.ts";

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
    expect(line("PROPOSE done #10: x")).toBe("already done: close it");
    expect(line("PROPOSE human #10: x")).toBe("yours to do, not an agent's");
    expect(parseProposals("PROPOSE done #10: x\nPROPOSE human ENG-4: y").map((p) => [p.move, p.issue, p.what])).toEqual([["done", "10", "close #10 as done"], ["human", "ENG-4", "make ENG-4 your own task"]]);
    expect(line("PROPOSE duplicate #10 of #9: x")).toBe("duplicate of #9");
    expect(line("PROPOSE split #10: A | B | C")).toBe("split into 3");
    // Neither starts on its own: they wait for the click.
    for (const move of ["build", "plan"] as const) expect(autoAccepts({ move }, { ts: 0 }, () => false, 10 * AUTO_ACCEPT_MS)).toBe(false);
  });

  it("reads a proposed new issue: its title on the line, its body up to END PROPOSE, the next PROPOSE line or the end; file and build queues it too", () => {
    const message = [
      "Two gaps.",
      "",
      "PROPOSE file: Export the cart as CSV",
      "The owner wants the cart in a spreadsheet.",
      "",
      "Done when: GET /cart.csv answers the cart as CSV.",
      "END PROPOSE",
      "PROPOSE file and build:  Fix the cart   total",
      "The total is one line off on narrow screens.",
      "PROPOSE later #12: next quarter",
      "PROPOSE file: Drop it",
      "No END PROPOSE: the body runs to the end.",
      "Done when: it is gone.",
    ].join("\n");
    const out = parseProposals(message);
    expect(out.map((p) => [p.move, p.issue, p.title, p.build])).toEqual([
      ["file", "", "Export the cart as CSV", false],
      ["file", "", "Fix the cart total", true],
      ["later", "12", undefined, undefined],
      ["file", "", "Drop it", false],
    ]);
    expect(out[0]!.body).toBe("The owner wants the cart in a spreadsheet.\n\nDone when: GET /cart.csv answers the cart as CSV.");
    expect(out[0]!.why).toBe("The owner wants the cart in a spreadsheet.");
    expect(out[1]!.body).toBe("The total is one line off on narrow screens.");
    expect(out[3]!.body).toBe("No END PROPOSE: the body runs to the end.\nDone when: it is gone.");
    expect(out.map((p) => p.what)).toEqual(["file a new issue: Export the cart as CSV", "file and build a new issue: Fix the cart total", "move #12 to later", "file a new issue: Drop it"]);
    expect(moveLine(out[0]!)).toBe("file it");
    expect(moveLine(out[1]!)).toBe("file it and build it");
    // A later line with the same title replaces the earlier; a line with no title is ignored, its body with it.
    expect(parseProposals("PROPOSE file: A\nfirst\nEND PROPOSE\nPROPOSE file and build: a\nsecond\nEND PROPOSE").map((p) => [p.title, p.build, p.body])).toEqual([["a", true, "second"]]);
    expect(parseProposals("PROPOSE file:\nno title\nEND PROPOSE\nPROPOSE later #12: x").map((p) => p.what)).toEqual(["move #12 to later"]);
    // Never on its own, however old.
    expect(autoAccepts({ move: "file" }, { ts: 0 }, () => false, 10 * AUTO_ACCEPT_MS)).toBe(false);
  });

  it("writes a new issue's card with its title and body, and refuses one over the tracker's limits with the reason", () => {
    const [p] = parseProposals("PROPOSE file and build: Export the cart\nWhat and why.\nDone when: it exports.\nEND PROPOSE");
    expect(proposalCardText(p!, null)).toEqual({ question: "Export the cart\nThe product manager proposes to file this as a new issue and build it.", detail: "What and why.\nDone when: it exports." });
    expect(fileRefusal(p!)).toBeNull();
    expect(fileRefusal({ move: "file", title: "x".repeat(TITLE_MAX + 1), body: "" })).toBe(`a title of at most ${TITLE_MAX} characters (this one has ${TITLE_MAX + 1})`);
    expect(fileRefusal({ move: "file", title: "Fine", body: "y".repeat(BODY_MAX + 1) })).toBe(`a description of at most ${BODY_MAX} characters (this one has ${BODY_MAX + 1})`);
    expect(fileRefusal({ move: "file", title: "  ", body: "" })).toBe("the issue needs a title");
    expect(fileRefusal({ move: "build", title: "", body: "" })).toBeNull();
    // A card with a long body shows its first 1500 characters.
    const [long] = parseProposals(`PROPOSE file: Long\n${"z".repeat(2000)}\nEND PROPOSE`);
    expect(proposalCardText(long!, null).detail).toHaveLength(1500);
    expect(long!.body).toHaveLength(2000);
    // A new issue is on no issue for the Planning page's chips.
    expect(proposalsByIssue([{ id: 1, kind: "suggestion", status: "open" }], () => p!).size).toBe(0);
  });

  it("leaves the words of a chat turn without its PROPOSE lines", () => {
    expect(withoutProposals("Build the checkout first.\n\nPROPOSE build #10: it blocks the goal\nPROPOSE later #13: next quarter")).toBe("Build the checkout first.");
    expect(withoutProposals("PROPOSE plan #10: x")).toBe("");
    expect(withoutProposals("Nothing to move.")).toBe("Nothing to move.");
    // A new issue's body and its END PROPOSE go with the line; without END PROPOSE, everything after it.
    expect(withoutProposals("Here is the issue.\n\nPROPOSE file: Export the cart\nWhat and why.\n\nDone when: it exports.\nEND PROPOSE\nPROPOSE later #12: next quarter")).toBe("Here is the issue.");
    expect(withoutProposals("Filed.\nPROPOSE file: A\nbody\nEND PROPOSE\nAnd a word after.")).toBe("Filed.\nAnd a word after.");
    expect(withoutProposals("PROPOSE file: A\nbody to the end")).toBe("");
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

  it("lets an open suggestion lapse once it has waited two weeks", () => {
    expect(SUGGESTION_LAPSE_MS).toBe(14 * 86_400_000);
    expect(lapsed({ ts: 1000 }, 1000 + SUGGESTION_LAPSE_MS - 1)).toBe(false);
    expect(lapsed({ ts: 1000 }, 1000 + SUGGESTION_LAPSE_MS)).toBe(true);
    // One whose issue moved on without it lapses too, said why.
    expect(movedOn("ENG-12", { closed: false, merged: false, live: false })).toBeNull();
    expect(movedOn("ENG-12", { closed: true, merged: false, live: false })).toBe("ENG-12 is closed");
    expect(movedOn("12", { closed: true, merged: true, live: false })).toBe("#12 is merged");
    expect(movedOn("12", { closed: false, merged: false, live: true })).toBe("a run works on #12");
    // A new proposal replaces the open suggestion on its issue: by its key, or by the card's own issue when its proposal was lost.
    const later = { move: "later" as const, issue: "ENG-12" };
    expect(sameIssue({ issue: "ENG-12", key: "ENG-12" }, later)).toBe(true);
    expect(sameIssue({ issue: "eng-12", key: null }, later)).toBe(true);
    expect(sameIssue({ issue: "ENG-13", key: "ENG-13" }, later)).toBe(false);
    expect(sameIssue({ issue: null, key: "file:add a changelog" }, { move: "file", issue: "", title: "Add a changelog" })).toBe(true);
    expect(sameIssue({ issue: null, key: "file:add a changelog" }, later)).toBe(false);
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

  it("reads the briefing block, keeps the last, and strips it from the chat words", () => {
    const message = ["Here is where things stand.", "", "PROPOSE build #12: it is ready", "", "BRIEFING", "Clear the merge line first, then sort the new intake.", "#699 is a parent, so plan it to split.", "END BRIEFING"].join("\n");
    expect(parseBriefing(message)).toBe("Clear the merge line first, then sort the new intake. #699 is a parent, so plan it to split.");
    // The proposal still parses, and the chat words keep neither the PROPOSE line nor the briefing.
    expect(parseProposals(message)).toHaveLength(1);
    const words = withoutProposals(message);
    expect(words).toContain("Here is where things stand.");
    expect(words).not.toContain("BRIEFING");
    expect(words).not.toContain("merge line");
    expect(words).not.toContain("PROPOSE");
  });

  it("reads an inline briefing and the last one wins", () => {
    expect(parseBriefing("BRIEFING: focus on the redesign")).toBe("focus on the redesign");
    expect(parseBriefing("BRIEFING: first\nBRIEFING: second")).toBe("second");
    expect(parseBriefing("no briefing here")).toBeNull();
    expect(parseBriefing(`BRIEFING: ${"x".repeat(BRIEFING_MAX + 50)}`)!.length).toBe(BRIEFING_MAX);
  });

  it("reads the suggested goal after the proposals and the briefing, all three parsing, and strips it from the chat words", () => {
    const message = [
      "There is no goal yet, so here is one.",
      "",
      "PROPOSE build #12: it is ready",
      "PROPOSE file: Export the cart",
      "A body with no END line.",
      "",
      "BRIEFING",
      "Clear the merge line first.",
      "END BRIEFING",
      "",
      "GOAL",
      "Ship the cart export by the end of the month:",
      "one CSV per cart, nothing else.",
      "END GOAL",
    ].join("\n");
    expect(parseGoal(message)).toBe("Ship the cart export by the end of the month: one CSV per cart, nothing else.");
    expect(parseBriefing(message)).toBe("Clear the merge line first.");
    const proposals = parseProposals(message);
    expect(proposals.map((p) => p.move)).toEqual(["build", "file"]);
    // An unterminated new issue's body stops at the briefing, so neither block is swallowed into it.
    expect(proposals[1]!.body).toBe("A body with no END line.");
    const words = withoutProposals(message);
    expect(words).toBe("There is no goal yet, so here is one.");
  });

  it("reads an inline goal, the last wins, and leaves a goal written in prose alone", () => {
    expect(parseGoal("GOAL: ship the redesign by June")).toBe("ship the redesign by June");
    expect(parseGoal("GOAL: first\nGOAL: second")).toBe("second");
    expect(parseGoal("no goal here")).toBeNull();
    // Only the capitals mark a block: the product manager's own words about a goal stay in the chat.
    expect(parseGoal("Goal: ship it\nGoals matter.")).toBeNull();
    expect(withoutProposals("Goal: ship it")).toBe("Goal: ship it");
    expect(parseGoal(`GOAL: ${"x".repeat(GOAL_MAX + 50)}`)!.length).toBe(GOAL_MAX);
    // A goal block before the briefing parses too.
    expect(parseBriefing("GOAL\nShip it.\nEND GOAL\nBRIEFING: then this")).toBe("then this");
    expect(parseGoal("GOAL\nShip it.\nEND GOAL\nBRIEFING: then this")).toBe("Ship it.");
  });

  it("takes a proposal for the open one when it makes the same move, whatever its reason says, and lists the open ones for the role", () => {
    const [done, dup] = parseProposals("PROPOSE done #12: the export is on the base\nPROPOSE duplicate #34 of #9: the same crash");
    const [again, flipped] = parseProposals("PROPOSE done #12: I saw the endpoint on main\nPROPOSE duplicate #34 of #40: #40 is newer");
    const [later] = parseProposals("PROPOSE later #12: next quarter");
    expect(sameProposal(done!, again!)).toBe(true);
    expect(sameProposal(dup!, flipped!)).toBe(false);
    expect(sameProposal(done!, later!)).toBe(false);
    const [file] = parseProposals("PROPOSE file: Export the cart\nOne row per item.\nEND PROPOSE");
    const [edited] = parseProposals("PROPOSE file: Export the cart\nOne row per item, as CSV.\nEND PROPOSE");
    expect(sameProposal(file!, file!)).toBe(true);
    expect(sameProposal(file!, edited!)).toBe(false);
    expect(suggestionsText([done!, dup!])).toBe("- close #12 as done: the export is on the base\n- close #34 as a duplicate of #9: the same crash");
    expect(suggestionsText([])).toBe("(none open)");
  });

  it("says what was decided lately, newest first, with the day and who decided, one line per move", () => {
    const at = (iso: string) => Date.parse(iso);
    const events = [
      { ts: at("2026-12-12T20:46:52Z"), type: "proposal.auto", summary: "accepted after two hours: move SKL-1428 to later" },
      { ts: at("2026-12-13T00:10:00Z"), type: "proposal.rejected", summary: "the owner rejected: mark #14 as won't do" },
      { ts: at("2026-12-13T01:00:00Z"), type: "proposal.accepted", summary: "the owner accepted: file a new issue: Export the cart, filed as #90 and queued to build" },
      { ts: at("2026-12-13T02:47:20Z"), type: "proposal.auto", summary: "accepted after two hours: move SKL-1498 to later" },
      // Another kind of event, and one with no move named, are not decisions.
      { ts: at("2026-12-13T03:00:00Z"), type: "proposal", summary: "product-manager proposes to move #1 to later: why" },
      { ts: at("2026-12-13T03:00:00Z"), type: "proposal.auto", summary: "accepted" },
    ];
    expect(decidedText(events)).toBe(
      [
        "- 2026-12-13: move SKL-1498 to later (accepted on its own after two hours without an answer)",
        "- 2026-12-13: file a new issue: Export the cart, filed as #90 and queued to build (accepted by the owner)",
        "- 2026-12-13: mark #14 as won't do (declined by the owner)",
        "- 2026-12-12: move SKL-1428 to later (accepted on its own after two hours without an answer)",
      ].join("\n"),
    );
    // The same move decided twice is one line, its latest decision.
    const twice = [events[0]!, { ts: at("2026-12-14T09:00:00Z"), type: "proposal.rejected", summary: "the owner rejected: move SKL-1428 to later" }];
    expect(decidedText(twice)).toBe("- 2026-12-14: move SKL-1428 to later (declined by the owner)");
    expect(decidedText([])).toBe("(nothing decided lately)");
    const many = Array.from({ length: DECIDED_MAX + 5 }, (_, i) => ({ ts: i, type: "proposal.auto", summary: `accepted after two hours: move #${i} to later` }));
    expect(decidedText(many).split("\n")).toHaveLength(DECIDED_MAX);
  });

  it("knows a move to where the issue already stands, by its queue first, then what set it aside", () => {
    const nowhere = { queue: null, parked: null, human: false };
    const move = (m: string, rank: number | null = null) => ({ move: m as never, rank });
    expect(alreadyThere(move("later"), { ...nowhere, parked: "later" })).toBe("set aside for later");
    expect(alreadyThere(move("wont-do"), { ...nowhere, parked: "wont-do" })).toBe("marked won't do");
    expect(alreadyThere(move("later"), { ...nowhere, parked: "wont-do" })).toBeNull();
    expect(alreadyThere(move("later"), nowhere)).toBeNull();
    // A queue wins over a label an older move left.
    expect(alreadyThere(move("later"), { queue: "ready", parked: "later", human: false })).toBeNull();
    expect(alreadyThere(move("build"), { ...nowhere, queue: "ready" })).toBe("queued to build");
    expect(alreadyThere(move("plan"), { ...nowhere, queue: "plan" })).toBe("queued to plan");
    expect(alreadyThere(move("build"), { ...nowhere, queue: "plan" })).toBeNull();
    expect(alreadyThere(move("next"), { ...nowhere, queue: "next" })).toBe("on the next list");
    expect(alreadyThere(move("next", 2), { ...nowhere, queue: "next" })).toBeNull();
    expect(alreadyThere(move("human"), { ...nowhere, human: true })).toBe("your own task");
    for (const m of ["done", "duplicate", "split", "file"]) expect(alreadyThere(move(m), { queue: "ready", parked: "later", human: true })).toBeNull();
  });
});
