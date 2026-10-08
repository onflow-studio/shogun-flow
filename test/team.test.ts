import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import type { Run } from "../src/core/types.ts";
import { FEED_TYPES, feedView, groupOf, teamView } from "../src/team.ts";
import { filterFeed, togglePick, updateKind } from "../src/web/team.ts";

const P = "acme/widgets";

function run(id: string, role: string, over: Partial<Run> = {}): Run {
  const now = Date.now();
  return {
    id, project: P, issue: id.replace(/\D/g, "") || "1", title: `issue ${id}`, url: `https://github.com/${P}/issues/1`, role, role_version: "v1", agent: "claude", status: "done", stage: null, pr: null,
    branch: `shogun/${id}`, workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now - 3_600_000, ended_at: now - 60_000,
    last_event_at: now - 60_000, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, ...over,
  };
}

const role = (name: string, on?: string, extra = "") => parseRole(`${name}.md`, `---\nname: ${name}\n${on ? `on: ${on}\n` : ""}${extra}---\nDo the work`, "built-in");
const ROLES = [role("planner"), role("builder"), role("reviewer", undefined, "model: opus\n"), role("ci-fixer"), role("notes", "after-merge"), role("audit", "every 1h", "agent: codex\n")];

function fixture() {
  const db = new Db(":memory:");
  // Builder: 4 runs, 1 live, 2 done, 1 failed; the owner touched one twice and another once.
  db.insertRun(run("b1", "builder", { model: "sonnet" }));
  db.insertRun(run("b2", "builder"));
  db.insertRun(run("b3", "builder", { status: "failed" }));
  db.insertRun(run("b4", "builder", { status: "working", ended_at: null, last_event_at: Date.now() }));
  db.addEvent(P, "b1", "owner", "answer", "ask: yes");
  db.addEvent(P, "b1", "owner", "reply", "use the old endpoint");
  db.addEvent(P, "b3", "owner", "run.stop", "stopped");
  // Not touches: a report acknowledged, and shogun's own events.
  db.addEvent(P, "b2", "owner", "answer", "report: ok");
  db.addEvent(P, "b2", "shogun", "card", "ask: which one");
  // Reviewer: 1 stopped. Another project's runs count for nothing here.
  db.insertRun(run("r1", "reviewer", { status: "stopped" }));
  db.insertRun({ ...run("x1", "builder"), project: "acme/other" });
  return db;
}

describe("teamView", () => {
  const config = ConfigSchema.parse({});

  it("matches each role's numbers to its runs in the database", () => {
    const db = fixture();
    const team = teamView({ roles: ROLES, off: ["notes"], config, stats: db.roleStats(P) });
    const card = (name: string) => team.groups.flatMap((g) => g.roles).find((r) => r.name === name)!;
    expect(card("builder")).toMatchObject({ live: 1, runs: 4, finished: 3, success: 2 / 3, touchesPerRun: 3 / 4, agent: "claude", model: "sonnet" });
    expect(card("reviewer")).toMatchObject({ live: 0, runs: 1, finished: 1, success: 0, touchesPerRun: 0, model: "opus" });
    expect(card("planner")).toMatchObject({ live: 0, runs: 0, success: null, touchesPerRun: null, model: null });
    expect(card("audit")).toMatchObject({ agent: "codex", when: "every 1h" });
    expect(card("notes").off).toBe(true);
    expect(card("builder").off).toBe(false);
  });

  it("groups the roles by where they run, the owner on top", () => {
    const team = teamView({ roles: ROLES, off: [], config, stats: [] });
    expect(team.groups.map((g) => [g.key, g.roles.map((r) => r.name)])).toEqual([
      ["planning", ["planner"]],
      ["building", ["builder", "reviewer", "ci-fixer"]],
      ["after-merge", ["notes"]],
      ["scheduled", ["audit"]],
    ]);
    expect(team.owner).toEqual(["merging pull requests", "secrets", "production"]);
    expect(teamView({ roles: ROLES, off: [], config: ConfigSchema.parse({ merge: { auto: true } }), stats: [] }).owner[0]).toBe("merging what auto-merge leaves to you");
    expect(groupOf(role("idle"))).toBe("never");
  });
});

describe("the feed", () => {
  it("brings the live and recent runs with their latest updates, newest first", () => {
    const db = fixture();
    db.insertRun(run("old1", "builder", { ended_at: Date.now() - 3 * 86_400_000, last_event_at: Date.now() - 3 * 86_400_000 }));
    db.addEvent(P, "b4", "agent", "tool", "Bash: pnpm test");
    db.addEvent(P, "b4", "agent", "note", "writing the tests");
    db.addEvent(P, "b4", "agent", "pr", "pull request #12");
    db.addEvent(P, "b4", "owner", "mode", "went live");
    const feed = feedView(db.runFeed(P, Date.now() - 86_400_000, FEED_TYPES));
    expect(feed[0]!.run.id).toBe("b4");
    expect(feed[0]!.events.map((e) => e.type)).toEqual(["pr", "note", "tool"]);
    expect(feed.map((f) => f.run.id)).not.toContain("old1");
    expect(feed.map((f) => f.run.id)).not.toContain("x1");
    // Updates written later show on the next read.
    db.addEvent(P, "b4", "agent", "tool", "Edit: src/app.ts");
    expect(feedView(db.runFeed(P, Date.now() - 86_400_000, FEED_TYPES))[0]!.events[0]!.summary).toBe("Edit: src/app.ts");
  });

  it("filters by the picked role chips", () => {
    const db = fixture();
    const feed = feedView(db.runFeed(P, Date.now() - 86_400_000, FEED_TYPES));
    expect(filterFeed(feed, []).length).toBe(feed.length);
    expect(filterFeed(feed, ["reviewer"]).map((f) => f.run.id)).toEqual(["r1"]);
    expect(togglePick(togglePick([], "reviewer"), "reviewer")).toEqual([]);
    expect(updateKind("card")).toBe("question");
  });
});
