import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { CtoLine } from "../src/core/cto.ts";
import { Db } from "../src/core/db.ts";
import { REPORT_CHOICES } from "../src/core/report-answer.ts";
import { loadRoles, parseRole, roleOnEscalations, triggerText } from "../src/core/roles.ts";
import { RunManager, type RunDeps } from "../src/core/runs.ts";
import type { TriageSessionOptions, TriageSessionResult } from "../src/core/triage.ts";
import type { Card, CodeHost, Issue, Notifier, PrState, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { whenText } from "../src/team.ts";

const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "GET /health returns ok", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };
const BLOCKER: Issue = { id: "41", title: "Add the events table", body: "", url: "https://github.com/acme/widgets/issues/41", labels: [] };

class FakeTracker implements Tracker, CodeHost {
  kind = "fake";
  log: string[] = [];
  prIs: PrState["state"] = "open";
  repoInfo = async () => ({ slug: "acme/widgets", baseBranch: "main" });
  setup = async () => [];
  ready = async () => [ISSUE];
  issue = async (id: string) => (id === ISSUE.id ? ISSUE : id === BLOCKER.id ? BLOCKER : null);
  claim = async (n: string) => void this.log.push(`claim ${n}`);
  handOver = async (n: string, pr: number) => void this.log.push(`handOver ${n} ${pr}`);
  release = async (n: string) => void this.log.push(`release ${n}`);
  toPlan = async () => [];
  next = async () => [];
  markReady = async (n: string, note?: string) => void this.log.push(`markReady ${n}: ${note ?? ""}`);
  open = async () => [ISSUE];
  mark = async (n: string, as: string, note?: string) => void this.log.push(`mark ${n} ${as}: ${note ?? ""}`);
  prForBranch = async () => null;
  pr = async (number: number): Promise<PrState | null> => (number === 41 ? { number, url: "https://github.com/acme/widgets/pull/41", state: this.prIs, checks: "green", branch: "shogun/7-add-a-health-endpoint", head: "1f3a9c0", mergeable: true, held: false, files: ["src/health.ts"] } : null);
  merge = async () => void this.log.push("merge");
  updateBranch = async () => {};
  behind = async () => false;
  touched = async () => [];
  revert = async () => ({ number: 43, url: "https://github.com/acme/widgets/pull/43", branch: "revert" });
  merged = async (n: string) => void this.log.push(`merged ${n}`);
  reopen = async (n: string) => void this.log.push(`reopen ${n}`);
}

class FakeWorkspace implements Workspace {
  kind = "fake";
  root = mkdtempSync(join(tmpdir(), "shogun-cto-wt-"));
  prepare = async (n: string) => {
    mkdirSync(join(this.root, `issue-${n}`), { recursive: true });
    return join(this.root, `issue-${n}`);
  };
  head = async () => "1f3a9c0";
  release = async () => "removed";
}

class FakeSessions implements Sessions {
  alive = new Map<string, { dead: boolean; exitStatus: number | null }>();
  sent: string[] = [];
  start = async (name: string) => void this.alive.set(name, { dead: false, exitStatus: null });
  list = async () => this.alive;
  capture = async () => "";
  sendText = async (_: string, text: string) => void this.sent.push(`text:${text}`);
  sendKeys = async (_: string, keys: string[]) => void this.sent.push(`keys:${keys.join(",")}`);
  kill = async (name: string) => void this.alive.delete(name);
  attachCommand = (name: string) => `attach ${name}`;
}

class FakePhone implements Notifier {
  kind = "fake-phone";
  got: Array<{ kind: string; question: string }> = [];
  cardOpened = async (card: Card) => void this.got.push({ kind: card.kind, question: card.question });
}

const TRIAGE_ROLE = parseRole("triage.md", "---\nname: triage\non: card\n---\nTriage {{issue}}: {{card}}", "built-in");
const CTO_ROLE = parseRole("cto.md", "---\nname: cto\non: escalation\nmodel: claude-fable-5-2\n---\nCTO {{issue}}: {{card}}\n\nWHY {{escalation}}\n\nDECISIONS {{decisions}}\n\nANSWERS {{answers}}\n\nPR {{checks}}", "built-in");
const BUILDER = parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in");
const PLANNER = parseRole("planner.md", "---\nname: planner\n---\nPlan #{{number}}", "built-in");

let db: Db;
let tracker: FakeTracker;
let sessions: FakeSessions;
let phone: FakePhone;
let deps: RunDeps;
let runs: RunManager;
let on: boolean;
let off: string[];
/** What the fake triage and CTO sessions answer; the prompts and options the CTO's was given. */
let triage: () => Promise<TriageSessionResult>;
let cto: () => Promise<TriageSessionResult>;
let asked: TriageSessionOptions[];

const json = (v: Record<string, unknown>, usage?: TriageSessionResult extends infer R ? (R extends { usage?: infer U } ? U : never) : never) => ({ text: `I looked.\n${JSON.stringify(v)}`, ...(usage ? { usage } : {}) });
const question = { verdict: "question", line: "#7: built, but lint is red on main too. Bring main in, or stop?", choices: ["bring main in", "stop the run"], pattern: "main is red on a check the branch did not touch", why: "not sure" };
const decide = (more: Record<string, unknown> = {}) => ({ verdict: "decided", choice: 0, line: "lint is red on main too; told the builder to bring main in", why: "the failing check fails on main at its head", checked: ["gh pr checks 41", "gh run list --branch main"], confidence: "high", pattern: "main is red on a check the branch did not touch", ...more });
const events = (type: string) => db.events(200).filter((e) => e.type === type);
const settled = (id: number) => vi.waitFor(() => expect(db.getCard(id)!.status).not.toBe("pending"), { timeout: 10_000 });
/** What the CTO said it checked on its first real decision: nothing it could read. */
const BLIND_CHECKED = ["the card and the reviewer's last message only", "gh pr checks / gh pr view: could not run, gh config is unreadable in this sandbox", "the checkout: empty shogun-triage branch, no code to read"];

beforeEach(() => {
  db = new Db(":memory:");
  tracker = new FakeTracker();
  sessions = new FakeSessions();
  phone = new FakePhone();
  on = true;
  off = [];
  asked = [];
  triage = async () => json(question);
  cto = async () => json(decide());
  deps = {
    db,
    project: "acme/widgets",
    baseBranch: "main",
    dataDir: mkdtempSync(join(tmpdir(), "shogun-cto-test-")),
    tmpRoot: mkdtempSync(join(tmpdir(), "shogun-cto-tmp-")),
    tracker,
    codeHost: tracker,
    workspace: new FakeWorkspace(),
    agent: new ClaudeAgent(),
    agents: { codex: new CodexAgent() },
    sessions,
    notifiers: [phone],
    roles: () => [BUILDER, PLANNER, TRIAGE_ROLE, CTO_ROLE],
    settings: () => ({ permissions: "auto", model: null, off: [...off, "reviewer", "ci-fixer"], merge: { auto: false, method: "squash" } }),
    mayStart: () => true,
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    env: (id) => ({ SHOGUN_RUN_ID: id }),
    changed: () => {},
    cleanupDelayMs: 0,
    followEveryMs: 0,
    triageSession: () => triage(),
    triageTimeoutMs: 200,
    cto: () => on,
    ctoSession: (o) => {
      asked.push(o);
      return cto();
    },
    ctoTimeoutMs: 200,
    ctoLine: new CtoLine(),
  };
  runs = new RunManager(deps);
});

const blocked = async (reason = "CI stays red on lint, which fails on main as well; the endpoint itself is done") => {
  const run = await runs.start(ISSUE, "dispatcher");
  await runs.onHook(run.id, "Stop", { last_assistant_message: `I built the endpoint.\n\nBLOCKED: ${reason}` });
  const card = db.openCards(run.id, undefined, true)[0]!;
  return { run, card };
};

describe("the role", () => {
  it("is the built-in cto on escalations, on the strongest model, one at most", () => {
    const roles = loadRoles(join(import.meta.dirname, "..", "roles"), join(tmpdir(), "no-such-roles"));
    const role = roleOnEscalations(roles)!;
    expect(role).toMatchObject({ name: "cto", model: "claude-fable-5-2", error: null, defaultOff: false });
    expect(triggerText(role.trigger)).toBe("escalation");
    expect(whenText(role.trigger)).toMatch(/would reach you/);
    expect(role.prompt).toMatch(/never merge/i);
    expect(roleOnEscalations(roles, ["cto"])).toBeNull();
    // A file named cto with no `on:` keeps the trigger.
    expect(parseRole("cto.md", "---\nname: cto\n---\nx", "repository").trigger).toEqual({ kind: "escalation" });
  });
});

describe("with the machine's CTO off", () => {
  it("a triage question reaches the owner exactly as before, and no CTO session runs", async () => {
    on = false;
    const { card } = await blocked();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "question", cto: null });
    expect(asked).toHaveLength(0);
    expect(phone.got).toHaveLength(1);
  });

  it("a project that turned the role off gets none either", async () => {
    off = ["cto"];
    const { card } = await blocked();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: null });
    expect(asked).toHaveLength(0);
  });
});

describe("a card that would reach the owner", () => {
  it("stays pending, off the inbox and the phone, while the CTO reads it", async () => {
    let release!: (r: TriageSessionResult) => void;
    cto = () => new Promise((resolve) => (release = resolve));
    const { run, card } = await blocked();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(db.getCard(card.id)).toMatchObject({ status: "pending", triage: "question" });
    expect(db.openCards(run.id)).toEqual([]);
    expect(phone.got).toEqual([]);
    // The session is the CTO's own: longer, with more turns, told the card with its choices by number and why it came.
    expect(asked[0]).toMatchObject({ label: "cto", maxTurns: 40, model: "claude-fable-5-2", timeoutMs: 200 });
    expect(asked[0]!.prompt).toContain("0) bring main in\n1) stop the run");
    expect(asked[0]!.prompt).toContain("WHY Triage read it and could not answer it");
    expect(asked[0]!.prompt).toContain("as the builder wrote it:");
    release(json(decide()));
    await settled(card.id);
  });

  it("decided: the answer goes through the owner's own path by the cto, the card never reaches the phone, and the decision is kept", async () => {
    cto = async () => json(decide(), { input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300, model: "claude-fable-5-2" });
    const { run, card } = await blocked();
    await settled(card.id);
    const after = db.getCard(card.id)!;
    expect(after).toMatchObject({ status: "answered", answer: "bring main in", pattern: "main is red on a check the branch did not touch" });
    expect(after.cto).toMatchObject({ verdict: "decided", by: "cto", line: "lint is red on main too; told the builder to bring main in", why: "the failing check fails on main at its head", checked: ["gh pr checks 41", "gh run list --branch main"], confidence: "high", answer: "bring main in", tokens: { input: 1000, output: 200, cacheRead: 5000, cacheWrite: 300 } });
    // Triage wrote the choices on a card the agent gave none: the one chosen is typed to the session, as the owner's click types it.
    expect(sessions.sent).toContain("text:bring main in");
    expect(db.getRun(run.id)!.status).toBe("working");
    expect(phone.got).toEqual([]);
    expect(events("answer").map((e) => [e.actor, e.summary])).toEqual([["cto", "blocked: bring main in"]]);
    expect(events("cto.decided").map((e) => [e.actor, e.summary])).toEqual([["cto", "blocked: lint is red on main too; told the builder to bring main in → bring main in (the failing check fails on main at its head)"]]);
    // Its tokens are the run's.
    expect(db.getRun(run.id)).toMatchObject({ tokens_in: 1000, tokens_out: 200 });
    // The decision log has it; the owner's precedents do not.
    expect(runs.decisions().map((c) => c.id)).toEqual([card.id]);
    expect(db.pastAnswers("acme/widgets", "blocked")).toEqual([]);
    expect(db.precedent("acme/widgets", "blocked", card.id)).toBeNull();
  });

  it("decided in words: a waiting session with no choices is told the answer", async () => {
    deps.roles = () => [BUILDER, PLANNER, CTO_ROLE];
    runs = new RunManager(deps);
    cto = async () => json(decide({ choice: null, answer: "Bring main in and carry on; CI checks the rest." }));
    const { card } = await blocked();
    // With no triage, the board's two choices are the card's while the session lives.
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]!.prompt).toContain("0) try again\n1) stop the run");
    expect(asked[0]!.prompt).toContain("WHY No one read this blocked card before you.");
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "Bring main in and carry on; CI checks the rest.", triage: null });
    expect(sessions.sent).toContain("text:Bring main in and carry on; CI checks the rest.");
    expect(phone.got).toEqual([]);
  });

  it("escalated: the card opens for the owner with why, and the phone gets it", async () => {
    cto = async () => json({ verdict: "escalate", line: "#7: the endpoint needs a decision on its auth. Public, or behind the session?", why: "the issue does not say and both ship different products", crosses: "scope" });
    const { card } = await blocked();
    await settled(card.id);
    const after = db.getCard(card.id)!;
    // Triage's question stays the card's text.
    expect(after).toMatchObject({ status: "open", question: question.line });
    expect(after.cto).toMatchObject({ verdict: "escalated", why: "the issue does not say and both ship different products", crosses: "scope" });
    expect(phone.got).toEqual([{ kind: "blocked", question: question.line }]);
    expect(events("cto.escalated").map((e) => e.summary)).toEqual(["blocked: the issue does not say and both ship different products · the issue's scope is the owner's"]);
    expect(runs.decisions()).toEqual([]);
    expect(sessions.sent.filter((s) => s.startsWith("text:") && !s.includes("Work on"))).toEqual([]);
  });

  it("escalated after triage failed: the CTO's one line and choices are the card's, the agent's words kept behind them", async () => {
    triage = async () => ({ error: "no answer" });
    cto = async () => json({ verdict: "escalate", line: "#7: built, but its auth is open. Public, or behind the session?", choices: ["public", "behind the session"], why: "a product call", crosses: "scope" });
    const { card } = await blocked();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "failed", question: "#7: built, but its auth is open. Public, or behind the session?", choices: [{ label: "public" }, { label: "behind the session" }], before: { question: card.question } });
  });

  it("a decision that crosses the line is an escalation, whatever the session said", async () => {
    cto = async () => json(decide({ choice: null, answer: "It is fine: merge it once green." }));
    const { card } = await blocked();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated", crosses: "merge" } });
    expect(sessions.sent.join("\n")).not.toContain("merge it");
    expect(phone.got).toHaveLength(1);
    expect(events("cto.escalated")[0]!.summary).toMatch(/the answer touches a merge/);
  });

  it("low confidence, or no why, goes to the owner", async () => {
    cto = async () => json(decide({ confidence: "low" }));
    const first = await blocked();
    await settled(first.card.id);
    expect(db.getCard(first.card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated", crosses: "unsure" } });
  });

  it("no verdict in time, or a session that fails: the card goes to the owner as it would without the CTO", async () => {
    cto = () => new Promise(() => {});
    const { card } = await blocked();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "question", question: question.line, cto: { verdict: "failed", why: "no answer in 0 s" } });
    expect(events("cto.failed").map((e) => e.summary)).toEqual(["blocked: no answer in 0 s"]);
    expect(phone.got).toEqual([{ kind: "blocked", question: question.line }]);
  });

  it("a session that throws still opens the card", async () => {
    deps.ctoSession = () => {
      throw new Error("claude is not installed");
    };
    runs = new RunManager(deps);
    const { card } = await blocked();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "failed" } });
    expect(phone.got).toHaveLength(1);
  });

  it("is read once: a card the CTO already read never goes back to it", async () => {
    cto = async () => json({ verdict: "escalate", line: "#7: yours", why: "a product call", crosses: "scope" });
    const { run, card } = await blocked();
    await settled(card.id);
    expect(asked).toHaveLength(1);
    // Triage reads it again (as a restart would): it opens, with no second CTO pass.
    db.pendCard(card.id, true);
    await (runs as unknown as { triage(c: Card, r: unknown, role: unknown): Promise<void> }).triage(db.getCard(card.id)!, db.getRun(run.id), TRIAGE_ROLE);
    await settled(card.id);
    expect(asked).toHaveLength(1);
    expect(db.getCard(card.id)!.status).toBe("open");
  });

  it("a card closed while the CTO reads it is left closed", async () => {
    let release!: (r: TriageSessionResult) => void;
    cto = () => new Promise((resolve) => (release = resolve));
    const { card } = await blocked();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    db.closeCard(card.id, "dismissed", "the run finished");
    release(json(decide()));
    await new Promise((r) => setTimeout(r, 20));
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", answer: "the run finished", cto: null });
    expect(events("cto.decided")).toEqual([]);
  });
});

describe("what the CTO never reads", () => {
  it("a card asking for a secret goes straight to the owner", async () => {
    triage = async () => json({ verdict: "question", line: "#7: the checkout tests need STRIPE_API_KEY, which only you have.", pattern: "a missing key" });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "NEEDS SECRET: STRIPE_API_KEY\nBLOCKED: the checkout tests need the Stripe key" });
    const card = db.openCards(run.id, undefined, true)[0]!;
    await settled(card.id);
    expect(asked).toHaveLength(0);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "skipped", crosses: "secret" } });
    expect(phone.got).toHaveLength(1);
    expect(events("cto.skipped").map((e) => e.summary)).toEqual([`blocked: card ${card.id} not read: a secret is the owner's to give`]);
  });

  it("a question that names production, money or deleting data goes straight to the owner", async () => {
    triage = async () => json({ verdict: "question", line: "#7: the migration is ready. Run it on production now, or wait?", choices: ["run it", "wait"], pattern: "a migration to run" });
    const { card } = await blocked("the migration must be run by hand");
    await settled(card.id);
    expect(asked).toHaveLength(0);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "skipped", crosses: "production" } });
    expect(events("cto.skipped")).toHaveLength(1);
  });

  it("a pattern the owner wants asked every time goes straight to the owner", async () => {
    const rule = db.addTriageRule({ project: "acme/widgets", kind: "blocked", pattern: "main is red on a check the branch did not touch", answer: "bring main in" });
    db.updateTriageRule(rule.id, { status: "ask" });
    const { card } = await blocked();
    await settled(card.id);
    expect(asked).toHaveLength(0);
    expect(db.getCard(card.id)!.status).toBe("open");
  });

  it("an idle card and a permission never reach it", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "I am not sure what to do next." });
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toHaveLength(0);
    expect(db.pendingCards("acme/widgets")).toEqual([]);
  });
});

describe("a plan", () => {
  const planned = async () => {
    const run = await runs.plan(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "The plan is in the issue.\n\nPLAN READY" });
    return { run, card: db.openCards(run.id, undefined, true)[0]! };
  };

  it("is built on the CTO's choice, the issue marked ready in its name", async () => {
    triage = async () => json({ verdict: "note", line: "#7: the plan adds GET /health with one test. Build it?" });
    cto = async () => json(decide({ choice: 0, line: "the plan for the health endpoint is complete; building it", why: "one endpoint, one test, nothing open", pattern: "a complete small plan" }));
    const { card } = await planned();
    expect(card.kind).toBe("plan");
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "build it", cto: { verdict: "decided", answer: "build it" } });
    expect(tracker.log.find((l) => l.startsWith("markReady 7"))).toBe("markReady 7: shogun-flow's CTO, deciding for the owner, chose to build the plan: shogun-flow marked this issue ready.");
    expect(phone.got).toEqual([]);
  });

  it("is never decided in words: a plan is its choices", async () => {
    triage = async () => json({ verdict: "note", line: "#7: the plan adds GET /health with one test. Build it?" });
    cto = async () => json(decide({ choice: null, answer: "Build it." }));
    const { card } = await planned();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated" } });
    expect(tracker.log.filter((l) => l.startsWith("markReady"))).toEqual([]);
  });
});

describe("the project's question on unqueued blockers", () => {
  const stuck = () => [{ issue: ISSUE, blockers: ["41"] }];

  it("is read by the CTO, which queues the blockers as the owner's click would", async () => {
    cto = async () => json(decide({ choice: 0, line: "#41 holds #7 up and is on no queue; queued it to build", why: "#7 is ready and cannot start without it", pattern: "a blocker nobody queued" }));
    await runs.stuck(stuck());
    await runs.stuck(stuck());
    const card = db.pendingCards("acme/widgets")[0] ?? db.decisions(["acme/widgets"])[0]!;
    await settled(card.id);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.prompt).toContain("0) queue #41 too");
    expect(asked[0]!.run).toMatchObject({ id: `card-${card.id}` });
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "queue #41 too", cto: { verdict: "decided" } });
    expect(tracker.log.find((l) => l.startsWith("mark 41 ready"))).toMatch(/shogun-flow's CTO, deciding for the owner, queued this issue to build/);
    expect(phone.got).toEqual([]);
    expect(events("cto.decided").map((e) => [e.actor, e.run_id])).toEqual([["cto", null]]);
  });

  it("is not opened twice nor written again while the CTO reads it, and reaches the owner when it escalates", async () => {
    let release!: (r: TriageSessionResult) => void;
    cto = () => new Promise((resolve) => (release = resolve));
    await runs.stuck(stuck());
    await runs.stuck(stuck());
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await runs.stuck(stuck());
    await runs.stuck([...stuck(), { issue: { ...ISSUE, id: "9", title: "Another" }, blockers: ["41"] }]);
    expect(db.pendingCards("acme/widgets")).toHaveLength(1);
    expect(db.openCards(undefined, "acme/widgets")).toEqual([]);
    expect(asked).toHaveLength(1);
    const card = db.pendingCards("acme/widgets")[0]!;
    release(json({ verdict: "escalate", line: "which first is a product call", why: "two orders are defensible and they ship different things", crosses: "scope" }));
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated" } });
    expect(phone.got).toHaveLength(1);
  });
});

describe("the machine's line", () => {
  it("reads one card at a time across projects, and a card that waited past the ceiling goes to the owner unread", async () => {
    const line = new CtoLine();
    let clock = 0;
    const real = line.run.bind(line);
    line.run = (work) => real(work, () => clock);
    deps.ctoLine = line;
    // The first session ends only when released: no real timeout may end it first, however slow the machine.
    deps.ctoTimeoutMs = 600_000;
    deps.triageTimeoutMs = 60_000;
    runs = new RunManager(deps);
    const other = new RunManager({ ...deps, project: "acme/gadgets", dataDir: mkdtempSync(join(tmpdir(), "shogun-cto-other-")) });
    let release!: (r: TriageSessionResult) => void;
    cto = () => new Promise((resolve) => (release = resolve));
    const first = await blocked();
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 10_000 });
    const run2 = await other.start({ ...ISSUE, id: "8" }, "dispatcher");
    await other.onHook(run2.id, "Stop", { last_assistant_message: "BLOCKED: lint is red on main as well" });
    const second = db.openCards(run2.id, undefined, true)[0]!;
    await vi.waitFor(() => expect(db.getCard(second.id)!.triage).toBe("question"), { timeout: 10_000 });
    // The second waits its turn, pending, with no session of its own.
    expect(asked).toHaveLength(1);
    expect(db.getCard(second.id)!.status).toBe("pending");
    expect(line.size).toBe(2);
    clock = 31 * 60_000;
    release(json(decide()));
    await settled(first.card.id);
    await settled(second.id);
    expect(asked).toHaveLength(1);
    expect(db.getCard(second.id)).toMatchObject({ status: "open", cto: { verdict: "failed", why: expect.stringContaining("in the CTO's line") } });
    expect(phone.got).toEqual([{ kind: "blocked", question: question.line }]);
  });
});

describe("a hand-over", () => {
  const handed = async (text: string) => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { status: "done", pr: 41, ended_at: Date.now() });
    await sessions.kill(run.session);
    const card = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "report", question: text, detail: "https://github.com/acme/widgets/pull/41\n\nREVIEW CHANGES: the endpoint has no test", choices: REPORT_CHOICES, status: "pending" });
    db.triageCard(card.id, { triage: "failed" }, true);
    await new RunManager(deps).monitor();
    await settled(card.id);
    return { run, card };
  };

  it("the reviewer left changes on is sent back to a builder on the CTO's choice, and never merged", async () => {
    cto = async () => json(decide({ choice: 0, line: "the review asks for a test; sent it back to a builder", why: "the change is small and inside the issue", pattern: "review changes left undone" }));
    const { card } = await handed("#7 Add a health endpoint: pull request #41 is ready, the reviewer asks for changes; review rounds used up");
    await vi.waitFor(() => expect(db.getCard(card.id)!.status).toBe("answered"));
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", cto: { verdict: "decided", answer: "send it back to a builder" } });
    expect(events("report.back")).toHaveLength(1);
    expect(tracker.log).not.toContain("merge");
  });

  it("is never merged by the CTO, whatever it picks", async () => {
    cto = async () => json(decide({ choice: 2, line: "it looks fine; merging", why: "checks are green" }));
    const { card } = await handed("#7 Add a health endpoint: pull request #41 is ready, the reviewer asks for changes; review rounds used up");
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated", crosses: "merge" } });
    expect(tracker.log).not.toContain("merge");
    expect(phone.got).toHaveLength(1);
  });

  it("that passed its review is the owner's: the CTO never reads it", async () => {
    const { card } = await handed("#7 Add a health endpoint: pull request #41 is ready, reviewed, nothing must change");
    expect(asked).toHaveLength(0);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "skipped", crosses: "merge" } });
    // The skip is said once, with the gate's reason, and never again on a later start.
    await new RunManager(deps).monitor();
    expect(events("cto.skipped").map((e) => [e.actor, e.summary])).toEqual([["cto", `report: card ${card.id} not read: the pull request passed its review and only waits for the merge, which is the owner's`]]);
  });

  it("decided from the card alone reaches the owner: the CTO could not look at the work", async () => {
    cto = async () => json(decide({ choice: 0, line: "the reviewer asked for two fixes; sent it back to a builder", why: "both findings are required", confidence: "medium", checked: BLIND_CHECKED }));
    const { card } = await handed("#7 Add a health endpoint: pull request #41 is ready, the reviewer asks for changes; review rounds used up");
    expect(asked).toHaveLength(1);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated", why: expect.stringContaining("the CTO could not look at the work") } });
    expect(events("report.back")).toEqual([]);
    expect(events("cto.decided")).toEqual([]);
    expect(phone.got).toHaveLength(1);
  });

  it("is shown the commits since the reviewer's verdict, the failing checks and where it stands", async () => {
    const at = Date.parse("2026-12-10T09:00:00Z");
    const commits = [
      { sha: "aaaaaaaaa1", at, subject: "Add the health endpoint" },
      { sha: "bbbbbbbbb2", at: at + 3_600_000, subject: "Test the endpoint and fix the status code" },
    ];
    tracker.pr = async (number) => ({ number, url: "https://github.com/acme/widgets/pull/41", state: "open", checks: "red", failed: ["lint"], branch: "shogun/7-add-a-health-endpoint", head: "bbbbbbbbb2", headAt: at + 3_600_000, mergeable: true, held: false, files: [], commits });
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { role: "reviewer", head: "aaaaaaaaa1", status: "done", pr: 41, ended_at: Date.now() });
    await sessions.kill(run.session);
    const card = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "report", question: "#7: pull request #41 is ready, the reviewer asks for changes; review rounds used up", choices: REPORT_CHOICES, status: "pending" });
    db.triageCard(card.id, { triage: "failed" }, true);
    cto = async () => json(decide({ choice: 1, line: "the findings were fixed in a later commit; had it read again", why: "bbbbbbbbb adds the test the reviewer asked for", checked: ["the commits since the verdict: bbbbbbbbb tests the endpoint"] }));
    await new RunManager(deps).monitor();
    await settled(card.id);
    const prompt = asked[0]!.prompt;
    expect(prompt).toContain("1 commit since the reviewer's verdict (the reviewer read aaaaaaaaa)");
    expect(prompt).toContain("- bbbbbbbbb 2026-12-10 10:00 Test the endpoint and fix the status code");
    expect(prompt).toContain("failing checks: lint");
    // The fake workspace lends no reading checkout and the run's worktree is no checkout: the prompt says so.
    expect(prompt).toContain("your checkout: none, an empty folder");
    // What it named it read counts: the gate lets the choice through (no reviewer runs in this project to apply it).
    expect(db.getCard(card.id)!.cto!.why).not.toMatch(/could not look at the work/);
  });

  it("whose pull request moved while the CTO read it is the owner's: the decision rested on an older head", async () => {
    let head = "1f3a9c0";
    tracker.pr = async (number) => ({ number, url: "https://github.com/acme/widgets/pull/41", state: "open", checks: "green", branch: "shogun/7-add-a-health-endpoint", head, mergeable: true, held: false, files: [] });
    cto = async () => {
      head = "9d8c7b6";
      return json(decide({ choice: 0, line: "the review asks for a test; sent it back to a builder", why: "the change is small" }));
    };
    const { card } = await handed("#7 Add a health endpoint: pull request #41 is ready, the reviewer asks for changes; review rounds used up");
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated", why: expect.stringMatching(/moved from 1f3a9c0 to 9d8c7b6 while the CTO read it/) } });
    expect(events("report.back")).toEqual([]);
  });

  it("whose run's worktree is gone is read in the shared reading checkout, at the pull request's head", async () => {
    const reading = mkdtempSync(join(tmpdir(), "shogun-cto-reading-"));
    mkdirSync(join(reading, ".git"));
    const wanted: unknown[] = [];
    deps.workspace = Object.assign(new FakeWorkspace(), {
      reading: async (name: string, want: unknown) => {
        wanted.push([name, want]);
        return { dir: reading, at: "1f3a9c0", wanted: true };
      },
    });
    cto = async () => json(decide({ choice: 1, line: "read again", why: "the head moved on" }));
    const { card, run } = await handed("#7 Add a health endpoint: pull request #41 is ready, the reviewer asks for changes; review rounds used up");
    expect(wanted).toEqual([["cto", { sha: "1f3a9c0", pr: 41, branch: run.branch }]]);
    expect(asked[0]!.run).toEqual({ id: run.id, workdir: reading });
    expect(asked[0]!.prompt).toContain("your checkout: read-only, of pull request #41 at 1f3a9c0");
    expect(db.getCard(card.id)!.cto).toMatchObject({ verdict: "decided" });
  });
});

describe("the project's question that was open before the CTO could read it", () => {
  const stuck = () => [{ issue: ISSUE, blockers: ["41"] }];

  it("is read once after a start or once the CTO is turned on, and never again", async () => {
    on = false;
    await runs.stuck(stuck());
    await runs.stuck(stuck());
    const card = db.openCards(undefined, "acme/widgets")[0]!;
    expect(card).toMatchObject({ kind: "stuck", status: "open", cto: null });
    await runs.monitor();
    expect(asked).toHaveLength(0);
    // Turned on while the daemon runs: the next pass offers it.
    on = true;
    cto = async () => json({ verdict: "escalate", line: "which first is a product call", why: "two orders are defensible", crosses: "scope" });
    await runs.monitor();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", cto: { verdict: "escalated" } });
    expect(events("cto.again").map((e) => e.summary)).toEqual([`stuck: card ${card.id} read now, it was open before the CTO could read it`]);
    // Read once: neither a later pass nor a restart reads it again.
    await runs.monitor();
    await new RunManager(deps).monitor();
    expect(asked).toHaveLength(1);
    expect(events("cto.again")).toHaveLength(1);
  });
});

describe("after a restart", () => {
  it("a card left pending for the CTO is read by it, and one it may not read opens", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    const held = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "blocked", question: "lint is red on main too", status: "pending" });
    db.triageCard(held.id, { triage: "failed" }, true);
    expect(db.getCard(held.id)!.status).toBe("pending");
    cto = async () => json(decide({ choice: null, answer: "Bring main in and carry on." }));
    const fresh = new RunManager(deps);
    await fresh.monitor();
    await settled(held.id);
    expect(db.getCard(held.id)).toMatchObject({ status: "answered", cto: { verdict: "decided" } });
    // With the CTO off, the same card opens for the owner instead of staying hidden.
    const left = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "ask", question: "which helper?", status: "pending" });
    db.triageCard(left.id, { triage: "failed" }, true);
    on = false;
    await new RunManager(deps).monitor();
    expect(db.getCard(left.id)).toMatchObject({ status: "open" });
  });
});

describe("the owner overrules", () => {
  it("a live run is told the owner's answer, which becomes the precedent for triage and the CTO", async () => {
    const { run, card } = await blocked();
    await settled(card.id);
    sessions.sent = [];
    const result = await runs.overrule(card.id, { text: "Stop: wait for main to be fixed, do not bring it in." });
    expect(result).toEqual({ sent: true, late: null });
    expect(sessions.sent).toEqual(['text:NOTE FROM THE OWNER: earlier you were told "bring main in" on "CI stays red on lint, which fails on main as well; the endpoint itself is done". That was decided for me and I overrule it. My answer: Stop: wait for main to be fixed, do not bring it in.']);
    const after = db.getCard(card.id)!;
    expect(after).toMatchObject({ status: "answered", answer: "Stop: wait for main to be fixed, do not bring it in." });
    expect(after.cto!.overruled).toMatchObject({ answer: "Stop: wait for main to be fixed, do not bring it in.", sent: true, late: null });
    expect(events("cto.overruled").map((e) => [e.actor, e.run_id])).toEqual([["owner", run.id]]);
    // The owner's answer is a precedent now, as an answer to a triage question is.
    expect(db.pastAnswers("acme/widgets", "blocked").map((a) => [a.id, a.answer])).toEqual([[card.id, "Stop: wait for main to be fixed, do not bring it in."]]);
    expect(db.precedent("acme/widgets", "blocked", card.id)).not.toBeNull();
    // The next card of the kind tells the CTO it was overruled.
    await runs.stop(run.id);
    const next = await blocked();
    await settled(next.card.id);
    expect(asked.at(-1)!.prompt).toContain('THE OWNER OVERRULED IT: "Stop: wait for main to be fixed, do not bring it in."');
    expect(asked.at(-1)!.prompt).toMatch(/ANSWERS[\s\S]*answered "Stop: wait for main to be fixed, do not bring it in\."/);
    // Once is all: a second overrule of the same decision is refused.
    await expect(runs.overrule(card.id, { text: "again" })).rejects.toThrow("already overruled");
  });

  it("by one of the card's choices", async () => {
    const { card } = await blocked();
    await settled(card.id);
    await runs.overrule(card.id, { option: 1 });
    expect(db.getCard(card.id)).toMatchObject({ answer: "stop the run", cto: { overruled: { answer: "stop the run", sent: true } } });
  });

  it("says plainly when it is too late: the run has ended", async () => {
    const { run, card } = await blocked();
    await settled(card.id);
    await runs.stop(run.id);
    sessions.sent = [];
    const result = await runs.overrule(card.id, { text: "stop the run" });
    expect(result).toEqual({ sent: false, late: "the builder's run has ended: nothing is running to change. Your answer is kept, and triage and the CTO follow it next time." });
    expect(sessions.sent).toEqual([]);
    expect(db.getCard(card.id)).toMatchObject({ answer: "stop the run", cto: { overruled: { sent: false, late: expect.stringContaining("has ended") } } });
    expect(db.pastAnswers("acme/widgets", "blocked")).toHaveLength(1);
  });

  it("says plainly when it is too late: the pull request merged", async () => {
    const { run, card } = await blocked();
    await settled(card.id);
    db.updateRun(run.id, { pr: 41 });
    tracker.prIs = "merged";
    const result = await runs.overrule(card.id, { text: "do not bring main in" });
    expect(result.sent).toBe(false);
    expect(result.late).toMatch(/^pull request #41 is already merged: nothing can be changed here any more\./);
  });

  it("is refused on a card the CTO did not decide, and without an answer", async () => {
    cto = async () => json({ verdict: "escalate", line: "#7: yours", why: "a product call", crosses: "scope" });
    const { card } = await blocked();
    await settled(card.id);
    await expect(runs.overrule(card.id, { text: "x" })).rejects.toThrow("not decided by the CTO");
    await runs.stop(db.getCard(card.id)!.run_id!);
    cto = async () => json(decide());
    const next = await blocked();
    await settled(next.card.id);
    await expect(runs.overrule(next.card.id, {})).rejects.toThrow("give your own answer");
    await expect(runs.overrule(next.card.id, { option: 9 })).rejects.toThrow("give your own answer");
  });
});
