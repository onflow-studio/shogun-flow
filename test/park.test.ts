import { describe, expect, it } from "vitest";
import { clearedText, landedText, overText, overWords, PARK_ASK_MS, PARK_WORK_ASK_MS, PROBE_EVERY_MS, parkLine, parkStale, parkView, parseWait, probeDue, probeResult, probeText, refsIn, refsLine, waitHead, waitList, waitOf, waitOver, WORK_PROBE_MS, workRef, type Park, type WorkRef, type WorkState } from "../src/core/park.ts";

const NOW = new Date(2026, 9, 13, 12, 0).getTime();
const DAY = 86_400_000;

describe("what the owner types on a card", () => {
  it("reads a date, a span, a URL, a package version, an issue and a pull request; anything else is not a wait", () => {
    expect(parseWait("wait until 2026-10-20", NOW)).toEqual({ kind: "date", until: new Date(2026, 9, 20).getTime() });
    expect(parseWait("Wait for 2026-10-20.", NOW)).toEqual({ kind: "date", until: new Date(2026, 9, 20).getTime() });
    expect(parseWait("wait 3 days", NOW)).toEqual({ kind: "date", until: NOW + 3 * DAY });
    expect(parseWait("wait for 2 weeks", NOW)).toEqual({ kind: "date", until: NOW + 14 * DAY });
    expect(parseWait("wait for https://status.example.com/fixed", NOW)).toEqual({ kind: "url", url: "https://status.example.com/fixed" });
    expect(parseWait("wait for widgets@1.2.3", NOW)).toEqual({ kind: "package", name: "widgets", version: "1.2.3" });
    expect(parseWait("wait for @acme/widgets@2.0.0-beta.1", NOW)).toEqual({ kind: "package", name: "@acme/widgets", version: "2.0.0-beta.1" });
    expect(parseWait("wait for acme/widgets#12", NOW)).toEqual({ kind: "issue", repo: "acme/widgets", number: 12 });
    expect(parseWait("wait for acme/widgets PR 34", NOW)).toEqual({ kind: "pr", repo: "acme/widgets", number: 34 });
    expect(parseWait("wait for acme/widgets pull request #34", NOW)).toEqual({ kind: "pr", repo: "acme/widgets", number: 34 });
    expect(parseWait("fix #616 first", NOW)).toBeNull();
    expect(parseWait("wait", NOW)).toBeNull();
    expect(parseWait("wait for the vendor", NOW)).toBeNull();
    expect(parseWait("wait until someday", NOW)).toBeNull();
  });

  it("reads the project's own work: an issue by its number or key, a pull request, never a bare number", () => {
    expect(parseWait("wait for #41", NOW)).toEqual({ kind: "work", issue: "41" });
    expect(parseWait("Wait for ENG-12.", NOW)).toEqual({ kind: "work", issue: "ENG-12" });
    expect(parseWait("wait for PR #41", NOW)).toEqual({ kind: "work-pr", pr: 41 });
    expect(parseWait("wait for pull request 41", NOW)).toEqual({ kind: "work-pr", pr: 41 });
    expect(parseWait("wait for 41", NOW)).toBeNull();
    expect(parseWait("wait for base", NOW)).toBeNull();
    // Another repository's keep their forms.
    expect(parseWait("wait for acme/widgets#12", NOW)).toEqual({ kind: "issue", repo: "acme/widgets", number: 12 });
  });

  it("says each probe in a few words", () => {
    expect(probeText({ kind: "date", until: new Date(2026, 9, 20).getTime() })).toBe("20 Oct");
    expect(probeText({ kind: "url", url: "https://a.example.com/x" })).toBe("https://a.example.com/x");
    expect(probeText({ kind: "package", name: "widgets", version: "1.2.3" })).toBe("widgets 1.2.3 on the registry");
    expect(probeText({ kind: "issue", repo: "acme/widgets", number: 12 })).toBe("acme/widgets#12 closed");
    expect(probeText({ kind: "pr", repo: "acme/widgets", number: 34 })).toBe("acme/widgets PR 34 merged");
    expect(probeText({ kind: "work", issue: "41" })).toBe("#41");
    expect(probeText({ kind: "work", issue: "ENG-12" })).toBe("ENG-12");
    expect(probeText({ kind: "work-pr", pr: 41 })).toBe("pull request #41");
    expect(probeText({ kind: "base", branch: "main" })).toBe("main's checks");
    expect(clearedText({ kind: "work", issue: "41" })).toBe("#41 landed");
    expect(clearedText({ kind: "base", branch: "main" })).toBe("main's checks are green again");
    expect(clearedText({ kind: "url", url: "https://x" })).toBe("what it waited for came: https://x");
  });

  it("tells a watched builder that the work it waited for landed, and what to do now", () => {
    expect(landedText({ kind: "work-pr", pr: 794 }, "main")).toBe(
      "pull request #794 has merged into main. Bring main into your branch (git fetch origin, then merge origin/main), finish the issue, and end with READY PR <number>. If something else still holds you, end with BLOCKED: <one sentence> again.",
    );
    expect(landedText({ kind: "work", issue: "41" }, "trunk")).toBe(
      "#41 has landed on trunk. Bring trunk into your branch (git fetch origin, then merge origin/trunk), finish the issue, and end with READY PR <number>. If something else still holds you, end with BLOCKED: <one sentence> again.",
    );
    expect(landedText({ kind: "work", issue: "ENG-12" }, "main")).toMatch(/^ENG-12 has landed on main\. /);
  });
});

/** BLOCKED lines that are no wait on one piece of the project's work alone. */
const NONE = [
  "waits for #41 and #42",
  "waits for #41 and the owner's answer on the port",
  "waits for #41: which port should it use?",
  "waits for #41; also needs the API key",
  "waits for #41, or carry the fix in this PR",
  "waits for #41: you could merge it first",
  "waits for base",
  "after 3 days",
  "until 2026-10-20",
  "needs an API key",
  "the vendor's API is down until their fix ships",
  "waits for #41 merges lands",
  "waits for #41, #42",
  "waits for #41, #42 and #43",
  "waits for #41; #42 has to merge first",
  "waits for #41. Then #42",
  "waits for #41, 42",
  "waits for #41 - PR #42 moves the router",
  "waits for #41: issue 42 renames the module",
  "after ENG-12 merges: ENG-13 adds the endpoint",
  "waits for PR #41: #41 is its issue",
  "waits for #41: please confirm the schema",
  "waits for #41: should I carry it in instead",
  "blocked by 403: the API refuses the token",
  "needs 2: the second key is missing",
];

describe("the project's own work, named", () => {
  it("reads a bare reference: an issue, a pull request or the base; anything else is none", () => {
    expect(workRef("#41")).toEqual({ kind: "issue", id: "41" });
    expect(workRef(" 41 ")).toEqual({ kind: "issue", id: "41" });
    expect(workRef("ENG-12")).toEqual({ kind: "issue", id: "ENG-12" });
    expect(workRef("PR #41")).toEqual({ kind: "pr", pr: 41 });
    expect(workRef("PR 41")).toEqual({ kind: "pr", pr: 41 });
    expect(workRef("pull request #41")).toEqual({ kind: "pr", pr: 41 });
    expect(workRef("base")).toEqual({ kind: "base" });
    for (const no of ["", "#41 and #42", "eng-12", "the table", "acme/widgets#12", "main"]) expect(workRef(no)).toBeNull();
  });

  it("reads a builder's BLOCKED line that only waits for one issue or pull request of the project", () => {
    expect(waitOf("waits for #8: it adds the table this reads")).toEqual({ kind: "issue", id: "8" });
    expect(waitOf("after ENG-12 merges")).toEqual({ kind: "issue", id: "ENG-12" });
    expect(waitOf("Blocked by PR #41.")).toEqual({ kind: "pr", pr: 41 });
    expect(waitOf("needs #41 to merge first; the endpoint reads its column")).toEqual({ kind: "issue", id: "41" });
    expect(waitOf("waiting for pull request 41 to land - it moves the router")).toEqual({ kind: "pr", pr: 41 });
    expect(waitOf("until #41 is merged — the migration comes first")).toEqual({ kind: "issue", id: "41" });
    expect(waitOf("blocked on issue #41, which renames the module")).toEqual({ kind: "issue", id: "41" });
    expect(waitOf("**waits for #41**")).toEqual({ kind: "issue", id: "41" });
    expect(waitOf("waits for #41: #41 adds the column this reads")).toEqual({ kind: "issue", id: "41" });
    expect(waitOf("waits for PR #41, since PR 41 moves the router")).toEqual({ kind: "pr", pr: 41 });
    expect(waitOf("waits for #41: it adds 3 columns")).toEqual({ kind: "issue", id: "41" });
  });

  it("is none for two references, more joined on, another ask, the base, or anything else", () => {
    for (const no of NONE) expect(waitOf(no)).toBeNull();
  });

  it("does not count the run's own issue as more work", () => {
    expect(waitOf("waits for PR #41: it adds the column #7 needs", "7")).toEqual({ kind: "pr", pr: 41 });
    expect(waitOf("waits for PR #41: it adds the column #7 needs")).toBeNull();
    expect(waitOf("waits for #41: it adds the column #7 needs", "7")).toEqual({ kind: "issue", id: "41" });
    expect(waitOf("waits for #41: issue 7 reads its column", "7")).toEqual({ kind: "issue", id: "41" });
    // Only the run's own issue: another one, a pull request of the same number or another ask stays the owner's.
    expect(waitOf("waits for PR #41: it adds the column #8 needs", "7")).toBeNull();
    expect(waitOf("waits for #41: PR #7 moves the router", "7")).toBeNull();
    expect(waitOf("waits for PR #41: you could merge it first, #7 needs it", "7")).toBeNull();
    for (const no of NONE) expect(waitOf(no, "7")).toBeNull();
  });

  it("reads the wait a line opens with, whatever follows, never the base", () => {
    /** The reference each line of the list opens with: its issue, its pull request or its key. */
    const opens = (line: string): WorkRef | null =>
      line.startsWith("waits for #41") ? { kind: "issue", id: "41" } : line.startsWith("waits for PR #41") ? { kind: "pr", pr: 41 } : line.startsWith("after ENG-12") ? { kind: "issue", id: "ENG-12" } : null;
    for (const line of NONE) expect(waitHead(line)).toEqual(opens(line));
    expect(NONE.filter((line) => opens(line) === null)).toEqual(["waits for base", "after 3 days", "until 2026-10-20", "needs an API key", "the vendor's API is down until their fix ships", "blocked by 403: the API refuses the token", "needs 2: the second key is missing"]);
    expect(waitHead("waits for PR #794: you could merge it first")).toEqual({ kind: "pr", pr: 794 });
    expect(waitHead("**blocked by PR #41**, and which port?")).toEqual({ kind: "pr", pr: 41 });
    expect(waitHead("waits for #8: it adds the table this reads")).toEqual(waitOf("waits for #8: it adds the table this reads"));
    expect(waitHead("the tests fail; waits for #41")).toBeNull();
  });
});

describe("a wait on work that is no wait any more", () => {
  const done: WorkState = { ref: "ENG-12", is: "done", state: "Done", closedAt: Date.UTC(2026, 11, 9, 15) };
  const parent: WorkState = { ref: "ENG-13", is: "parent", state: "In Progress" };

  it("reads every piece of work a sentence that only waits names", () => {
    expect(waitList("waits for ENG-12 and ENG-13")).toEqual([{ kind: "issue", id: "ENG-12" }, { kind: "issue", id: "ENG-13" }]);
    expect(waitList("after #41, #42 and PR 44 merge.")).toEqual([{ kind: "issue", id: "41" }, { kind: "issue", id: "42" }, { kind: "pr", pr: 44 }]);
    expect(waitList("waits for ENG-12: it adds the column this one reads")).toEqual([{ kind: "issue", id: "ENG-12" }]);
    // A line that asks for something, or opens with no wait, is a card.
    expect(waitList("waits for ENG-12 and ENG-13. Should I stub them meanwhile?")).toBeNull();
    expect(waitList("waits for #8: you could reopen it")).toBeNull();
    expect(waitList("the tests fail on ENG-12")).toBeNull();
  });

  it("is over once each is done, the run's own issue or its parent", () => {
    expect(waitOver([done, parent])).toBe(true);
    expect(waitOver([done])).toBe(true);
    expect(waitOver([done, { ref: "ENG-14", is: "open" }])).toBe(false);
    expect(waitOver([done, { ref: "ENG-14", is: "unknown" }])).toBe(false);
    expect(waitOver([{ ref: "ENG-7", is: "own" }])).toBe(false);
    expect(waitOver([])).toBe(false);
  });

  it("tells the session so in the owner's words", () => {
    expect(overWords([done, parent])).toBe("ENG-12 is done; ENG-13 is only the parent of this issue, not work to wait for");
    expect(overWords([done, { ...done, ref: "ENG-14" }])).toBe("ENG-12 and ENG-14 are done");
    expect(overText([done], "main")).toBe("ENG-12 is done: build on main now. Bring main into your branch (git fetch origin, then merge origin/main), finish the issue, and end with READY PR <number>. If something else still holds you, end with BLOCKED: <one sentence> again.");
  });

  it("names the work a card's text names, each once, and says where each stands for triage", () => {
    expect(refsIn("BLOCKED: waits for ENG-12 and ENG-13\n\nENG-12 adds the column; see PR #41 and #9.")).toEqual([{ kind: "issue", id: "ENG-12" }, { kind: "issue", id: "ENG-13" }, { kind: "pr", pr: 41 }, { kind: "issue", id: "9" }]);
    expect(refsIn("#1 #2 #3 #4 #5 #6 #7 #8")).toHaveLength(6);
    expect(refsLine([done, parent, { ref: "#9", is: "open" }, { ref: "PR #41", is: "done", state: "merged" }, { ref: "ENG-99", is: "unknown" }])).toBe("ENG-12: Done (closed 2026-12-09), ENG-13: parent of this issue, open, #9: open, PR #41: merged (closed), ENG-99: not read");
    expect(refsLine([])).toBe("(the card names no other issue or pull request)");
  });
});

describe("the probe", () => {
  it("clears on what was read, never on a read that failed", () => {
    expect(probeResult({ kind: "date", until: NOW + DAY }, {}, NOW)).toBe(false);
    expect(probeResult({ kind: "date", until: NOW - 1 }, {}, NOW)).toBe(true);
    expect(probeResult({ kind: "url", url: "https://x" }, { status: 200 })).toBe(true);
    expect(probeResult({ kind: "url", url: "https://x" }, { status: 404 })).toBe(false);
    expect(probeResult({ kind: "url", url: "https://x" }, {})).toBe(false);
    expect(probeResult({ kind: "package", name: "w", version: "1.2.3" }, { versions: ["1.2.2", "1.2.3"] })).toBe(true);
    expect(probeResult({ kind: "package", name: "w", version: "1.2.3" }, { versions: ["1.2.2"] })).toBe(false);
    expect(probeResult({ kind: "issue", repo: "a/b", number: 1 }, { issueState: "closed" })).toBe(true);
    expect(probeResult({ kind: "issue", repo: "a/b", number: 1 }, { issueState: "open" })).toBe(false);
    expect(probeResult({ kind: "pr", repo: "a/b", number: 1 }, { prState: "merged" })).toBe(true);
    expect(probeResult({ kind: "pr", repo: "a/b", number: 1 }, { prState: "closed" })).toBe(false);
  });

  it("clears the project's own work once it landed: an issue closed or merged, a pull request merged, the base green", () => {
    const work = { kind: "work" as const, issue: "41" };
    expect(probeResult(work, { work: "closed" })).toBe(true);
    expect(probeResult(work, { work: "merged" })).toBe(true);
    expect(probeResult(work, { work: "open" })).toBe(false);
    expect(probeResult(work, {})).toBe(false);
    const pr = { kind: "work-pr" as const, pr: 41 };
    expect(probeResult(pr, { prState: "merged" })).toBe(true);
    expect(probeResult(pr, { prState: "closed" })).toBe(false);
    expect(probeResult(pr, {})).toBe(false);
    const base = { kind: "base" as const, branch: "main" };
    expect(probeResult(base, { base: "green" })).toBe(true);
    expect(probeResult(base, { base: "red" })).toBe(false);
    expect(probeResult(base, { base: "pending" })).toBe(false);
    expect(probeResult(base, {})).toBe(false);
  });

  it("probes the project's own work on every pass of the follow, not hourly", () => {
    for (const probe of [{ kind: "work" as const, issue: "41" }, { kind: "work-pr" as const, pr: 41 }, { kind: "base" as const, branch: "main" }]) {
      const park: Park = { probe, since: NOW - DAY, auto: true };
      expect(probeDue(park, NOW)).toBe(true);
      expect(probeDue({ ...park, probed: NOW - WORK_PROBE_MS + 1 }, NOW)).toBe(false);
      expect(probeDue({ ...park, probed: NOW - WORK_PROBE_MS }, NOW)).toBe(true);
    }
  });

  it("is due once an hour, and a date only once it passes", () => {
    const url: Park = { probe: { kind: "url", url: "https://x" }, since: NOW - DAY };
    expect(probeDue(url, NOW)).toBe(true);
    expect(probeDue({ ...url, probed: NOW - PROBE_EVERY_MS / 2 }, NOW)).toBe(false);
    expect(probeDue({ ...url, probed: NOW - PROBE_EVERY_MS }, NOW)).toBe(true);
    const date: Park = { probe: { kind: "date", until: NOW + DAY }, since: NOW - DAY };
    expect(probeDue(date, NOW)).toBe(false);
    expect(probeDue(date, NOW + DAY)).toBe(true);
  });

  it("asks the owner once after a month, never for a date", () => {
    const url: Park = { probe: { kind: "url", url: "https://x" }, since: NOW - PARK_ASK_MS };
    expect(parkStale(url, NOW)).toBe(true);
    expect(parkStale({ ...url, since: NOW - PARK_ASK_MS + 1 }, NOW)).toBe(false);
    expect(parkStale({ ...url, asked: true }, NOW)).toBe(false);
    expect(parkStale({ probe: { kind: "date", until: NOW + 90 * DAY }, since: NOW - PARK_ASK_MS }, NOW)).toBe(false);
  });

  it("asks once after a day for a park shogun-flow made, and still after a month for the owner's own on the same work", () => {
    const auto: Park = { probe: { kind: "work", issue: "41" }, since: NOW - PARK_WORK_ASK_MS, auto: true };
    expect(parkStale(auto, NOW)).toBe(true);
    expect(parkStale({ ...auto, since: NOW - PARK_WORK_ASK_MS + 1 }, NOW)).toBe(false);
    expect(parkStale({ ...auto, asked: true }, NOW)).toBe(false);
    const owner: Park = { probe: { kind: "work", issue: "41" }, since: NOW - PARK_WORK_ASK_MS };
    expect(parkStale(owner, NOW)).toBe(false);
    expect(parkStale({ ...owner, since: NOW - PARK_ASK_MS }, NOW)).toBe(true);
  });
});

describe("the line the board says", () => {
  it("names what it waits for and since when, a weekday within the week, else the date", () => {
    const tuesday = new Date(2026, 9, 13, 9, 0).getTime();
    expect(parkLine({ probe: { kind: "package", name: "w", version: "1.2.3" }, since: tuesday }, NOW)).toBe("waiting for w 1.2.3 on the registry since Tuesday");
    expect(parkLine({ probe: { kind: "url", url: "https://x" }, since: NOW - 10 * DAY }, NOW)).toBe("waiting for https://x since 3 Oct");
    expect(parkLine({ probe: { kind: "date", until: new Date(2026, 9, 20).getTime() }, since: tuesday }, NOW)).toBe("waiting until 20 Oct");
    expect(parkView("7", { probe: { kind: "url", url: "https://x" }, since: tuesday }, NOW)).toEqual({ issue: "7", probe: { kind: "url", url: "https://x" }, since: tuesday, line: "waiting for https://x since Tuesday", what: "https://x" });
  });

  it("says the project's own work by its reference, and a park shogun-flow made carries what the board shows", () => {
    const tuesday = new Date(2026, 9, 13, 9, 0).getTime();
    expect(parkLine({ probe: { kind: "work", issue: "41" }, since: tuesday }, NOW)).toBe("waiting for #41 since Tuesday");
    expect(parkLine({ probe: { kind: "work-pr", pr: 41 }, since: tuesday }, NOW)).toBe("waiting for pull request #41 since Tuesday");
    expect(parkLine({ probe: { kind: "base", branch: "main" }, since: tuesday }, NOW)).toBe("waiting for main's checks since Tuesday");
    const park: Park = { probe: { kind: "work", issue: "8" }, since: tuesday, auto: true, back: "plan", title: "Add a health endpoint", url: "https://github.com/acme/widgets/issues/7" };
    expect(parkView("7", park, NOW)).toEqual({ issue: "7", probe: { kind: "work", issue: "8" }, since: tuesday, line: "waiting for #8 since Tuesday", what: "#8", auto: true, back: "plan", title: "Add a health endpoint", url: "https://github.com/acme/widgets/issues/7" });
  });
});
