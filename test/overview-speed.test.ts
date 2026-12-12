import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import { loadRoles } from "../src/core/roles.ts";
import type { Run } from "../src/core/types.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 20, 12);

function run(id: string, project: string, issue: number, over: Partial<Run> = {}): Run {
  return {
    id, project, issue: String(issue), title: `issue ${issue}`, url: `https://example.com/${project}/issues/${issue}`, role: "builder", role_version: "v1", agent: "claude", status: "done", stage: null, pr: null,
    branch: `shogun/${issue}`, workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: NOW - DAY, ended_at: NOW - DAY + 1000,
    last_event_at: NOW - DAY, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
  };
}

/** Two projects with runs in every state the overview reads: live, handed over, merged by the daemon and by the owner, touched. */
function seeded(file = ":memory:"): Db {
  const db = new Db(file);
  db.insertRun(run("w1", "acme/widgets", 1, { status: "working", ended_at: null, started_at: NOW - 1000, tokens_in: 10, tokens_out: 2, model: "m-new" }));
  db.insertRun(run("w2", "acme/widgets", 2, { outcome: "ready", pr: 12, ended_at: NOW - 5000, model: "m-old", started_at: NOW - 2 * DAY }));
  db.insertRun(run("w3", "acme/widgets", 3, { outcome: "ready", pr: 13, merged_at: NOW - 3000, ended_at: NOW - 4000, tokens_in: 7 }));
  db.insertRun(run("w4", "acme/widgets", 4, { role: "reviewer", status: "failed", ended_at: NOW - 9000 }));
  db.insertRun(run("w5", "acme/widgets", 5, { outcome: "ready", pr: 15, merged_at: NOW - 2000, ended_at: NOW - 2500 }));
  db.insertRun(run("g1", "acme/gadgets", 1, { outcome: "ready", pr: 3, merged_at: NOW - 1000, ended_at: NOW - 1500, started_at: NOW - 500, tokens_in: 100, tokens_cache_read: 5 }));
  db.addEvent("acme/widgets", "w3", "shogun", "pr.merged", "merged #13", NOW - 3000);
  db.addEvent("acme/widgets", "w5", "owner", "pr.merged", "merged #15", NOW - 2000);
  db.addEvent("acme/gadgets", "g1", "shogun", "pr.merged", "merged #3", NOW - 1000);
  db.addEvent("acme/widgets", "w3", "owner", "reply", "use the other table", NOW - 3500);
  db.addEvent("acme/widgets", "w4", "owner", "run.stop", "stopped", NOW - 9000);
  db.addEvent("acme/widgets", "w4", "owner", "answer", "report: read", NOW - 9000);
  db.addEvent("acme/gadgets", "g1", "owner", "keys", "enter", NOW - 1200);
  return db;
}

describe("the overview's reads", () => {
  it("answer what the slower reads answered", () => {
    const db = seeded();
    const by = db.tokensSinceBy(NOW - 2000);
    expect(by.get("acme/widgets")).toEqual(db.tokensSince(NOW - 2000, "acme/widgets"));
    expect(by.get("acme/gadgets")).toEqual({ input: 100, output: 0, cacheRead: 5, cacheWrite: 0 });
    expect(db.tokensSinceBy(NOW + 1).size).toBe(0);
    for (const p of ["acme/widgets", "acme/gadgets", "acme/none"]) expect(db.lastEnded(p)).toBe(db.recentRuns(1, p)[0]?.ended_at ?? null);
    expect(db.lastEnded("acme/widgets")).toBe(NOW - 2500);
    expect(db.autoMergedPrs(NOW - DAY, "acme/widgets")).toEqual([13]);
    expect(db.autoMergedPrs(NOW - 2500, "acme/widgets")).toEqual([]);
    expect(db.autoMergedPrs(NOW - DAY).sort()).toEqual([13, 3].sort());
    expect(db.followedRuns("acme/widgets").map((r) => r.id)).toEqual(["w2"]);
    expect(db.followedRuns().map((r) => r.id)).toEqual(["w2"]);
    expect(db.liveRuns("acme/widgets").map((r) => r.id)).toEqual(["w1"]);
    expect(db.touchStats(30, NOW, "acme/widgets")).toEqual({ days: 30, merged: 2, touches: 1 });
  });

  it("count each role's runs, the owner's touches on them and its newest model", () => {
    const db = seeded();
    expect(db.roleStats("acme/widgets")).toEqual([
      { role: "builder", runs: 4, live: 1, done: 3, failed: 0, stopped: 0, touches: 1, model: "m-new" },
      { role: "reviewer", runs: 1, live: 0, done: 0, failed: 1, stopped: 0, touches: 1, model: null },
    ]);
    expect(db.roleStats("acme/gadgets")).toEqual([{ role: "builder", runs: 1, live: 0, done: 1, failed: 0, stopped: 0, touches: 1, model: null }]);
    expect(db.roleStats("acme/none")).toEqual([]);
  });

  it("list the open cards, and with them the ones still being read only when asked", () => {
    const db = seeded();
    const open = db.openCard({ project: "acme/widgets", run_id: "w1", kind: "ask", question: "which table?" });
    const pending = db.openCard({ project: "acme/widgets", run_id: "w1", kind: "blocked", question: "no key", status: "pending" });
    db.openCard({ project: "acme/gadgets", run_id: "g1", kind: "suggestion", question: "build #4" });
    expect(db.openCards(undefined, "acme/widgets").map((c) => c.id)).toEqual([open.id]);
    expect(db.openCards(undefined, "acme/widgets", true).map((c) => c.id)).toEqual([open.id, pending.id]);
    expect(db.openCards("w1", undefined, true).map((c) => c.id)).toEqual([open.id, pending.id]);
    expect(db.openCards().map((c) => c.id)).toEqual([open.id]);
  });

  it("find the runs, cards and events by an index, on an older database too", () => {
    const file = join(mkdtempSync(join(tmpdir(), "shogun-index-")), "shogun.db");
    seeded(file).close();
    const raw = new DatabaseSync(file);
    const names = () => (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((r) => r.name);
    const made = ["runs_status", "runs_merged", "runs_project_pr", "runs_project_role", "runs_followed", "events_project_ts", "events_project_type", "cards_status", "cards_run"];
    expect(names()).toEqual(expect.arrayContaining(made));
    // A database from before the indexes: opening it makes them, and the reads that name one answer.
    for (const name of made) raw.exec(`DROP INDEX ${name}`);
    raw.close();
    const db = new Db(file);
    expect(db.followedRuns("acme/widgets").map((r) => r.id)).toEqual(["w2"]);
    expect(db.roleStats("acme/gadgets")).toHaveLength(1);
    db.close();
    const again = new DatabaseSync(file);
    const plan = (sql: string) => (again.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((r) => r.detail).join("; ");
    expect(plan("SELECT * FROM runs WHERE status IN ('working', 'idle') AND (NULL IS NULL OR project = NULL) ORDER BY started_at")).toContain("runs_status");
    expect(plan("SELECT * FROM cards WHERE kind != 'suggestion' AND status IN ('open', 'open') AND (NULL IS NULL OR project = NULL) ORDER BY id")).toContain("cards_status");
    expect(plan("SELECT * FROM runs WHERE merged_at >= 1 AND pr IS NOT NULL ORDER BY started_at")).toContain("runs_merged");
    again.close();
  }, 20_000);
});

describe("the role files", () => {
  it("are read again when one changes, and each load is a copy of its own", () => {
    const dir = mkdtempSync(join(tmpdir(), "shogun-roles-"));
    const repo = join(dir, "repo");
    mkdirSync(repo);
    const file = (description: string) => `---\nname: notes\ndescription: ${description}\non: after-merge\n---\nWrite the notes.\n`;
    writeFileSync(join(repo, "notes.md"), file("first"));
    const first = loadRoles(join(dir, "none"), repo);
    expect(first.map((r) => [r.name, r.description])).toEqual([["notes", "first"]]);
    // What a caller writes onto a role never reaches the next load.
    first[0]!.error = "refused";
    expect(loadRoles(join(dir, "none"), repo)[0]!.error).toBeNull();
    expect(loadRoles(join(dir, "none"), repo)[0]!.version).toBe(first[0]!.version);
    writeFileSync(join(repo, "notes.md"), file("second, longer"));
    const second = loadRoles(join(dir, "none"), repo);
    expect(second[0]!.description).toBe("second, longer");
    expect(second[0]!.version).not.toBe(first[0]!.version);
  });
});
