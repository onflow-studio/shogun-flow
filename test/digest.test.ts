import { describe, expect, it } from "vitest";
import { DIGEST_LINES, digestDue, digestEventText, digestLabel, digestLines, digestText, digestView, type DigestInput } from "../src/digest.ts";

const H = 3_600_000;
const now = new Date(2026, 9, 13, 18, 30).getTime();
const name = (p: string) => p.slice(p.indexOf("/") + 1);
const ev = (project: string, type: string, summary: string, ago = H) => ({ project, ts: now - ago, type, summary });
const card = (id: number, project: string, question: string, ago = H) => ({ id, project, kind: "ask" as const, question, ts: now - ago });

const base = (): DigestInput => ({ since: now - 12 * H, now, events: [], cards: [], stalls: [], accounts: [], name });

describe("the digest", () => {
  it("says what shipped, what is stuck, what waits for the owner with each card's address, and the headroom", () => {
    const d = digestView({
      ...base(),
      events: [
        ev("acme/widgets", "pr.merged", "pull request #41 merged (squash): reviewed, green, no conflicts", 2 * H),
        ev("acme/widgets", "pr.merged", "pull request #43 merged", 1.5 * H),
        ev("acme/gadgets", "pr.merged", "pull request #100 merged by the owner", H),
        ev("acme/gadgets", "deploy.live", "pull request #100 is live: deploy 7 finished 12 min after the merge", 0.5 * H),
        // Outside the window: yesterday's merge is not news.
        ev("acme/widgets", "pr.merged", "pull request #9 merged", 20 * H),
      ],
      cards: [card(12, "acme/widgets", "Which table should the report use?\nmore detail", 3 * H), card(15, "acme/tools", "PR #5 is red on main's own test. Fix main first, or merge anyway?", H)],
      stalls: [{ project: "acme/tools", reason: "Claude's usage limit, resumes ~20:00" }],
      accounts: [
        { name: "main", agent: "claude", headroom: 0.62, exhausted: false, resetsAt: null },
        { name: "spare", agent: "claude", headroom: 0, exhausted: true, resetsAt: new Date(2026, 9, 13, 20, 0).getTime() },
      ],
    });
    expect(d).not.toBeNull();
    expect(d!.lines.map((l) => l.text)).toEqual([
      "Shipped: 3 merges: widgets #41, #43 · gadgets #100; 1 deploy live",
      "Stuck: tools, Claude's usage limit, resumes ~20:00",
      "2 decisions waiting on you",
      "widgets: Which table should the report use?",
      "tools: PR #5 is red on main's own test. Fix main first, or merge anyway?",
      "Headroom: main 62% left, spare out until 20:00",
    ]);
    expect(d!.lines[2]!.href).toBe("#/inbox");
    expect(d!.lines[3]!.href).toBe("#/inbox/12");
    expect(d!.lines[4]!.href).toBe("#/inbox/15");
    expect(d!.lines[5]!.href).toBeUndefined();
    // The phone gets the text alone; the event keeps the addresses in parentheses, and the board reads them back.
    expect(digestText(d!).split("\n")[3]).toBe("widgets: Which table should the report use?");
    expect(digestEventText(d!).split("\n")[3]).toBe("widgets: Which table should the report use? (#/inbox/12)");
    expect(digestLines(digestEventText(d!))).toEqual(d!.lines);
  });

  it("is nothing on an empty window, headroom or not; stalls alone or cards alone are a digest", () => {
    expect(digestView(base())).toBeNull();
    expect(digestView({ ...base(), accounts: [{ name: "main", agent: "claude", headroom: 1, exhausted: false, resetsAt: null }] })).toBeNull();
    expect(digestView({ ...base(), stalls: [{ project: "acme/widgets", reason: "nothing has moved for 45 min" }] })!.lines.map((l) => l.text)).toEqual(["Shipped: nothing", "Stuck: widgets, nothing has moved for 45 min"]);
    expect(digestView({ ...base(), cards: [card(3, "acme/widgets", "Keep the old name?")] })!.lines.map((l) => l.text)).toEqual(["Shipped: nothing", "1 decision waiting on you", "widgets: Keep the old name?"]);
    // The owner's own task is no decision and never goes to the phone: alone it makes no digest, beside one no line.
    const task = { id: 4, project: "acme/widgets", kind: "task" as const, question: "#120 Rotate the keys\nis yours", ts: now - H };
    expect(digestView({ ...base(), cards: [task] })).toBeNull();
    expect(digestView({ ...base(), cards: [card(3, "acme/widgets", "Keep the old name?"), task] })!.lines.map((l) => l.text)).toEqual(["Shipped: nothing", "1 decision waiting on you", "widgets: Keep the old name?"]);
    expect(digestView({ ...base(), events: [ev("acme/widgets", "deploy.failed", "deploy 9 failed carrying #41: https://example.com/run/9")] })!.lines.map((l) => l.text)).toEqual(["1 deploy failed: see Done"]);
  });

  it("keeps to ten lines: many cards fold into one line with how many more, and stalls past three into one", () => {
    const cards = Array.from({ length: 12 }, (_, i) => card(i + 1, "acme/widgets", `Question ${i + 1}?`, (12 - i) * 60_000));
    const stalls = Array.from({ length: 5 }, (_, i) => ({ project: "acme/tools", reason: `reason ${i + 1}` }));
    const d = digestView({ ...base(), cards, stalls, accounts: [{ name: "main", agent: "claude", headroom: 0.5, exhausted: false, resetsAt: null }] })!;
    expect(d.lines).toHaveLength(DIGEST_LINES);
    expect(d.lines.map((l) => l.text).slice(0, 5)).toEqual(["Shipped: nothing", "Stuck: tools, reason 1", "Stuck: tools, reason 2", "Stuck: tools, reason 3", "and 2 more stalls"]);
    expect(d.lines[5]!.text).toBe("12 decisions waiting on you");
    expect(d.lines[8]!.text).toMatch(/and 9 more$/);
    expect(d.lines[8]!.href).toBe("#/inbox");
    expect(d.lines[9]!.text).toBe("Headroom: main 50% left");
    // An account nobody measured yet is said so, never as a number.
    expect(digestView({ ...base(), cards, stalls, accounts: [{ name: "main", agent: "claude", headroom: 0.5, exhausted: false, resetsAt: null, heardAt: null }] })!.lines[9]!.text).toBe("Headroom: main not measured yet");
  });

  it("is due once per slot when it is on, under the machine's clock", () => {
    const config = { on: true, at: "08:30, 18:30" };
    expect(digestDue({ ...config, on: false }, new Date(2026, 9, 13, 9, 0), null)).toBeNull();
    expect(digestDue(config, new Date(2026, 9, 13, 8, 0), null)).toBeNull();
    const morning = digestDue(config, new Date(2026, 9, 13, 8, 31), null);
    expect(morning).toBe("2026-10-13 08:30");
    expect(digestDue(config, new Date(2026, 9, 13, 12, 0), morning)).toBeNull();
    expect(digestDue(config, new Date(2026, 9, 13, 18, 45), morning)).toBe("2026-10-13 18:30");
    // A missed slot is not made up the next day; a wrong text is never due.
    expect(digestDue(config, new Date(2026, 9, 14, 7, 0), "2026-10-13 18:30")).toBeNull();
    expect(digestDue({ on: true, at: "noon" }, new Date(2026, 9, 13, 12, 0), null)).toBeNull();
  });

  it("labels the latest digest by when it was written", () => {
    const at = new Date(2026, 9, 13, 8, 30).getTime();
    expect(digestLabel(at, new Date(2026, 9, 13, 10, 0).getTime())).toBe("this morning's digest");
    expect(digestLabel(new Date(2026, 9, 13, 18, 30).getTime(), new Date(2026, 9, 13, 20, 0).getTime())).toBe("this evening's digest");
    expect(digestLabel(at, new Date(2026, 9, 14, 7, 0).getTime())).toBe("yesterday morning's digest");
    expect(digestLabel(at, new Date(2026, 9, 20, 7, 0).getTime())).toMatch(/^the digest of /);
  });
});
