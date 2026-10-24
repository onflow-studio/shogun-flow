import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import type { Run } from "../src/core/types.ts";
import { FEED_PER_RUN, FEED_TYPES, feedItems, feedView, groupOf, modelName, modelText, sumTools, teamView, whenText } from "../src/team.ts";
import { filterFeed, foldItems, togglePick } from "../src/web/team.ts";

const P = "acme/widgets";

function run(id: string, role: string, over: Partial<Run> = {}): Run {
  const now = Date.now();
  return {
    id, project: P, issue: id.replace(/\D/g, "") || "1", title: `issue ${id}`, url: `https://github.com/${P}/issues/1`, role, role_version: "v1", agent: "claude", status: "done", stage: null, pr: null,
    branch: `shogun/${id}`, workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now - 3_600_000, ended_at: now - 60_000,
    last_event_at: now - 60_000, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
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

describe("model names", () => {
  it("says a model by its short name, the default with what ran", () => {
    expect(modelName("claude-opus-4-1-20250805")).toBe("opus 4.1");
    expect(modelName("claude-sonnet-4-5")).toBe("sonnet 4.5");
    expect(modelName("claude-opus-5-5[1m]")).toBe("opus 5.5[1m]");
    expect(modelName("claude-3-5-sonnet-latest")).toBe("sonnet 3.5");
    expect(modelName("opus")).toBe("opus");
    expect(modelName("gpt-5-codex")).toBe("gpt-5-codex");
    expect(modelText("claude-haiku-4-5-20251001", "claude-opus-4-1")).toBe("haiku 4.5");
    expect(modelText(null, "claude-opus-4-1-20250805")).toBe("default (opus 4.1)");
    expect(modelText(null, null)).toBe("default");
  });
});

describe("teamView", () => {
  const config = ConfigSchema.parse({});

  it("matches each role's numbers to its runs in the database", () => {
    const db = fixture();
    const team = teamView({ roles: ROLES, off: ["notes"], config, stats: db.roleStats(P) });
    const card = (name: string) => team.groups.flatMap((g) => g.roles).find((r) => r.name === name)!;
    expect(card("builder")).toMatchObject({ live: 1, runs: 4, finished: 3, success: 2 / 3, touchesPerRun: 3 / 4, agent: "claude", model: "default (sonnet)" });
    expect(card("reviewer")).toMatchObject({ live: 0, runs: 1, finished: 1, success: 0, touchesPerRun: 0, model: "opus" });
    expect(card("planner")).toMatchObject({ live: 0, runs: 0, success: null, touchesPerRun: null, model: "default" });
    expect(card("audit")).toMatchObject({ agent: "codex", when: "every hour", on: "every 1h" });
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
  it("brings the live and recent runs with what they said and did, newest first", () => {
    const db = fixture();
    db.insertRun(run("old1", "builder", { ended_at: Date.now() - 3 * 86_400_000, last_event_at: Date.now() - 3 * 86_400_000 }));
    db.addEvent(P, "b4", "shogun", "status", "starting → working");
    db.addEvent(P, "b4", "agent", "prompt", "<task-notification> a background task finished");
    db.addEvent(P, "b4", "agent", "tool", "Read: src/app.ts");
    db.addEvent(P, "b4", "agent", "tool", "Edit: src/app.ts");
    db.addEvent(P, "b4", "agent", "tool", "Edit: src/api.ts");
    db.addEvent(P, "b4", "agent", "tool", "Bash: pnpm test");
    db.addEvent(P, "b4", "agent", "note", "writing the tests");
    db.addEvent(P, "b4", "agent", "pr", "pull request #12");
    db.addEvent(P, "b4", "owner", "mode", "went live");
    const feed = feedView(db.runFeed(P, Date.now() - 86_400_000, FEED_TYPES, FEED_PER_RUN));
    expect(feed[0]!.run.id).toBe("b4");
    expect(feed[0]!.ending).toBeNull();
    expect(feed[0]!.items.map((e) => [e.kind, e.text])).toEqual([
      ["opened", "pull request #12"],
      ["note", "writing the tests"],
      ["tools", "read 1 file, edited 2 files, ran the tests"],
    ]);
    expect(feed.map((f) => f.run.id)).not.toContain("old1");
    expect(feed.map((f) => f.run.id)).not.toContain("x1");
    // Updates written later show on the next read.
    db.addEvent(P, "b4", "agent", "turn.end", "READY PR 12");
    expect(feedView(db.runFeed(P, Date.now() - 86_400_000, FEED_TYPES, FEED_PER_RUN))[0]!.items[0]).toMatchObject({ kind: "handed over", text: "pull request #12" });
  });

  it("says how an ended run ended, in History's words", () => {
    const db = fixture();
    db.insertRun(run("e1", "reviewer", { status: "done", outcome: "changes", pr: 12, ended_at: Date.now() - 60_000, last_event_at: Date.now() - 60_000 }));
    db.addEvent(P, "e1", "agent", "note", "reading the diff");
    const feed = feedView(db.runFeed(P, Date.now() - 86_400_000, FEED_TYPES, FEED_PER_RUN));
    expect(feed.find((f) => f.run.id === "e1")!.ending).toBe("changes asked");
  });

  it("reads like the agent's words: no plumbing, questions and pull requests in plain words", () => {
    const e = (id: number, type: string, summary: string) => ({ id, ts: id * 1000, type, summary });
    const items = feedItems([
      e(9, "pr.merged", "pull request #12 merged (squash): the review passed, green, no conflicts"),
      e(8, "turn.end", "REVIEW CHANGES: the empty state is missing"),
      e(7, "turn.end", "<task-notification>done</task-notification>"),
      e(6, "card", "ask: which endpoint, the old one or the new one?"),
      e(5, "card", "idle: the session is quiet"),
      e(4, "tool", "Bash: git push"),
      e(3, "tool", "Bash: git commit -m fix"),
      e(2, "turn.end", "I added the empty state and its test.\nMore below."),
      e(1, "status", "starting → working"),
    ]);
    expect(items.map((i) => [i.kind, i.text])).toEqual([
      ["merged", "pull request #12"],
      ["sent back", "the empty state is missing"],
      ["asked", "which endpoint, the old one or the new one?"],
      ["tools", "committed, pushed"],
      ["said", "I added the empty state and its test.\nMore below."],
    ]);
    expect(FEED_TYPES).not.toContain("status");
    expect(FEED_TYPES).not.toContain("prompt");
  });

  it("says where triage parked an issue, its card's kind dropped", () => {
    const items = feedItems([{ id: 1, ts: 1000, type: "triage.waits", summary: "blocked: waits for #8: #7 needs #8's events table first" }]);
    expect(items.map((i) => [i.kind, i.text])).toEqual([["triaged", "parked: waits for #8: #7 needs #8's events table first"]]);
    expect(FEED_TYPES).toContain("triage.waits");
  });

  it("shows what a builder left to the owner", () => {
    const items = feedItems([{ id: 1, ts: 1000, type: "run.followup", summary: "follow-up for the owner: capture the help article's screenshot against the running app" }]);
    expect(items.map((i) => [i.kind, i.text])).toEqual([["note", "follow-up for the owner: capture the help article's screenshot against the running app"]]);
    expect(FEED_TYPES).toContain("run.followup");
  });

  it("sums tool calls up", () => {
    expect(sumTools(["Bash: pnpm typecheck", "Grep: feedView", "Read: a.ts", "Read: b.ts", "Read: a.ts"])).toBe("read 2 files, searched the code, ran the checks");
    expect(sumTools(["Bash: ls", "Bash: cat x", "WebFetch: https://example.com"])).toBe("looked on the web, ran 2 commands");
  });

  it("filters by the picked role chips", () => {
    const db = fixture();
    const feed = feedView(db.runFeed(P, Date.now() - 86_400_000, FEED_TYPES));
    expect(filterFeed(feed, []).length).toBe(feed.length);
    expect(filterFeed(feed, ["reviewer"]).map((f) => f.run.id)).toEqual(["r1"]);
    expect(togglePick(togglePick([], "reviewer"), "reviewer")).toEqual([]);
    const items = [1, 2, 3, 4, 5];
    expect(foldItems(items, false)).toEqual({ shown: [1, 2, 3], folded: 2 });
    expect(foldItems(items, true)).toEqual({ shown: items, folded: 0 });
  });
});

describe("when a role runs", () => {
  it("says it in plain words from its trigger", () => {
    const team = teamView({ roles: ROLES, off: [], config: ConfigSchema.parse({}), stats: [] });
    const when = Object.fromEntries(team.groups.flatMap((g) => g.roles).map((r) => [r.name, r.when]));
    expect(when).toEqual({ planner: "plans the issues marked to plan", builder: "takes ready issues", reviewer: "after the builder", "ci-fixer": "when a pull request turns red", notes: "after merge", audit: "every hour" });
    expect(whenText(null)).toBe("on demand");
    expect(whenText({ kind: "every", ms: 1_800_000, text: "every 30m", idle: false })).toBe("every 30 minutes");
    expect(whenText({ kind: "every", ms: 7_200_000, text: "every 2h", idle: false })).toBe("every 2 hours");
    expect(whenText({ kind: "every", ms: 7_200_000, text: "every 2h when idle", idle: true })).toBe("every 2 hours, when idle");
  });
});
