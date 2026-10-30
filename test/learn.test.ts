import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { ConfigSchema, saveConfig } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { loadRoles } from "../src/core/roles.ts";
import { confirmedRules, normal, overridden, proposalText, RECOMMENDED_AFTER_MS, RULE_CHOICES, ruleLine, ruleRefusal, RULES_HEADING, rulesText, rulesView, takesRecommended, withoutRule, withRule } from "../src/core/rules.ts";
import { RunManager, type RunDeps } from "../src/core/runs.ts";
import type { TriageSessionOptions, TriageSessionResult } from "../src/core/triage.ts";
import type { Card, CodeHost, Issue, PrState, Sessions, Tracker, TriageRule, Workspace } from "../src/core/types.ts";
import { inboxItem } from "../src/inbox.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { teamView } from "../src/team.ts";
import { rulesLine } from "../src/web/Team.tsx";

const P = "acme/widgets";
const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "GET /health returns ok", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };
const PATTERN = "main is red on a check the branch did not touch";
const ANSWER = "Bring main in and carry on.";

const row = (r: Partial<TriageRule>): TriageRule => ({ id: 1, project: P, kind: "blocked", pattern: PATTERN, answer: ANSWER, status: "counting", applied: 0, cards: [], overrides: 0, proposal: null, updated_at: 0, ...r });

describe("a rule in the role file", () => {
  const FILE = "---\nname: triage\non: card\n---\n\nYou are triage.\n\n## How to answer\n\nOne line of JSON.\n";

  it("is one line under the heading, appended to a file without one and read back", () => {
    const rule = { kind: "blocked" as const, pattern: PATTERN, answer: ANSWER };
    expect(ruleLine(rule)).toBe(`- on a blocked card, when ${PATTERN}: ${ANSWER}`);
    const once = withRule(FILE, rule);
    expect(once).toBe(`${FILE.trimEnd()}\n\n${RULES_HEADING}\n\nThe owner said these once, on three cards each. Apply them without a precedent, and name the rule's pattern in \`pattern\`.\n\n- on a blocked card, when ${PATTERN}: ${ANSWER}\n`);
    expect(confirmedRules(once)).toEqual([rule]);
    const second = { kind: "ask" as const, pattern: "which of two libraries to add: either", answer: "The one already in package.json" };
    const twice = withRule(once, second);
    expect(confirmedRules(twice)).toEqual([rule, { ...second, pattern: "which of two libraries to add; either" }]);
    expect(twice.endsWith(`${ruleLine(rule)}\n${ruleLine(second)}\n`)).toBe(true);
    // Taken out again, the file is as it was; a line that is not there changes nothing.
    expect(withoutRule(twice, second)).toBe(once);
    expect(withoutRule(once, second)).toBe(once);
    expect(confirmedRules(FILE)).toEqual([]);
  });

  it("keeps a section that sits before other headings", () => {
    const rule = { kind: "blocked" as const, pattern: PATTERN, answer: ANSWER };
    const file = `${FILE}\n${RULES_HEADING}\n\nIntro.\n\n- on an ask card, when x: y\n\n## Later\n\nMore.\n`;
    const next = withRule(file, rule);
    expect(next).toBe(`${FILE}\n${RULES_HEADING}\n\nIntro.\n\n- on an ask card, when x: y\n${ruleLine(rule)}\n\n## Later\n\nMore.\n`);
    expect(confirmedRules(next).map((r) => r.pattern)).toEqual(["x", PATTERN]);
  });

  it("compares answers and patterns as words: case, spaces and the full stop aside", () => {
    expect(normal(" Bring main in  and carry on. ")).toBe("bring main in and carry on");
    const rules = [row({ status: "confirmed" })];
    expect(overridden({ kind: "blocked", pattern: PATTERN.toUpperCase() }, "bring main in and carry on", rules)).toBeNull();
    expect(overridden({ kind: "blocked", pattern: PATTERN }, "fix main first", rules)?.id).toBe(1);
    expect(overridden({ kind: "ask", pattern: PATTERN }, "fix main first", rules)).toBeNull();
    expect(overridden({ kind: "blocked", pattern: null }, "fix main first", rules)).toBeNull();
  });
});

describe("what the prompt and the card say", () => {
  it("{{rules}} lists the patterns asked every time and the answers counted so far", () => {
    expect(rulesText([])).toBe("(none yet)");
    expect(rulesText([row({ status: "ask", pattern: "which library to add" }), row({ id: 2, applied: 2 }), row({ id: 3, status: "declined", applied: 5 }), row({ id: 4, status: "confirmed", applied: 1 })])).toBe(
      `ask the owner every time, they said so (a question, never handled):\n- when which library to add\nanswers counted towards a rule so far (reuse the pattern's words when it is the same situation):\n- when ${PATTERN}: "${ANSWER}" (twice)`,
    );
  });

  it("a handled verdict on a pattern the owner wants asked about is refused", () => {
    const rows = [row({ status: "ask" })];
    expect(ruleRefusal({ verdict: "handled", pattern: PATTERN }, rows)).toBe(`handled on a pattern you want asked every time: ${PATTERN}`);
    expect(ruleRefusal({ verdict: "question", pattern: PATTERN }, rows)).toBeNull();
    expect(ruleRefusal({ verdict: "handled", pattern: "something else" }, rows)).toBeNull();
    expect(ruleRefusal({ verdict: "handled", pattern: PATTERN }, [row({ status: "counting" })])).toBeNull();
  });

  it("a planner's question takes its recommendation after an hour, never another role's, an unmarked one or a pattern asked every time", () => {
    const now = 10 * RECOMMENDED_AFTER_MS;
    const card = { kind: "ask" as const, recommended: 0, choices: [{ label: "Selector only (Recommended)" }, { label: "End to end" }], pattern: PATTERN, ts: now - RECOMMENDED_AFTER_MS };
    expect(takesRecommended(card, "plan", [], now)).toBe(0);
    expect(takesRecommended({ ...card, ts: now - RECOMMENDED_AFTER_MS + 1 }, "plan", [], now)).toBeNull();
    expect(takesRecommended(card, "build", [], now)).toBeNull();
    expect(takesRecommended({ ...card, recommended: null }, "plan", [], now)).toBeNull();
    expect(takesRecommended({ ...card, choices: [{ label: "Selector only" }, { label: "End to end" }] }, "plan", [], now)).toBeNull();
    expect(takesRecommended(card, "plan", [row({ kind: "ask", status: "ask" })], now)).toBeNull();
    expect(takesRecommended(card, "plan", [row({ kind: "ask", status: "counting" })], now)).toBe(0);
  });

  it("the proposal asks in the owner's words, with the three choices", () => {
    const { question, detail } = proposalText(row({ applied: 3, cards: [4, 8, 9] }));
    expect(question).toBe(`Three times I answered '${ANSWER}' when ${PATTERN}. Make it a rule?`);
    expect(detail).toContain("cards: #4, #8, #9");
    expect(RULE_CHOICES.map((c) => c.label)).toEqual(["yes", "not this one", "ask me each time"]);
  });

  it("the Team page's view: the file's rules with their counts, the pending ones, the asked ones", () => {
    const prompt = `x\n\n${RULES_HEADING}\n\n${ruleLine({ kind: "blocked", pattern: PATTERN, answer: ANSWER })}\n${ruleLine({ kind: "ask", pattern: "by hand", answer: "yes" })}\n`;
    const view = rulesView(prompt, [row({ status: "confirmed", applied: 4 }), row({ id: 2, applied: 2, pattern: "a flaky check", answer: "retry it" }), row({ id: 3, status: "proposed", applied: 3, pattern: "x", answer: "y" }), row({ id: 4, status: "ask", pattern: "which library", answer: "z" }), row({ id: 5, status: "declined", applied: 3 })]);
    expect(view.confirmed).toEqual([
      { kind: "blocked", pattern: PATTERN, answer: ANSWER, status: "confirmed", applied: 4, cards: [] },
      { kind: "ask", pattern: "by hand", answer: "yes", status: "confirmed", applied: 0, cards: [] },
    ]);
    expect(view.pending.map((r) => [r.pattern, r.applied, r.status])).toEqual([
      ["a flaky check", 2, "counting"],
      ["x", 3, "proposed"],
    ]);
    expect(view.asked.map((r) => r.pattern)).toEqual(["which library"]);
    expect(rulesLine(view)).toBe("2 rules · 2 pending · 1 asked every time");
    expect(rulesLine({ confirmed: [], pending: [], asked: [] })).toBe("no rules yet");
    expect(rulesLine({ confirmed: [view.confirmed[0]!], pending: [], asked: [] })).toBe("1 rule");
  });
});

// ---- the flow: three handled verdicts, the proposal, each choice, the withdrawal ----

class FakeTracker implements Tracker, CodeHost {
  kind = "fake";
  repoInfo = async () => ({ slug: P, baseBranch: "main" });
  setup = async () => [];
  ready = async () => [ISSUE];
  issue = async (id: string) => (id === ISSUE.id ? ISSUE : null);
  claim = async () => {};
  handOver = async () => {};
  release = async () => {};
  toPlan = async () => [];
  next = async () => [];
  markReady = async () => {};
  open = async () => [ISSUE];
  mark = async () => {};
  prForBranch = async () => null;
  pr = async (): Promise<PrState | null> => null;
  merge = async () => {};
  updateBranch = async () => {};
  behind = async () => false;
  touched = async () => [];
  revert = async () => ({ number: 43, url: "https://github.com/acme/widgets/pull/43", branch: "revert" });
  merged = async () => {};
  reopen = async () => {};
}

class FakeWorkspace implements Workspace {
  kind = "fake";
  root = mkdtempSync(join(tmpdir(), "shogun-learn-wt-"));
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

const TRIAGE_FILE = "---\nname: triage\non: card\nmodel: claude-sonnet-5-5\n---\n\nTriage {{issue}}: {{card}}\n\nANSWERS {{answers}}\n\nRULES {{rules}}\n";

let db: Db;
let sessions: FakeSessions;
let runs: RunManager;
let repo: string;
let rolesDir: string;
let verdict: () => Promise<TriageSessionResult>;
let prompts: string[];
let served: Served;
let api: ReturnType<typeof makeApi>;

beforeEach(() => {
  db = new Db(":memory:");
  sessions = new FakeSessions();
  prompts = [];
  verdict = async () => ({ text: "nothing" });
  repo = mkdtempSync(join(tmpdir(), "shogun-learn-repo-"));
  const builtIn = mkdtempSync(join(tmpdir(), "shogun-learn-builtin-"));
  writeFileSync(join(builtIn, "builder.md"), "---\nname: builder\n---\nWork on #{{number}}: {{title}}");
  writeFileSync(join(builtIn, "triage.md"), TRIAGE_FILE);
  rolesDir = join(repo, ".shogun", "roles");
  const tracker = new FakeTracker();
  const config = ConfigSchema.parse({ agent: { permissions: "auto" } });
  saveConfig(repo, config);
  const roles = () => loadRoles(builtIn, rolesDir);
  const deps: RunDeps = {
    db,
    project: P,
    baseBranch: "main",
    dataDir: mkdtempSync(join(tmpdir(), "shogun-learn-data-")),
    tmpRoot: mkdtempSync(join(tmpdir(), "shogun-learn-tmp-")),
    tracker,
    codeHost: tracker,
    workspace: new FakeWorkspace(),
    agent: new ClaudeAgent(),
    sessions,
    notifiers: [],
    roles,
    rolesDirs: { repo: rolesDir, builtIn },
    settings: () => ({ permissions: "auto", model: null, off: ["reviewer", "ci-fixer"], merge: { auto: false, method: "squash" } }),
    mayStart: () => true,
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    env: (id) => ({ SHOGUN_RUN_ID: id }),
    changed: () => {},
    cleanupDelayMs: 0,
    followEveryMs: 0,
    triageSession: (o: TriageSessionOptions) => {
      prompts.push(o.prompt);
      return verdict();
    },
    triageTimeoutMs: 200,
  };
  runs = new RunManager(deps);
  served = { project: P, repo, baseBranch: "main", config, tracker, codeHost: tracker, runs, roles, rolesDir, phone: null as unknown as Served["phone"], plan: null };
  api = makeApi({
    token: "test-token",
    db,
    sessions,
    projects: () => [served],
    problems: () => [],
    mode: () => "dry",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => ({ maxAgents: 3, port: 4700, projects: [repo], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: false, server: "https://ntfy.sh" } }),
    saveHome: () => {},
    reserve: async () => {},
    secrets: { view: () => [], get: () => null, set: () => {}, remove: () => {} } as unknown as Parameters<typeof makeApi>[0]["secrets"],
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
  });
});

const json = (v: Record<string, unknown>) => ({ text: `I read it.\n${JSON.stringify(v)}` });
const events = (type: string) => db.events(200, P).filter((e) => e.type === type);
const triaged = (id: number) => vi.waitFor(() => expect(db.getCard(id)!.status).not.toBe("pending"));
const headers = { host: "127.0.0.1:4700", "x-shogun-token": "test-token", "content-type": "application/json" };
const post = (path: string, body: unknown = {}) => api.request(`/api/p/${encodeURIComponent(P)}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
const get = (path: string) => api.request(`/api/p/${encodeURIComponent(P)}${path}`, { headers });

/** A blocked card on a fresh run, and its verdict applied. */
async function blocked(reason: string): Promise<Card> {
  const run = await runs.start(ISSUE, "dispatcher");
  await runs.onHook(run.id, "Stop", { last_assistant_message: `Built it.\n\nBLOCKED: ${reason}` });
  const card = db.openCards(run.id, undefined, true)[0]!;
  await triaged(card.id);
  await runs.stop(run.id);
  return db.getCard(card.id)!;
}

/** The owner's own answer on a blocked card: the precedent. */
function precedent(): Card {
  const c = db.openCard({ project: P, run_id: "old", kind: "blocked", question: "CI is red on a test the branch did not touch; carry on?", replace: false });
  db.closeCard(c.id, "answered", ANSWER);
  return db.getCard(c.id)!;
}

const handled = (precedentId: number | null, pattern = PATTERN) => json({ verdict: "handled", line: "told the builder to bring main in", answer: "Bring main in and carry on; CI covers the rest.", precedent: precedentId, pattern, why: "you said so before" });

/** Three handled cards on the precedent: the proposal card. */
async function threeTimes(): Promise<{ proposal: Card; cards: Card[] }> {
  const p = precedent();
  verdict = async () => handled(p.id);
  const cards = [await blocked("red on main's test"), await blocked("red again"), await blocked("red a third time")];
  const proposal = db.openCards(undefined, P).find((c) => c.kind === "proposal")!;
  return { proposal, cards };
}

describe("triage learns", () => {
  it("a handled verdict records its precedent and the pattern, and counts towards a rule on the owner's answer", async () => {
    const p = precedent();
    verdict = async () => handled(p.id);
    const card = await blocked("red on main's test");
    expect(card).toMatchObject({ status: "answered", triage: "handled", pattern: PATTERN });
    expect(events("triage.handled").map((e) => e.summary)).toEqual([`blocked: told the builder to bring main in (you said so before), following card ${p.id}`]);
    expect(prompts[0]).toContain(`card ${p.id}, `);
    expect(prompts[0]).toContain("RULES (none yet)");
    const [rule] = db.triageRules(P);
    expect(rule).toMatchObject({ kind: "blocked", pattern: PATTERN, answer: ANSWER, status: "counting", applied: 1, cards: [card.id] });
    // The next card is told what is counted so far.
    verdict = async () => handled(p.id);
    await blocked("red again");
    expect(prompts[1]).toContain(`- when ${PATTERN}: "${ANSWER}" (once)`);
    expect(db.triageRules(P)[0]).toMatchObject({ applied: 2 });
    expect(db.openCards(undefined, P)).toEqual([]);
  });

  it("without a precedent, or with one that is not the owner's, nothing is counted", async () => {
    verdict = async () => handled(null);
    await blocked("one");
    const ownTriage = db.openCard({ project: P, run_id: "x", kind: "blocked", question: "q", replace: false, status: "pending" });
    db.triageCard(ownTriage.id, { triage: "handled", before: { question: "q", detail: null, choices: [] } });
    db.closeCard(ownTriage.id, "answered", "carry on");
    verdict = async () => handled(ownTriage.id);
    await blocked("two");
    verdict = async () => handled(9999);
    await blocked("three");
    expect(db.triageRules(P)).toEqual([]);
    // Newest first.
    expect(events("triage.handled").map((e) => e.summary.replace(/^.*\), /, ""))).toEqual(["no precedent (card 9999 is not one of the owner's answers)", `no precedent (card ${ownTriage.id} is not one of the owner's answers)`, "no precedent"]);
  });

  it("three identical answers open one proposal, in HR's words, with yes / not this one / ask me each time", async () => {
    const { proposal, cards } = await threeTimes();
    expect(proposal).toMatchObject({ kind: "proposal", question: `Three times I answered '${ANSWER}' when ${PATTERN}. Make it a rule?`, choices: RULE_CHOICES });
    expect(proposal.detail).toContain(`cards: ${cards.map((c) => `#${c.id}`).join(", ")}`);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "proposed", applied: 3, proposal: proposal.id });
    expect(JSON.parse(db.setting(`${P}:hr.proposal:${proposal.id}`)!)).toMatchObject({ kind: "triage-rule", id: 1 });
    expect(events("hr.proposal").map((e) => [e.actor, e.summary])).toEqual([["hr", `HR proposes to make a rule of "${ANSWER}" when ${PATTERN}: the owner decides, in the inbox`]]);
    expect(db.hrMessages(P).at(-1)).toMatchObject({ who: "change" });
    const item = inboxItem({ ...proposal, run: null });
    expect(item).toMatchObject({ verb: "APPLY", group: "decisions", what: "triage asks to make a rule of your answers", needs: "Make it a rule, not this one, or ask you each time." });
    // A fourth handled card while it is proposed counts, and opens no second card.
    const p = db.pastAnswers(P, "blocked")[0]!;
    verdict = async () => handled(p.id);
    await blocked("a fourth");
    expect(db.openCards(undefined, P).filter((c) => c.kind === "proposal")).toHaveLength(1);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "proposed", applied: 4 });
  });

  it("yes writes the rule into .shogun/roles/triage.md, made from the built-in role, and later cards get it", async () => {
    const { proposal } = await threeTimes();
    expect(existsSync(join(rolesDir, "triage.md"))).toBe(false);
    expect((await post(`/cards/${proposal.id}/answer`, { option: 0 })).status).toBe(200);
    const file = readFileSync(join(rolesDir, "triage.md"), "utf8");
    expect(file).toBe(withRule(TRIAGE_FILE, { kind: "blocked", pattern: PATTERN, answer: ANSWER }));
    expect(confirmedRules(file)).toEqual([{ kind: "blocked", pattern: PATTERN, answer: ANSWER }]);
    expect(db.getCard(proposal.id)).toMatchObject({ status: "answered", answer: "yes" });
    expect(db.setting(`${P}:hr.proposal:${proposal.id}`)).toBeNull();
    expect(db.triageRules(P)[0]).toMatchObject({ status: "confirmed", proposal: null });
    expect(events("hr.proposal.applied").map((e) => [e.actor, e.summary])).toEqual([["owner", `the owner made a rule of "${ANSWER}" when ${PATTERN}: written to .shogun/roles/triage.md, left uncommitted`]]);
    // The next card's prompt is the repository's file now: the rule is in it, and nothing is counted any more.
    verdict = async () => handled(null);
    await blocked("red once more");
    expect(prompts.at(-1)).toContain(`${RULES_HEADING}\n\n`);
    expect(prompts.at(-1)).toContain(ruleLine({ kind: "blocked", pattern: PATTERN, answer: ANSWER }));
    expect(prompts.at(-1)).toContain("RULES (none yet)");
    // Team lists it with its count.
    const team = teamView({ roles: served.roles(), off: [], config: served.config, stats: [], rules: runs.learn.view() });
    const triage = team.groups.find((g) => g.key === "inbox")!.roles[0]!;
    expect(triage.rules).toEqual({ confirmed: [{ kind: "blocked", pattern: PATTERN, answer: ANSWER, status: "confirmed", applied: 3, cards: expect.any(Array) }], pending: [], asked: [] });
    expect(((await (await get("/team")).json()) as { groups: Array<{ key: string; roles: Array<{ rules: unknown }> }> }).groups.find((g) => g.key === "inbox")!.roles[0]!.rules).toMatchObject({ confirmed: [{ applied: 3 }] });
  });

  it("yes adds to the repository's own file when there is one", async () => {
    mkdirSync(rolesDir, { recursive: true });
    writeFileSync(join(rolesDir, "triage.md"), `${TRIAGE_FILE}\n## Also\n\nBe brief.\n`);
    const { proposal } = await threeTimes();
    runs.learn.choose(proposal, 0);
    const file = readFileSync(join(rolesDir, "triage.md"), "utf8");
    expect(file.endsWith(`## Also\n\nBe brief.\n\n${RULES_HEADING}\n\nThe owner said these once, on three cards each. Apply them without a precedent, and name the rule's pattern in \`pattern\`.\n\n${ruleLine({ kind: "blocked", pattern: PATTERN, answer: ANSWER })}\n`)).toBe(true);
  });

  it("not this one never proposes it again", async () => {
    const { proposal } = await threeTimes();
    expect((await post(`/cards/${proposal.id}/answer`, { option: 1 })).status).toBe(200);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "declined", proposal: null });
    expect(existsSync(join(rolesDir, "triage.md"))).toBe(false);
    expect(events("hr.proposal.declined").map((e) => e.summary)).toEqual([`the owner will not make a rule of "${ANSWER}" when ${PATTERN}`]);
    const p = db.pastAnswers(P, "blocked")[0]!;
    verdict = async () => handled(p.id);
    await blocked("again");
    await blocked("and again");
    await blocked("and once more");
    expect(db.openCards(undefined, P)).toEqual([]);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "declined", applied: 6 });
    expect(runs.learn.view().pending).toEqual([]);
  });

  it("ask me each time makes the pattern a question: a handled verdict on it is refused", async () => {
    const { proposal } = await threeTimes();
    expect((await post(`/cards/${proposal.id}/answer`, { option: 2 })).status).toBe(200);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "ask" });
    expect(events("hr.proposal.applied").map((e) => e.summary)).toEqual([`the owner wants to be asked every time when ${PATTERN}`]);
    const p = db.pastAnswers(P, "blocked")[0]!;
    verdict = async () => handled(p.id);
    const card = await blocked("red yet again");
    expect(prompts.at(-1)).toContain(`ask the owner every time, they said so (a question, never handled):\n- when ${PATTERN}`);
    expect(card).toMatchObject({ triage: "failed" });
    expect(events("triage.failed").map((e) => e.summary)).toEqual([`blocked: handled on a pattern you want asked every time: ${PATTERN}`]);
    expect(runs.learn.view().asked.map((r) => r.pattern)).toEqual([PATTERN]);
  });

  it("dismissing the proposal leaves it for later: the count starts again", async () => {
    const { proposal } = await threeTimes();
    expect((await post(`/cards/${proposal.id}/dismiss`)).status).toBe(200);
    expect(db.getCard(proposal.id)!.status).toBe("dismissed");
    expect(db.triageRules(P)[0]).toMatchObject({ status: "counting", applied: 0, cards: [], proposal: null });
    expect(events("hr.proposal.declined")[0]!.summary).toMatch(/left the rule for later/);
    const p = db.pastAnswers(P, "blocked")[0]!;
    verdict = async () => handled(p.id);
    await blocked("again");
    await blocked("and again");
    expect(db.openCards(undefined, P)).toEqual([]);
    await blocked("the third");
    expect(db.openCards(undefined, P).filter((c) => c.kind === "proposal")).toHaveLength(1);
  });

  it("a rule the owner answers against twice is withdrawn from the file, and proposed again only after three new answers", async () => {
    const { proposal } = await threeTimes();
    runs.learn.choose(proposal, 0);
    const file = join(rolesDir, "triage.md");
    expect(confirmedRules(readFileSync(file, "utf8"))).toHaveLength(1);
    const asked = async () => {
      verdict = async () => json({ verdict: "question", line: "#7: main is red on a test the branch did not touch. Carry on, or fix main first?", choices: ["carry on", "fix main first"], pattern: PATTERN, why: "" });
      const run = await runs.start(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: "Built it.\n\nBLOCKED: red on main" });
      const card = db.openCards(run.id, undefined, true)[0]!;
      await triaged(card.id);
      expect(db.getCard(card.id)).toMatchObject({ triage: "question", pattern: PATTERN });
      return { run, card: db.getCard(card.id)! };
    };
    // Answered as the rule says: nothing changes.
    let { run, card } = await asked();
    await runs.answer(card.id, { text: "bring main in and carry on" });
    await runs.stop(run.id);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "confirmed", overrides: 0 });
    // Answered otherwise, once: a note; twice: withdrawn.
    ({ run, card } = await asked());
    await runs.answer(card.id, { option: 1 });
    await runs.stop(run.id);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "confirmed", overrides: 1 });
    expect(events("triage.rule.overridden").map((e) => [e.actor, e.summary])).toEqual([["owner", `you answered "fix main first" where the rule says "${ANSWER}" when ${PATTERN}: once more withdraws it`]]);
    expect(confirmedRules(readFileSync(file, "utf8"))).toHaveLength(1);
    ({ run, card } = await asked());
    await runs.answer(card.id, { text: "Fix main first, always." });
    await runs.stop(run.id);
    expect(db.triageRules(P)[0]).toMatchObject({ status: "counting", applied: 0, cards: [], overrides: 0 });
    expect(events("triage.rule.withdrawn").map((e) => e.summary)).toEqual([`the rule "${ANSWER}" when ${PATTERN} was withdrawn: you answered otherwise twice, last "Fix main first, always."; proposed again after three new identical answers`]);
    expect(confirmedRules(readFileSync(file, "utf8"))).toEqual([]);
    expect(readFileSync(file, "utf8")).toContain(RULES_HEADING);
    expect(runs.learn.view()).toEqual({ confirmed: [], pending: [], asked: [] });
    // Triage's own answer to its question never counts as the owner's.
    expect(events("triage.rule.overridden")).toHaveLength(1);
    // Three new identical answers propose it again.
    const p = db.pastAnswers(P, "blocked")[0]!;
    verdict = async () => handled(p.id);
    await blocked("one");
    await blocked("two");
    expect(db.openCards(undefined, P).filter((c) => c.kind === "proposal")).toEqual([]);
    await blocked("three");
    expect(db.openCards(undefined, P).filter((c) => c.kind === "proposal")).toHaveLength(1);
  });

  it("a proposal whose rule is gone closes on the click, and a text answer is refused", async () => {
    const { proposal } = await threeTimes();
    expect((await post(`/cards/${proposal.id}/answer`, { text: "sure" })).status).toBe(400);
    expect(db.getCard(proposal.id)!.status).toBe("open");
    db.deleteSetting(`${P}:hr.proposal:${proposal.id}`);
    expect((await post(`/cards/${proposal.id}/answer`, { option: 0 })).status).toBe(400);
    expect(db.getCard(proposal.id)!.status).toBe("dismissed");
    expect(existsSync(join(rolesDir, "triage.md"))).toBe(false);
  });
});
