import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, shipped as written
import { noCommandRefusal } from "../bin/shogun-guard.mjs";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { Phone } from "../src/adapters/ntfy.ts";
import { auditIssues, newIssue, parkedAs } from "../src/audit.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { HrChat, type HrView, PmChat } from "../src/core/hr.ts";
import { type IssueProposal, parseProposals, PROPOSAL_CHOICES, proposalCardText } from "../src/core/proposals.ts";
import { loadRoles } from "../src/core/roles.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { Card, CodeHost, Issue, Run, Sessions, Tracker } from "../src/core/types.ts";
import { homePaths, loadHome, saveHome } from "../src/home.ts";
import { BUILT_IN_ROLES, HR_PROMPT, PM_PROMPT, repoPaths } from "../src/paths.ts";
import { secretStore } from "../src/secrets.ts";
import { pipelineView } from "../src/pipeline.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { FILING_WORDS, NEXT_FREE, nowView, pmBrief, type WhatsNextView, whatsNextView } from "../src/whatsnext.ts";

const P = "acme/widgets";
const tmp = () => mkdtempSync(join(tmpdir(), "shogun-next-"));
const issue = (id: string, title: string, over: Partial<Issue> = {}): Issue => ({ id, title, body: "", url: `https://example.com/acme/widgets/issues/${id}`, labels: [], ...over });
const ISSUES = [
  issue("10", "Add a health endpoint", { body: "Done when: GET /health answers 200.", labels: ["ready"] }),
  issue("11", "Rework the settings page", { body: "The page is slow.\n\n".repeat(60), labels: ["shogun:plan"] }),
  issue("12", "Fix the checkout total", { body: "## Done when\nthe total rounds to cents", labels: ["next"] }),
  issue("13", "Dark mode for the emails", { body: "" }),
];
const TRACKER = ConfigSchema.parse({}).tracker;

class FakeSessions implements Sessions {
  alive = new Map<string, { dead: boolean; exitStatus: number | null }>();
  sent: string[] = [];
  started: Array<{ name: string; cwd: string; script: string }> = [];
  start = async (name: string, cwd: string, script: string) => {
    this.started.push({ name, cwd, script });
    this.alive.set(name, { dead: false, exitStatus: null });
  };
  list = async () => this.alive;
  capture = async () => "";
  sendText = async (_: string, text: string) => void this.sent.push(`text:${text}`);
  sendKeys = async (_: string, keys: string[]) => void this.sent.push(`keys:${keys.join(",")}`);
  kill = async (name: string) => void this.alive.delete(name);
  attachCommand = (name: string) => `attach ${name}`;
}

/** A served project with both chats on the real API; the run manager a stub keeping suggestions as the real one does. */
function setup() {
  const home = tmp();
  const repo = tmp();
  const db = new Db(":memory:");
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  saveConfig(repo, config);
  saveHome({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: true, server: "https://ntfy.sh" } }, home);
  const store = secretStore({}, home);
  const sessions = new FakeSessions();
  const paths = repoPaths(repo);
  const roles = () => loadRoles(BUILT_IN_ROLES, paths.roles);
  const marked: string[] = [];
  const tracker = { kind: "github", setup: async () => [], open: async () => ISSUES, next: async () => [ISSUES[2]!], ready: async () => [], issue: async (id: string) => ISSUES.find((i) => i.id === id) ?? null, mark: async (id: string, as: string) => void marked.push(`${id} ${as}`), complete: async (id: string) => void marked.push(`${id} done`), label: async (id: string, label: string) => void marked.push(`${id} label ${label}`) } as unknown as Tracker;
  const key = (id: number) => `${P}:hr.proposal:${id}`;
  const proposalOf = (card: Pick<Card, "id">) => {
    const raw = db.setting(key(card.id));
    return raw ? (JSON.parse(raw) as IssueProposal) : null;
  };
  const proposals = () => db.suggestionCards(P).flatMap((card) => (proposalOf(card) ? [{ card, proposal: proposalOf(card)! }] : []));
  // What the run manager does with a chat turn's PROPOSE lines and the owner's answer, kept small: its own tests cover the rest.
  const runs = {
    goal: () => db.setting(`${P}:goal`) ?? "",
    proposals,
    proposalOf,
    propose: async (message: string) => {
      const made = parseProposals(message);
      for (const p of made) {
        const { question, detail } = proposalCardText(p, ISSUES.find((i) => i.id === p.issue)?.title ?? null);
        const card = db.openCard({ project: P, run_id: null, issue: p.issue, kind: "suggestion", question, detail, choices: PROPOSAL_CHOICES, recommended: 0, replace: false });
        db.setSetting(key(card.id), JSON.stringify(p));
        db.addEvent(P, null, "product-manager", "proposal", `product-manager proposes to ${p.what}: ${p.why}`);
      }
      return made;
    },
    acceptProposal: async (id: number, by: string) => {
      const p = proposalOf({ id })!;
      marked.push(`${p.issue} ${p.move === "build" ? "ready" : p.move}`);
      db.closeCard(id, "answered", "accept");
      db.addEvent(P, null, by, "proposal.accepted", `the owner accepted: ${p.what}`);
    },
    rejectProposal: (id: number, by: string) => {
      db.closeCard(id, "dismissed", "reject");
      db.addEvent(P, null, by, "proposal.rejected", `the owner rejected: ${proposalOf({ id })!.what}`);
    },
  } as unknown as RunManager;
  const common = {
    db,
    project: P,
    repo,
    dataDir: paths.data,
    agent: () => new ClaudeAgent(),
    model: () => config.agent.model,
    sessions,
    hookCommand: (e: string) => `hook ${e}`,
    guardCommand: "guard",
    env: (id: string) => ({ SHOGUN_RUN_ID: id, SHOGUN_PORT_FILE: homePaths(home).port }),
    unreadable: () => ["/secret/env-file"],
    changed: () => {},
  };
  const hr = new HrChat({ ...common, prompt: () => readFileSync(HR_PROMPT, "utf8"), hrCommand: "node shogun-hr.mjs" });
  const pm = new PmChat({
    ...common,
    prompt: () => readFileSync(PM_PROMPT, "utf8"),
    fill: async () => {
      const audit = auditIssues({ tracker: TRACKER, issues: ISSUES, live: [], next: ["12"], newIssue: newIssue(TRACKER, P) });
      return pmBrief({ goal: runs.goal(), issues: ISSUES, audit: audit.issues, next: ["12"], proposals: proposals().map((x) => x.proposal), canFile: true });
    },
    propose: async (message) => (await runs.propose(message, null)).map((p) => p.what),
  });
  const project: Served = { project: P, repo, baseBranch: "main", config, tracker, codeHost: { setup: async () => [] } as unknown as CodeHost, runs, roles, rolesDir: paths.roles, phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch), plan: null, hr, pm };
  const app = makeApi({
    token: "test-token",
    db,
    sessions,
    projects: () => [project],
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => loadHome(home).maxAgents,
    home: () => loadHome(home),
    saveHome: (c) => saveHome(c, home),
    reserve: async () => {},
    secrets: store,
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
  });
  const host = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
  const get = (path: string) => app.request(path, { headers: host });
  const post = (path: string, body: unknown = {}) => app.request(path, { method: "POST", headers: { ...host, "content-type": "application/json" }, body: JSON.stringify(body) });
  const p = `/api/p/${encodeURIComponent(P)}`;
  const pmId = () => JSON.parse(db.setting(`${P}:pm`)!).id as string;
  return { db, sessions, paths, get, post, p, pmId, marked, project, repo };
}

/** Waits for what a hook set going without awaiting it (the chat's suggestions). */
const settle = () => new Promise((r) => setTimeout(r, 10));

describe("the product manager's chat", () => {
  it("starts a session that only reads and runs no command, told the goal, the open issues and the open suggestions", async () => {
    const { post, p, sessions, repo, pmId, paths, db } = setup();
    await post(`${p}/goal`, { goal: "ship the checkout this month" });
    const r = await post(`${p}/pm`, { text: "what should the agents build this week?" });
    expect(r.status).toBe(200);
    expect(sessions.started).toHaveLength(1);
    expect(sessions.started[0]!.cwd).toBe(repo);
    expect(pmId()).toMatch(/^pm-[0-9a-f]{12}$/);
    const dir = join(paths.data, "pm", pmId());
    const script = readFileSync(join(dir, "launch.sh"), "utf8");
    expect(script).toContain("SHOGUN_NO_COMMANDS='1'");
    expect(script).toContain("--model 'sonnet'");
    expect(script).not.toContain("SHOGUN_HR");
    expect(script).toContain("--disallowedTools=");
    expect(existsSync(join(dir, "bin"))).toBe(false);
    const prompt = readFileSync(join(dir, "prompt.txt"), "utf8");
    expect(prompt).toMatch(/^You are the PRODUCT MANAGER of acme\/widgets/);
    expect(prompt).toContain("## The goal\n\nship the checkout this month\n");
    expect(prompt).toContain("- #10 Add a health endpoint\n  queued to build · labels: ready\n  Done when: GET /health answers 200.");
    expect(prompt).toContain("- #12 Fix the checkout total\n  on the next list at 1 · labels: next");
    expect(prompt).toContain("- #13 Dark mode for the emails\n  not queued · says nothing about when it is done\n  (no description)");
    // A long body is cut to the first 400 characters.
    const eleven = prompt.split("\n").find((l) => l.startsWith("  The page is slow."))!;
    expect(eleven.length).toBeLessThanOrEqual(402);
    expect(eleven.endsWith("…")).toBe(true);
    expect(prompt).toContain("## Suggestions already open\n\nThe owner has not accepted or rejected these yet. Do not propose them again: the same line again adds nothing, and a different proposal on the same issue replaces the open one, so make one only when something changed and say what. Where they name the original of a set of duplicates (`close #15 as a duplicate of #9`: #9), keep that original for any new duplicate.\n\n(none open)");
    expect(prompt).toMatch(/what should the agents build this week\?\n$/);
    expect(prompt).not.toMatch(/\{\{\w+\}\}/);
    // HR's chat is apart: its own lines, its own session.
    expect(db.hrMessages(P)).toEqual([]);
    expect(db.hrMessages(P, 200, undefined, "pm").map((m) => m.who)).toEqual(["owner"]);
    expect(db.events(10, P).map((e) => [e.actor, e.type])).toContainEqual(["owner", "pm.start"]);
  });

  it("hears its session's hooks by the pm- prefix; a turn ending on PROPOSE lines makes suggestions on no run, and the chat keeps the words", async () => {
    const { post, get, p, pmId, db } = setup();
    await post(`${p}/pm`, { text: "what next?" });
    const id = pmId();
    await post(`/api/hooks/${id}/Stop`, { last_assistant_message: "Build the health endpoint now; the settings page needs a plan.\n\nPROPOSE build #10: written up and small\nPROPOSE plan #11: no done when, and large" });
    await settle();
    const view = (await (await get(`${p}/pm`)).json()) as HrView;
    expect(view.status).toBe("idle");
    expect(view.messages.slice(1).map((m) => [m.who, m.text])).toEqual([
      ["pm", "Build the health endpoint now; the settings page needs a plan."],
      ["change", "2 suggestions to accept or reject: queue #10 to build; queue #11 to plan"],
    ]);
    const cards = db.suggestionCards(P);
    expect(cards.map((c) => [c.kind, c.run_id, c.issue])).toEqual([
      ["suggestion", null, "10"],
      ["suggestion", null, "11"],
    ]);
    // HR's chat heard nothing.
    expect(db.hrMessages(P)).toEqual([]);
  });

  it("refuses a session's secret once it ended, as HR's", async () => {
    const { post, p, pmId, project } = setup();
    await post(`${p}/pm`, { text: "hello" });
    const id = pmId();
    expect(project.pm!.owns(id)).toBe(true);
    expect(project.hr!.owns(id)).toBe(false);
    await post(`${p}/pm/end`);
    expect(project.pm!.endedBefore(id, Date.now() - 60_000)).toBe(false);
    expect(project.pm!.endedBefore(id, Date.now() + 1)).toBe(true);
  });

  it("its guard refuses every command", () => {
    expect(noCommandRefusal()).toMatch(/runs no command/);
  });
});

describe("the goal the product manager suggests", () => {
  it("the Plan endpoint offers it only while the project has no goal, and saving a goal drops it", async () => {
    const { db, get, post, p } = setup();
    db.setSetting(`${P}:pm.briefing`, JSON.stringify({ text: "Clear the merge line first.", ts: 1000 }));
    db.setSetting(`${P}:pm.goal`, JSON.stringify({ text: "Ship the checkout by June.", ts: 2000 }));
    const plan = async () => (await (await get(`${p}/plan`)).json()) as { goal: string; briefing: { text: string } | null; goalSuggestion: { text: string; ts: number } | null };
    expect((await plan()).goalSuggestion).toEqual({ text: "Ship the checkout by June.", ts: 2000 });
    expect((await plan()).briefing?.text).toBe("Clear the merge line first.");
    // A goal written by hand hides it at once, and the save clears the cache, so clearing the goal again does not bring it back.
    await post(`${p}/goal`, { goal: "Ship the checkout by June." });
    const after = await plan();
    expect(after.goal).toBe("Ship the checkout by June.");
    expect(after.goalSuggestion).toBeNull();
    expect(db.setting(`${P}:pm.goal`)).toBeNull();
    await post(`${p}/goal`, { goal: "" });
    expect((await plan()).goalSuggestion).toBeNull();
    // A suggestion cached while a goal exists is not offered either.
    await post(`${p}/goal`, { goal: "Something else." });
    db.setSetting(`${P}:pm.goal`, JSON.stringify({ text: "A newer idea.", ts: 3000 }));
    expect((await plan()).goalSuggestion).toBeNull();
  });

  it("both prompts ask for the briefing and, without a goal, a GOAL block", () => {
    const role = loadRoles(BUILT_IN_ROLES, join(tmpdir(), "no-such-roles")).find((r) => r.name === "product-manager")!;
    const chat = readFileSync(PM_PROMPT, "utf8");
    for (const prompt of [role.prompt, chat]) {
      expect(prompt).toContain("## The briefing");
      expect(prompt).toContain("BRIEFING\n");
      expect(prompt).toContain("END BRIEFING");
      expect(prompt).toContain("(no goal yet)");
      expect(prompt).toContain("GOAL\n");
      expect(prompt).toContain("END GOAL");
    }
    // The role's own ending lists the proposals, then the briefing, so both parse from its report.
    const ending = role.prompt.slice(role.prompt.indexOf("## How to end"));
    expect(ending.indexOf("BRIEFING")).toBeGreaterThan(ending.indexOf("PROPOSE split"));
  });
});

describe("sorting the backlog", () => {
  it("closes an issue the owner says is done already, and makes one their own task, each with its event", async () => {
    const { post, p, marked, db } = setup();
    expect((await post(`${p}/plan/decide`, { issue: "13", move: "done" })).status).toBe(200);
    expect((await post(`${p}/plan/decide`, { issue: "11", move: "human" })).status).toBe(200);
    expect(marked).toEqual(["13 done", "11 label human task"]);
    expect(db.events(10, P).map((e) => `${e.actor} ${e.type}: ${e.summary}`)).toEqual(expect.arrayContaining(["owner issues.done: closed #13 as done: the owner says the work is already there", "owner issues.task: #11 is yours: taken as your own task"]));
    expect((await post(`${p}/plan/decide`, { issue: "13", move: "merge" })).status).toBe(400);
  });
});

describe("the suggestions", () => {
  it("stay out of the inbox and its counts, while HR's own proposals stay in", async () => {
    const { db, get, project } = setup();
    await project.runs.propose("PROPOSE build #10: small", null);
    db.openCard({ project: P, run_id: "hr-000000000000", kind: "proposal", question: "HR proposes: dispatch.maxAgents=4", choices: [{ label: "apply" }, { label: "reject" }], replace: false });
    const inbox = (await (await get("/api/inbox")).json()) as { cards: Card[] };
    expect(inbox.cards.map((c) => c.kind)).toEqual(["proposal"]);
    const projects = (await (await get("/api/projects")).json()) as { projects: Array<{ cards: number }> };
    expect(projects.projects[0]!.cards).toBe(1);
  });

  it("are What's next's: the view lists each with the issue's title and the move in plain words; accept and reject answer them with an event", async () => {
    const { get, post, p, project, marked, db } = setup();
    await project.runs.propose("PROPOSE build #10: written up and small\nPROPOSE next #13 at 1: dark mode matters\nPROPOSE wont-do #11: against the goal", null);
    const view = (await (await get(`${p}/whats-next`)).json()) as WhatsNextView;
    expect(view.goal).toBe("");
    expect(view.role).toEqual({ exists: true, on: false });
    expect(view.suggestions.map((s) => [s.issue, s.title, s.line, s.why, s.autoAt === null])).toEqual([
      ["10", "Add a health endpoint", "build it now", "written up and small", true],
      ["13", "Dark mode for the emails", "line it up next, at 1", "dark mode matters", false],
      ["11", "Rework the settings page", "won't do", "against the goal", true],
    ]);
    expect(view.now).toEqual([]);
    expect(view.linedUp).toEqual({
      build: [{ id: "10", title: "Add a health endpoint", url: "https://example.com/acme/widgets/issues/10", waits: null }],
      plan: [{ id: "11", title: "Rework the settings page", url: "https://example.com/acme/widgets/issues/11", waits: null }],
      next: [{ id: "12", title: "Fix the checkout total", url: "https://example.com/acme/widgets/issues/12", waits: null }],
    });
    expect(view.chat.status).toBe("none");
    const [build, , wontDo] = view.suggestions;
    const after = (await (await post(`${p}/suggestions/${build!.card}/accept`)).json()) as WhatsNextView;
    expect(marked).toEqual(["10 ready"]);
    expect(after.suggestions.map((s) => s.issue)).toEqual(["13", "11"]);
    expect((await post(`${p}/suggestions/${wontDo!.card}/reject`)).status).toBe(200);
    expect(marked).toEqual(["10 ready"]);
    expect(db.events(10, P).map((e) => [e.actor, e.type])).toEqual(expect.arrayContaining([["owner", "proposal.accepted"], ["owner", "proposal.rejected"]]));
    // An answered one is not open any more.
    expect((await post(`${p}/suggestions/${build!.card}/accept`)).status).toBe(400);
    // Another project's card, or a card of another kind, is not a suggestion here.
    const ask = db.openCard({ project: P, run_id: null, kind: "ask", question: "which port?" });
    expect((await post(`${p}/suggestions/${ask.id}/accept`)).status).toBe(400);
  });
});

describe("the brief and the view (pure)", () => {
  it("says no goal yet and no issues plainly, and counts the issues it leaves out", () => {
    expect(pmBrief({ goal: "", issues: [], audit: [], next: [], proposals: [], canFile: true })).toEqual({ goal: "(no goal yet)", issues: "(no open issues)", suggestions: "(none open)", decided: "(nothing decided lately)", filing: FILING_WORDS.can });
    expect(pmBrief({ goal: "", issues: [], audit: [], next: [], proposals: [], canFile: false }).filing).toBe(FILING_WORDS.cannot);
    expect(pmBrief({ goal: "", issues: [], audit: [], next: [], proposals: [], canFile: true, decided: "- 2026-12-13: move #13 to later (accepted by the owner)" }).decided).toBe("- 2026-12-13: move #13 to later (accepted by the owner)");
    // An issue an accepted move set aside stays open on the tracker: it stands as decided, by its label or its state, unless it is queued.
    const set = [
      { ...issue("21", "Add themes"), labels: ["Later"] },
      { ...issue("22", "Rewrite in Rust"), state: "Won't Do" },
      { ...issue("23", "Add a theme switch"), labels: ["later", "ready"] },
      issue("24", "Add a footer"),
    ];
    const stands = auditIssues({ tracker: ConfigSchema.parse({}).tracker, issues: set, live: [], newIssue: { url: "", where: "github" } }).issues;
    const brief = pmBrief({ goal: "g", issues: set, audit: stands, next: [], proposals: [], canFile: true, parked: { laterLabel: "later", wontDoState: "won't do" } }).issues;
    expect(brief.split("\n").filter((l) => l.startsWith("  ") && !l.includes("(no description)")).map((l) => l.trim().split(" · ")[0])).toEqual(["set aside for later (already decided: leave it)", "marked won't do (already decided: leave it)", "queued to build", "not queued"]);
    expect(parkedAs(set[0]!, { laterLabel: "later", wontDoLabel: "wont-do" })).toBe("later");
    // Where the config names a state, the label alone says nothing.
    expect(parkedAs(set[0]!, { laterLabel: "later", laterState: "Later" })).toBeNull();
    expect(parkedAs(set[3]!, { laterLabel: "later", wontDoLabel: "wont-do" })).toBeNull();
    expect(parkedAs(set[0]!, {})).toBeNull();
    const many = Array.from({ length: 160 }, (_, i) => issue(String(i + 1), `Issue ${i + 1}`));
    expect(pmBrief({ goal: "g", issues: many, audit: [], next: [], proposals: [], canFile: true }).issues).toMatch(/\n\n10 more open issues are not shown\.$/);
    const [open] = parseProposals("PROPOSE plan #4: needs a plan");
    expect(pmBrief({ goal: "g", issues: [], audit: [], next: [], proposals: [open!], canFile: true }).suggestions).toBe("- queue #4 to plan: needs a plan");
  });

  it("names a Linear issue's state, and takes a suggestion's title from its card when the tracker did not answer", () => {
    const brief = pmBrief({ goal: "g", issues: [issue("ENG-7", "Export to CSV", { state: "Backlog" })], audit: [], next: [], proposals: [], canFile: true });
    expect(brief.issues).toContain("- ENG-7 Export to CSV\n  not queued · state: Backlog");
    const [p] = parseProposals("PROPOSE later #9: next quarter");
    const view = whatsNextView({ goal: "", role: { exists: true, on: true }, proposals: [{ card: { id: 1, ts: 0, question: "#9 Export to CSV\nThe product manager proposes to move #9 to later." }, proposal: p! }], issues: null, next: null, error: "could not read the issues: offline", chat: { status: "none", messages: [], attach: null, quietSince: null } });
    expect(view.suggestions[0]).toMatchObject({ title: "Export to CSV", url: null, line: "later", autoAt: 2 * 3_600_000 });
    expect(view.linedUp).toBeNull();
    expect(view.now).toEqual([]);
  });

  it("shows what is being worked on now with its stage and time, and what each lined-up issue waits for, in the dispatcher's order", () => {
    const NOW = 1_800_000_000_000;
    const MIN = 60_000;
    let n = 0;
    const run = (id: string, over: Partial<Run> = {}): Run => ({ id: `r${++n}`, project: P, issue: id, title: `Issue ${id}`, url: `https://example.com/acme/widgets/issues/${id}`, role: "builder", role_version: "v1", agent: "claude", status: "working", stage: null, pr: null, branch: `shogun/${id}`, workdir: "/tmp/w", session: `s${id}`, session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: NOW - 25 * MIN, ended_at: null, last_event_at: NOW, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over });
    // Three builders at work, one of whose pull requests passed review and waits in the merge line; a gardener on its schedule, which is no issue.
    const live = [run("20"), run("21", { started_at: NOW - 3 * MIN }), run("22", { role: "reviewer", status: "checking", pr: 77, started_at: NOW - 60 * MIN }), run("schedule-gardener", { title: "Gardener", url: "" })];
    const line = [{ place: 1, issue: "22", title: "Issue 22", url: live[2]!.url, run: live[2]!.id, role: "reviewer", pr: 77, state: "next" as const, text: "next" }];
    // Three issues queued behind them, and one that only waits for a place: the plan's order is the dispatcher's, not the numbers'.
    const queued = [issue("31", "Faster totals", { labels: ["ready"], blockedBy: ["21"] }), issue("30", "Dark mode", { labels: ["ready"], blockedBy: ["20"] }), issue("32", "Export", { labels: ["ready"], blockedBy: ["22"] }), issue("33", "Smaller fonts", { labels: ["ready"] })];
    const plan = { start: [], planning: [], waiting: [...queued.slice(0, 3).map((i) => ({ issue: i, reason: `waits for #${i.blockedBy![0]}` })), { issue: queued[3]!, reason: "the cap of 3 is reached" }], free: 0, held: null };
    const config = ConfigSchema.parse({});
    const pipeline = pipelineView({ config, mode: "live", plan, live, cards: [], handed: [], merged: [], line, now: NOW });
    const all = [...queued, ...live.slice(0, 3).map((r) => issue(r.issue, r.title, { labels: ["shogun:working"] }))].sort((a, b) => Number(a.id) - Number(b.id));
    const audit = auditIssues({ tracker: TRACKER, issues: all, live: live.map((r) => r.issue), newIssue: newIssue(TRACKER, P) });
    const chat = { status: "none" as const, messages: [], attach: null, quietSince: null };
    const view = whatsNextView({ goal: "", role: { exists: true, on: true }, proposals: [], issues: audit.issues, next: null, pipeline, live, plan, parks: [], error: null, chat });
    expect(view.now.map((x) => [x.issue, x.word, x.stage, x.role, x.place, NOW - x.since, x.run, x.held])).toEqual([
      ["20", "building", "building", "builder", null, 25 * MIN, "r1", null],
      ["21", "building", "building", "builder", null, 3 * MIN, "r2", null],
      ["22", "in the merge line at place 1", "line", "reviewer", 1, 60 * MIN, "r3", null],
    ]);
    expect(view.linedUp!.build.map((i) => [i.id, i.waits])).toEqual([
      ["31", "waits for #21"],
      ["30", "waits for #20"],
      ["32", "waits for #22"],
      ["33", NEXT_FREE],
    ]);
    // Without a pipeline the words come from the runs themselves, and a run's card holds it on the owner.
    expect(nowView(null, [run("40", { role: "planner" }), run("41", { status: "checking", pr: 9 }), run("42", { role: "ci-fixer", pr: 9 }), run("43", { role: "reviewer", pr: 9 })]).map((x) => x.word)).toEqual(["writing up", "waiting on checks", "fixing checks", "reviewing"]);
    const asked = pipelineView({ config, mode: "live", plan: null, live: [live[0]!], cards: [{ id: 1, project: P, run_id: live[0]!.id, kind: "ask", question: "which port?", status: "open", run: live[0]! } as unknown as Card & { run: Run }], handed: [], merged: [], now: NOW });
    expect(nowView(asked, [live[0]!])[0]!.held).toBe("waits for you: which port?");
    // Without a pipeline or a plan, the audit's blockers; a parked issue says its park; an issue the plan does not know with no free place waits for one.
    const bare = (over: Parameters<typeof whatsNextView>[0]["plan"] = null, parks: Parameters<typeof whatsNextView>[0]["parks"] = []) => whatsNextView({ goal: "", role: { exists: true, on: true }, proposals: [], issues: audit.issues, next: null, pipeline: null, live: [], plan: over, parks, error: null, chat }).linedUp!.build.map((i) => [i.id, i.waits]);
    expect(bare()).toEqual([
      ["30", "waits for #20"],
      ["31", "waits for #21"],
      ["32", "waits for #22"],
      ["33", null],
    ]);
    expect(bare({ start: [], waiting: [], free: 0, held: null })[3]).toEqual(["33", NEXT_FREE]);
    expect(bare(null, [{ issue: "33", probe: { kind: "date", until: NOW + 86_400_000 }, since: NOW, line: "waiting until 20 Oct", what: "20 Oct" }])[3]).toEqual(["33", "waiting until 20 Oct"]);
  });
});
