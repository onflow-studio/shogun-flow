import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import { type DispatchPlan, planDispatch } from "../src/core/dispatcher.ts";
import type { Issue } from "../src/core/types.ts";
import { dispatchLine, errorText, eventLine, expected, FileLog, formatEntry, isExpected, isQuiet, SAME_ERROR_MS, tailLog } from "../src/log.ts";
import { statusLog } from "../src/main.ts";

const issue = (id: string): Issue => ({ id, title: `issue ${id}`, labels: [], url: "" }) as unknown as Issue;
const plan = (p: Partial<DispatchPlan> = {}): DispatchPlan => ({ mode: "live", start: [], planning: [], waiting: [], free: 1, held: null, ...p });

describe("the daemon's log", () => {
  it("keeps one line and no stack of an error to be expected, not the same one again within the hour, and nothing of a quiet one", () => {
    const path = join(mkdtempSync(join(tmpdir(), "shogun-log-")), "daemon.log");
    let now = 1_700_000_000_000;
    const log = new FileLog(path, () => new Date(now));
    const away = () => expected(new TypeError("fetch failed"));
    expect(errorText(away())).toBe("fetch failed");
    // A pass a minute for two hours, two projects on a tracker out of reach.
    for (let minute = 0; minute < 120; minute++) {
      now += 60_000;
      log.error("dispatch: acme/widgets", away());
      log.error("dispatch: acme/gadgets", away());
      log.error("dispatch: acme/widgets", expected(new Error("gh issue list: GitHub calls are paused: github.com cannot be reached, trying again shortly"), true));
    }
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    expect(lines.every((l) => !l.startsWith("    "))).toBe(true);
    expect(lines.filter((l) => l.endsWith("error: dispatch: acme/widgets: fetch failed"))).toHaveLength(2);
    expect(lines.filter((l) => l.endsWith("error: dispatch: acme/gadgets: fetch failed"))).toHaveLength(2);
    expect(lines).toHaveLength(4);
    expect(120 * 60_000).toBe(2 * SAME_ERROR_MS);
    // Another error from the same place in between, and the expected one is a line again; any other error keeps its stack.
    log.error("dispatch: acme/widgets", new Error("no such label"));
    log.error("dispatch: acme/widgets", away());
    const after = readFileSync(path, "utf8").trimEnd().split("\n");
    expect(after.filter((l) => l.endsWith("error: dispatch: acme/widgets: fetch failed"))).toHaveLength(3);
    expect(after.some((l) => /^ {4}at /.test(l))).toBe(true);
    expect([isExpected(away()), isQuiet(away()), isQuiet(expected(new Error("x"), true)), isExpected(new Error("x")), isQuiet("x")]).toEqual([true, false, true, false, false]);
  });

  it("appends one timestamped line per entry, the rest of an entry indented under it", () => {
    const dir = mkdtempSync(join(tmpdir(), "shogun-log-"));
    const path = join(dir, "deeper", "daemon.log");
    let t = 0;
    const log = new FileLog(path, () => new Date(1_700_000_000_000 + 1000 * t++));
    log.line("started shogun-flow 0.9.0 on port 4700");
    log.line("dispatch: acme/widgets nothing ready");
    log.error("monitor: acme/widgets", new Error("gh: timed out"));
    const text = readFileSync(path, "utf8");
    const lines = text.split("\n");
    expect(lines[0]).toBe("2023-11-14T22:13:20.000Z started shogun-flow 0.9.0 on port 4700");
    expect(lines[1]).toBe("2023-11-14T22:13:21.000Z dispatch: acme/widgets nothing ready");
    expect(lines[2]).toBe("2023-11-14T22:13:22.000Z error: monitor: acme/widgets: gh: timed out");
    expect(lines[3]).toMatch(/^ {4}at /);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("an error's text is its message and its frames; anything else is said as it is", () => {
    const text = errorText(new Error("no"));
    expect(text.split("\n")[0]).toBe("no");
    expect(text.split("\n").length).toBeGreaterThan(1);
    expect(errorText("plain")).toBe("plain");
    expect(formatEntry(new Date(0), "a\nb")).toBe("1970-01-01T00:00:00.000Z a\n    b\n");
  });

  it("tails the last entries, each with its indented lines, and nothing when there is no file", () => {
    const dir = mkdtempSync(join(tmpdir(), "shogun-log-"));
    const path = join(dir, "daemon.log");
    expect(tailLog(path)).toEqual([]);
    const entries = Array.from({ length: 30 }, (_, i) => (i === 27 ? `${i} error\n    at frame one\n    at frame two` : `${i} line`));
    writeFileSync(path, `${entries.join("\n")}\n`);
    const tail = tailLog(path, 20);
    expect(tail[0]).toBe("10 line");
    expect(tail.filter((l) => !l.startsWith("    "))).toHaveLength(20);
    expect(tail).toContain("    at frame two");
    expect(tail.at(-1)).toBe("29 line");
    expect(tailLog(path, 1)).toEqual(["29 line"]);
  });

  it("status says the last lines, or that there is no log yet", () => {
    const dir = mkdtempSync(join(tmpdir(), "shogun-log-"));
    const path = join(dir, "daemon.log");
    expect(statusLog(path)).toContain(`no log yet at ${path}`);
    writeFileSync(path, "one\ntwo\n");
    const said = statusLog(path);
    expect(said).toContain(`the last 2 lines of ${path}:`);
    expect(said).toContain("  one\n  two");
  });

  it("writes a line for every event the daemon decides, but the agent's chatter", () => {
    expect(eventLine("acme/widgets", "f937bdd5-1234", "shogun", "run.start", "#42 fix it · builder@abc · prompts off")).toBe("acme/widgets run f937bdd5 shogun run.start: #42 fix it · builder@abc · prompts off");
    expect(eventLine("acme/widgets", null, "daemon", "machine.slept", "the machine slept 6 h")).toBe("acme/widgets daemon machine.slept: the machine slept 6 h");
    for (const type of ["review.start", "pr.merged", "fix.start", "tracker", "status", "sweep", "monitor.error", "dispatch.held", "turn.end", "session.end", "card"]) expect(eventLine("p", "r", "shogun", type, "x"), type).not.toBeNull();
    for (const type of ["tool", "prompt", "note", "background", "spool.read", "project.serve"]) expect(eventLine("p", "r", "agent", type, "x"), type).toBeNull();
    expect(eventLine("p", null, "shogun", "sweep", "a\n  b")).toBe("p shogun sweep: a · b");
  });

  it("hangs on the database: an event written is a line, in the order written", () => {
    const db = new Db(":memory:");
    const lines: string[] = [];
    db.onEvent = (project, runId, actor, type, summary) => {
      const line = eventLine(project, runId, actor, type, summary);
      if (line) lines.push(line);
    };
    db.addEvent("acme/widgets", null, "dispatcher", "dispatch.held", "held: load 3 per core (limit 2)");
    db.addEvent("acme/widgets", "run-1", "agent", "tool", "Read a file");
    db.addEvent("acme/widgets", "run-1", "shogun", "status", "working → done");
    expect(lines).toEqual(["acme/widgets dispatcher dispatch.held: held: load 3 per core (limit 2)", "acme/widgets run run-1 shogun status: working → done"]);
    db.close();
  });

  it("says an issue to plan waits to be planned, and what holds it afterwards", () => {
    const toPlan = [{ ...issue("ENG-133"), blockedBy: ["ENG-126", "ENG-127"] }, issue("ENG-140")];
    const line = dispatchLine([{ project: "p", plan: planDispatch({ mode: "live", cap: 3, ready: [], toPlan, live: ["a", "b", "c"] }), live: 3, cap: 3 }]);
    expect(line).toBe("dispatch: p ENG-133 to plan once a place is free (then waits for ENG-126, ENG-127) · ENG-140 the cap of 3 is reached · 3 of 3 working");
  });

  it("says what a dispatch pass decided for every project in one line", () => {
    const line = dispatchLine([
      { project: "shogun-flow", plan: plan(), live: 0, cap: 2 },
      { project: "acme", plan: plan({ waiting: [{ issue: issue("204"), reason: "waits for #331" }] }), live: 0, cap: 1 },
      { project: "widgets", plan: plan({ waiting: [{ issue: issue("9"), reason: "the cap of 1 is reached" }] }), live: 1, cap: 1 },
    ]);
    expect(line).toBe("dispatch: shogun-flow nothing ready · acme #204 waits for #331 · widgets #9 the cap of 1 is reached · 1 of 1 working");
    expect(dispatchLine([{ project: "p", plan: plan({ start: [issue("7"), issue("8")], planning: ["8"] }), live: 1, cap: 3 }])).toBe("dispatch: p starts #7, #8 (plan) · 1 of 3 working");
    expect(dispatchLine([{ project: "p", plan: plan({ mode: "dry", start: [issue("7")] }), live: 0, cap: 3 }])).toBe("dispatch: p off, would start #7");
    // Runs waiting for the owner hold no place, and the line says so instead of counting them as working.
    expect(dispatchLine([{ project: "p", plan: plan({ start: [issue("7")] }), live: 2, waiting: 4, cap: 6 }])).toBe("dispatch: p starts #7 · 2 of 6 working, 4 waiting for you");
    expect(dispatchLine([{ project: "p", plan: plan(), live: 0, waiting: 6, cap: 6 }])).toBe("dispatch: p 0 of 6 working, 6 waiting for you");
    expect(dispatchLine([{ project: "p", plan: plan({ mode: "dry" }), live: 0, cap: 3 }])).toBe("dispatch: p off");
    expect(dispatchLine([{ project: "p", plan: plan(), live: 0, cap: 3, error: "gh: not logged in" }])).toBe("dispatch: p could not read its issues: gh: not logged in");
    expect(dispatchLine([])).toBe("dispatch: no project served");
  });
});
