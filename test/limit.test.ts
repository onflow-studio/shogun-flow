import { describe, expect, it } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { limitLine, limitsByAgent, readLimit, resetTime, resumesAt } from "../src/core/limit.ts";

/** Noon today, local time: a reset time named by the clock lands today or tomorrow from here. */
const NOW = new Date(2026, 9, 10, 12, 0, 0, 0).getTime();
const HOUR = 3_600_000;
const at = (h: number, m = 0, days = 0) => new Date(2026, 9, 10 + days, h, m, 0, 0).getTime();

describe("a session stopped on the usage limit", () => {
  it("is read off Claude Code's screen, with the reset time", () => {
    const screen = "⏺ I will add the endpoint next.\n\n  You've hit your limit · resets 3pm (Europe/Madrid)\n\n────\n❯ \n────\n  ⏵⏵ bypass permissions on\n";
    expect(new ClaudeAgent().limit(screen, NOW)).toEqual({ what: "Claude's usage limit", resetsAt: at(15) });
    expect(readLimit("Claude usage limit reached. Your limit will reset at 11am (Europe/Madrid).", NOW, "Claude's usage limit")).toEqual({ what: "Claude's usage limit", resetsAt: at(11, 0, 1) });
  });

  it("is read off the turn's last text, with or without a reset time", () => {
    expect(readLimit("You've hit your limit", NOW, "Claude's usage limit")).toEqual({ what: "Claude's usage limit", resetsAt: null });
    expect(readLimit("Usage limit reached · resets in 2h 15m", NOW, "x")).toEqual({ what: "x", resetsAt: NOW + 2 * HOUR + 15 * 60_000 });
    expect(readLimit("Rate limit exceeded, resets at 23:30", NOW, "x")?.resetsAt).toBe(at(23, 30));
    expect(new CodexAgent().limit("You've hit your usage limit. Try again later.", NOW)).toEqual({ what: "Codex's usage limit", resetsAt: null });
  });

  it("never takes the agent resuming, or a builder's words, for a hit", () => {
    expect(readLimit("Your claude.ai usage limit has reset. Continue the task you were working on when the limit was reached; do not repeat work that is already complete.", NOW, "x")).toBeNull();
    expect(readLimit("Added a rate limit to the login endpoint and tests for it.", NOW, "x")).toBeNull();
    expect(readLimit("The 429 rate limit is retried with backoff.", NOW, "x")).toBeNull();
    expect(readLimit("READY PR 12", NOW, "x")).toBeNull();
    // Only the tail is read: a hit scrolled far up is not the session's state now.
    expect(readLimit(`You've hit your limit · resets 3pm\n${"working\n".repeat(20)}`, NOW, "x")).toBeNull();
  });

  it("reads clock times as the next such time, today or tomorrow", () => {
    expect(resetTime("resets 11am", NOW)).toBe(at(11, 0, 1));
    expect(resetTime("resets 12pm", NOW)).toBe(at(12, 0, 1));
    expect(resetTime("resets 12am", NOW)).toBe(at(0, 0, 1));
    expect(resetTime("resets at 3:45pm", NOW)).toBe(at(15, 45));
    expect(resetTime("resets 14:00", NOW)).toBe(at(14));
    expect(resetTime("resets 25:00", NOW)).toBeNull();
    expect(resetTime("resets soon", NOW)).toBeNull();
  });

  it("says it in one line everywhere", () => {
    expect(resumesAt(at(15), NOW)).toBe("~15:00");
    expect(resumesAt(at(11, 0, 1), NOW)).toBe("~11:00 tomorrow");
    expect(limitLine({ what: "Claude's usage limit", resetsAt: at(15) }, NOW)).toBe("Claude's usage limit, resumes ~15:00");
    expect(limitLine({ what: "Claude's usage limit", resetsAt: null }, NOW)).toBe("Claude's usage limit, no reset time given");
  });

  it("is one per agent across every run: the latest reset time, the earliest hit, the runs held", () => {
    const byAgent = limitsByAgent([
      { agent: "claude", what: "Claude's usage limit", resetsAt: at(15), since: NOW - HOUR, runs: 1 },
      { agent: "claude", what: "Claude's usage limit", resetsAt: null, since: NOW - 2 * HOUR, runs: 1 },
      { agent: "claude", what: "Claude's usage limit", resetsAt: at(16), since: NOW, runs: 1 },
      { agent: "codex", what: "Codex's usage limit", resetsAt: null, since: NOW, runs: 1 },
    ]);
    expect(byAgent.get("claude")).toEqual({ agent: "claude", what: "Claude's usage limit", resetsAt: at(16), since: NOW - 2 * HOUR, runs: 3 });
    expect(byAgent.get("codex")?.runs).toBe(1);
  });
});
