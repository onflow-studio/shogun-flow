import { describe, expect, it } from "vitest";
import { type ActivityKind, dayLabel, eventKind, isKind, summaryOf, typeName, who } from "../src/activity.ts";
import { Db } from "../src/core/db.ts";
import type { Run } from "../src/core/types.ts";
import { noteStart } from "../src/server/daemon.ts";
import { parseRoute } from "../src/web/route.ts";

function run(id: string, project: string, n: number, role = "builder"): Run {
  const now = Date.now();
  return {
    id, project, issue: String(n), title: `issue ${n}`, url: `https://github.com/${project}/issues/${n}`, role, role_version: "v1", agent: "claude", status: "working", stage: null, pr: null,
    branch: `shogun/${n}`, workdir: "/tmp/w", session: `sf-${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: now, ended_at: null,
    last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null,
  };
}

/** What a project's event log holds after a day: a run at work, a merge, the owner's and HR's changes, labels written. */
function day() {
  const db = new Db(":memory:");
  db.insertRun(run("aaaa0001", "acme/widgets", 7));
  db.insertRun(run("aaaa0002", "acme/widgets", 8, "reviewer"));
  db.insertRun(run("bbbb0001", "acme/gadgets", 7));
  db.addEvent("acme/widgets", "aaaa0001", "dispatcher", "run.start", "#7 issue 7 · builder@v1 · prompts off");
  db.addEvent("acme/widgets", "aaaa0001", "shogun", "tracker", "claimed #7: in progress");
  db.addEvent("acme/widgets", "aaaa0001", "agent", "tool", "Bash: pnpm test");
  db.addEvent("acme/widgets", "aaaa0002", "agent", "note", "the change reads well");
  db.addEvent("acme/widgets", "aaaa0001", "shogun", "card", "ask: which port?");
  db.addEvent("acme/widgets", "aaaa0001", "owner", "answer", "ask: 4700");
  db.addEvent("acme/widgets", "aaaa0001", "code-host", "pr.red", "checks on pull request #41 turned red");
  db.addEvent("acme/widgets", "aaaa0001", "owner", "pr.merged", "pull request #41 merged (squash) by the owner, green, no conflicts");
  db.addEvent("acme/widgets", null, "owner", "settings", "maxAgents=2");
  db.addEvent("acme/widgets", null, "hr", "role.add", "HR added role docs (after a merge) · .shogun/roles/docs.md, left uncommitted");
  db.addEvent("acme/widgets", null, "owner", "mode", "went live");
  db.addEvent("acme/widgets", null, "owner", "issues.mark", "queued #9 to build");
  db.addEvent("acme/gadgets", "bbbb0001", "shogun", "pr.merged", "pull request #3 merged (squash): the reviewer passed it, green, no conflicts");
  return db;
}

const lines = (rows: Array<{ actor: string; role: string | null; type: string; issue: string | null }>) => rows.map((e) => `${who(e)} ${e.type}${e.issue ? ` #${e.issue}` : ""}`);

describe("the activity of a project", () => {
  it("lists every event newest first, with who did it and its run's issue", () => {
    const { events, more } = day().activity(["acme/widgets"]);
    expect(more).toBe(false);
    expect(lines(events)).toEqual([
      "owner issues.mark",
      "owner mode",
      "hr role.add",
      "owner settings",
      "owner pr.merged #7",
      "code-host pr.red #7",
      "owner answer #7",
      "shogun card #7",
      "reviewer note #8",
      "builder tool #7",
      "shogun tracker #7",
      "dispatcher run.start #7",
    ]);
    expect(events[4]).toMatchObject({ title: "issue 7", run_id: "aaaa0001", project: "acme/widgets" });
  });

  it("keeps one kind", () => {
    const db = day();
    const kind = (k: ActivityKind) => lines(db.activity(["acme/widgets"], { kind: k }).events);
    expect(kind("prs")).toEqual(["owner pr.merged #7", "code-host pr.red #7"]);
    expect(kind("merges")).toEqual(["owner pr.merged #7"]);
    expect(kind("cards")).toEqual(["owner answer #7", "shogun card #7"]);
    expect(kind("settings")).toEqual(["owner mode", "hr role.add", "owner settings"]);
    expect(kind("labels")).toEqual(["owner issues.mark", "shogun tracker #7"]);
    expect(kind("runs")).toEqual(["reviewer note #8", "builder tool #7", "dispatcher run.start #7"]);
    expect(kind("daemon")).toEqual([]);
  });

  it("leaves the daemon's plumbing out of everything, and keeps it under daemon", () => {
    const db = new Db(":memory:");
    db.insertRun(run("cccc0001", "acme/widgets", 4));
    db.addEvent("acme/widgets", null, "shogun", "project.serve", "serving acme/widgets from /home/alex/code/widgets");
    db.addEvent("acme/widgets", "cccc0001", "shogun", "spool.read", "2 signals sent while the daemon was away");
    db.addEvent("acme/widgets", "cccc0001", "shogun", "cleanup", "removed /home/alex/code/widgets/.shogun/worktrees/issue-4");
    expect(db.activity(["acme/widgets"]).events).toEqual([]);
    expect(lines(db.activity(["acme/widgets"], { kind: "daemon" }).events)).toEqual(["shogun cleanup #4", "shogun spool.read #4", "shogun project.serve"]);
    expect(db.activity(["acme/widgets"], { kind: "runs" }).events).toEqual([]);
    db.addEvent("acme/widgets", "cccc0001", "shogun", "status", "working → done");
    expect(lines(db.activity(["acme/widgets"]).events)).toEqual(["shogun status #4"]);
  });

  it("keeps the daemon's events an owner wants in everything", () => {
    const db = new Db(":memory:");
    db.addEvent("acme/widgets", null, "shogun", "project.serve", "serving acme/widgets from /home/alex/code/widgets");
    db.addEvent("acme/widgets", null, "daemon", "machine.slept", "the machine slept 6 h");
    db.addEvent("acme/widgets", null, "shogun", "sweep", "kept 30 days: removed 4 run folders");
    noteStart(db, ["acme/widgets"], { version: "0.4.0", service: true });
    expect(lines(db.activity(["acme/widgets"]).events)).toEqual(["shogun service.installed", "shogun version.started", "shogun sweep", "daemon machine.slept"]);
    expect(db.activity(["acme/widgets"], { kind: "daemon" }).events).toHaveLength(5);
    expect(db.activity(["acme/widgets"], { kind: "runs" }).events).toEqual([]);
  });

  it("says a new version and the service once each, as they change", () => {
    const db = new Db(":memory:");
    const said = () => db.activity(["acme/widgets"]).events.map((e) => e.summary);
    noteStart(db, ["acme/widgets"], { version: "0.4.0", service: false });
    expect(said()).toEqual(["shogun-flow 0.4.0 started"]);
    noteStart(db, ["acme/widgets"], { version: "0.4.0", service: false });
    expect(said()).toHaveLength(1);
    noteStart(db, ["acme/widgets"], { version: "0.5.0", service: true });
    noteStart(db, ["acme/widgets"], { version: "0.5.0", service: false });
    expect(said()).toEqual(["shogun-flow no longer starts at login", "shogun-flow starts at login now", "shogun-flow 0.5.0 started, was 0.4.0", "shogun-flow 0.4.0 started"]);
  });

  it("finds an issue's or a pull request's number, whole", () => {
    const db = new Db(":memory:");
    db.insertRun({ ...run("dddd0001", "acme/widgets", 125), pr: 130 });
    db.insertRun(run("dddd0002", "acme/widgets", 1250));
    db.addEvent("acme/widgets", "dddd0001", "agent", "tool", "Bash: pnpm test");
    db.addEvent("acme/widgets", "dddd0002", "agent", "tool", "Bash: pnpm build");
    db.addEvent("acme/widgets", null, "owner", "issues.mark", "queued #125 to build");
    db.addEvent("acme/widgets", null, "shogun", "cleanup", "removed .shogun/worktrees/issue-125");
    db.addEvent("acme/widgets", null, "owner", "pr.merged", "pull request #130 merged");
    db.addEvent("acme/widgets", null, "owner", "issues.mark", "queued #12 to build");
    const q = (text: string) => db.activity(["acme/widgets"], { q: text }).events.map((e) => e.summary);
    expect(q("#125")).toEqual(["queued #125 to build", "Bash: pnpm test"]);
    expect(q("125")).toEqual(q("#125"));
    expect(q("#130")).toEqual(["pull request #130 merged", "Bash: pnpm test"]);
    expect(q("#12")).toEqual(["queued #12 to build"]);
    expect(db.activity(["acme/widgets"], { kind: "daemon", q: "#125" }).events.map((e) => e.summary)).toEqual(["removed .shogun/worktrees/issue-125"]);
  });

  it("finds by summary, issue, role or actor, with the search's own % and _ taken literally", () => {
    const db = day();
    const q = (text: string) => lines(db.activity(["acme/widgets"], { q: text }).events);
    expect(q("PNPM")).toEqual(["builder tool #7"]);
    expect(q("#8")).toEqual(["reviewer note #8"]);
    expect(q("reviewer")).toEqual(["reviewer note #8"]);
    expect(q("hr")).toContain("hr role.add");
    expect(q("100%")).toEqual([]);
    expect(q("max_agents")).toEqual([]);
  });

  it("reads on past the rows shown, and says when there are more", () => {
    const db = day();
    const first = db.activity(["acme/widgets"], { limit: 5 });
    expect(first.more).toBe(true);
    const next = db.activity(["acme/widgets"], { limit: 10, before: first.events.at(-1)!.id });
    expect(next.more).toBe(false);
    expect([...first.events, ...next.events].map((e) => e.id)).toEqual(db.activity(["acme/widgets"]).events.map((e) => e.id));
  });

  it("spans the projects asked for, and none other", () => {
    const db = day();
    expect(lines(db.activity(["acme/widgets", "acme/gadgets"], { kind: "merges" }).events)).toEqual(["shogun pr.merged #7", "owner pr.merged #7"]);
    expect(db.activity(["acme/gadgets"]).events.map((e) => e.project)).toEqual(["acme/gadgets"]);
    expect(db.activity([])).toEqual({ events: [], more: false });
  });
});

describe("a row's summary", () => {
  const repo = "/home/alex/code/widgets";
  const home = "/home/alex";
  const shown = (summary: string, type = "cleanup", role: string | null = "builder") => summaryOf({ type, summary, role }, repo, home);

  it("reads paths relative to the repository, the repository as ., other paths from ~", () => {
    expect(shown("removed /home/alex/code/widgets/.shogun/worktrees/issue-125")).toBe("removed .shogun/worktrees/issue-125");
    expect(shown("serving acme/widgets from /home/alex/code/widgets", "project.serve")).toBe("serving acme/widgets from .");
    expect(shown("Read: /home/alex/code/widgets-old/a.ts")).toBe("Read: ~/code/widgets-old/a.ts");
    expect(shown("env file /home/alex/.shogun/env/widgets")).toBe("env file ~/.shogun/env/widgets");
    expect(summaryOf({ type: "note", summary: "no path here", role: null }, null, null)).toBe("no path here");
  });

  it("names the run's role on a status change", () => {
    expect(shown("working → done", "status")).toBe("builder: working → done");
    expect(shown("working → done", "status", null)).toBe("working → done");
  });
});

describe("type names", () => {
  it("names the merge line's steps in plain words, and leaves any other type as it is", () => {
    expect(["merge.wait", "merge.update", "merge.conflict", "fix.conflict", "pr.merged"].map(typeName)).toEqual(["in line", "updating branch", "conflict", "resolving conflict", "pr.merged"]);
  });
});

describe("kinds", () => {
  it("sorts every event type into one kind, runs being the rest", () => {
    expect(["pr.merged", "merge.refused", "pr", "fix.conflict"].map(eventKind)).toEqual(["prs", "prs", "prs", "prs"]);
    expect(["card", "card.dismissed", "answer", "notify.warn"].map(eventKind)).toEqual(["cards", "cards", "cards", "cards"]);
    expect(["settings", "mode", "hr.start", "role.change", "secret"].map(eventKind)).toEqual(["settings", "settings", "settings", "settings", "settings"]);
    expect(["tracker", "tracker.warn", "issues.unmark"].map(eventKind)).toEqual(["labels", "labels", "labels"]);
    expect(["run.start", "role.next", "status", "tool"].map(eventKind)).toEqual(["runs", "runs", "runs", "runs"]);
    expect(["project.serve", "spool.read", "cleanup", "import"].map(eventKind)).toEqual(["daemon", "daemon", "daemon", "daemon"]);
  });

  it("puts the daemon's events an owner wants under daemon too", () => {
    expect(["machine.slept", "service.installed", "service.removed", "version.started", "sweep"].map(eventKind)).toEqual(["daemon", "daemon", "daemon", "daemon", "daemon"]);
  });

  it("accepts only a known kind from the address", () => {
    expect([isKind("merges"), isKind("prs"), isKind("everything"), isKind(undefined)]).toEqual([true, true, false, false]);
    expect(parseRoute("#/p/acme/widgets/activity/merges")).toMatchObject({ project: "acme/widgets", view: "activity", id: "merges" });
    expect(parseRoute("#/activity")).toMatchObject({ project: null, view: "activity", unknown: null });
  });
});

describe("a day's line", () => {
  const now = new Date(2026, 9, 14, 9, 30).getTime();
  it("says today, yesterday, or the day's date", () => {
    expect(dayLabel(new Date(2026, 9, 14, 0, 5).getTime(), now)).toBe("today");
    expect(dayLabel(new Date(2026, 9, 13, 23, 59).getTime(), now)).toBe("yesterday");
    expect(dayLabel(new Date(2026, 9, 12, 12).getTime(), now)).toBe("Mon 12 Oct");
    expect(dayLabel(new Date(2025, 11, 31, 12).getTime(), now)).toBe("Wed 31 Dec 2025");
  });
});
