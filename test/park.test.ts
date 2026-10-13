import { describe, expect, it } from "vitest";
import { PARK_ASK_MS, PROBE_EVERY_MS, parkLine, parkStale, parkView, parseWait, probeDue, probeResult, probeText, type Park } from "../src/core/park.ts";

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

  it("says each probe in a few words", () => {
    expect(probeText({ kind: "date", until: new Date(2026, 9, 20).getTime() })).toBe("20 Oct");
    expect(probeText({ kind: "url", url: "https://a.example.com/x" })).toBe("https://a.example.com/x");
    expect(probeText({ kind: "package", name: "widgets", version: "1.2.3" })).toBe("widgets 1.2.3 on the registry");
    expect(probeText({ kind: "issue", repo: "acme/widgets", number: 12 })).toBe("acme/widgets#12 closed");
    expect(probeText({ kind: "pr", repo: "acme/widgets", number: 34 })).toBe("acme/widgets PR 34 merged");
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
});

describe("the line the board says", () => {
  it("names what it waits for and since when, a weekday within the week, else the date", () => {
    const tuesday = new Date(2026, 9, 13, 9, 0).getTime();
    expect(parkLine({ probe: { kind: "package", name: "w", version: "1.2.3" }, since: tuesday }, NOW)).toBe("waiting for w 1.2.3 on the registry since Tuesday");
    expect(parkLine({ probe: { kind: "url", url: "https://x" }, since: NOW - 10 * DAY }, NOW)).toBe("waiting for https://x since 3 Oct");
    expect(parkLine({ probe: { kind: "date", until: new Date(2026, 9, 20).getTime() }, since: tuesday }, NOW)).toBe("waiting until 20 Oct");
    expect(parkView("7", { probe: { kind: "url", url: "https://x" }, since: tuesday }, NOW)).toEqual({ issue: "7", probe: { kind: "url", url: "https://x" }, since: tuesday, line: "waiting for https://x since Tuesday", what: "https://x" });
  });
});
