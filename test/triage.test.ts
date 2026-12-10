import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { ntfyMessage } from "../src/adapters/ntfy.ts";
import { Db } from "../src/core/db.ts";
import { loadRoles, parseRole, parseTrigger, placeholderWarnings, roleOnCards, triggerText } from "../src/core/roles.ts";
import { REPORT_CHOICES } from "../src/core/report-answer.ts";
import { RunManager, type RunDeps } from "../src/core/runs.ts";
import { grantChoices, grantedNote, skipText } from "../src/core/grants.ts";
import { answersText, cardText, checksText, checkVerdict, feedText, fitted, parseVerdict, REPORT_RULES, resultText, rewritten, TRIAGED, type TriageSessionOptions, type TriageSessionResult } from "../src/core/triage.ts";
import type { Card, CodeHost, Grants, Issue, Notifier, PrState, Run, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { inboxItem, inboxView, words } from "../src/inbox.ts";
import { groupOf, whenText } from "../src/team.ts";

const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "GET /health returns ok", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };

class FakeTracker implements Tracker, CodeHost {
  kind = "fake";
  log: string[] = [];
  checks: PrState["checks"] = "green";
  head = "1f3a9c0";
  mergeable: PrState["mergeable"] = true;
  repoInfo = async () => ({ slug: "acme/widgets", baseBranch: "main" });
  setup = async () => [];
  ready = async () => [ISSUE];
  issue = async (id: string) => (id === ISSUE.id ? ISSUE : null);
  claim = async (n: string) => void this.log.push(`claim ${n}`);
  handOver = async (n: string, pr: number) => void this.log.push(`handOver ${n} ${pr}`);
  release = async (n: string) => void this.log.push(`release ${n}`);
  toPlan = async () => [];
  next = async () => [];
  markReady = async (n: string) => void this.log.push(`markReady ${n}`);
  open = async () => [ISSUE];
  mark: (n: string, as: string) => Promise<void> = async () => {};
  prForBranch = async () => null;
  pr = async (number: number): Promise<PrState | null> => (number === 41 ? { number, url: "https://github.com/acme/widgets/pull/41", state: "open", checks: this.checks, branch: "shogun/7-add-a-health-endpoint", head: this.head, mergeable: this.mergeable, held: false, files: ["src/health.ts"] } : null);
  merge = async () => {};
  updateBranch = async () => {};
  behind = async () => false;
  touched = async () => [];
  revert = async () => ({ number: 43, url: "https://github.com/acme/widgets/pull/43", branch: "revert" });
  merged = async (n: string) => void this.log.push(`merged ${n}`);
  reopen = async (n: string) => void this.log.push(`reopen ${n}`);
}

class FakeWorkspace implements Workspace {
  kind = "fake";
  root = mkdtempSync(join(tmpdir(), "shogun-triage-wt-"));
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
  started: string[] = [];
  start = async (name: string, _cwd: string, script: string) => { this.started.push(script); this.alive.set(name, { dead: false, exitStatus: null }); };
  list = async () => this.alive;
  capture = async () => "";
  sendText = async (_: string, text: string) => void this.sent.push(`text:${text}`);
  sendKeys = async (_: string, keys: string[]) => void this.sent.push(`keys:${keys.join(",")}`);
  kill = async (name: string) => void this.alive.delete(name);
  attachCommand = (name: string) => `attach ${name}`;
}

/** A phone that records what reached it. */
class FakePhone implements Notifier {
  kind = "fake-phone";
  got: Array<{ kind: string; question: string }> = [];
  cardOpened = async (card: Card) => void this.got.push({ kind: card.kind, question: card.question });
}

const TRIAGE_ROLE = parseRole("triage.md", "---\nname: triage\non: card\nmodel: claude-sonnet-5-5\n---\nTriage {{issue}}: {{card}}\n\nFEED {{feed}}\n\nMESSAGE {{message}}\n\nCHECKS {{checks}}\n\nREFS {{refs}}\n\nANSWERS {{answers}}", "built-in");

let db: Db;
let tracker: FakeTracker;
let sessions: FakeSessions;
let phone: FakePhone;
let deps: RunDeps;
let runs: RunManager;
/** What the fake triage session answers; the prompts it was given. */
let verdict: () => Promise<TriageSessionResult>;
let prompts: string[];
let off: string[];
let hosts: string[];

beforeEach(() => {
  db = new Db(":memory:");
  tracker = new FakeTracker();
  sessions = new FakeSessions();
  phone = new FakePhone();
  prompts = [];
  off = [];
  hosts = [];
  verdict = async () => ({ text: "nothing" });
  deps = {
    db,
    project: "acme/widgets",
    baseBranch: "main",
    dataDir: mkdtempSync(join(tmpdir(), "shogun-triage-test-")),
    tmpRoot: mkdtempSync(join(tmpdir(), "shogun-triage-tmp-")),
    tracker,
    codeHost: tracker,
    workspace: new FakeWorkspace(),
    agent: new ClaudeAgent(),
    agents: { codex: new CodexAgent() },
    sessions,
    notifiers: [phone],
    roles: () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in"), TRIAGE_ROLE],
    settings: () => ({ permissions: "auto", model: null, hosts, off: [...off, "reviewer", "ci-fixer"], merge: { auto: false, method: "squash" } }),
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
});

const json = (v: Record<string, unknown>) => ({ text: `I read it.\n${JSON.stringify(v)}` });
const events = (type: string) => db.events(100).filter((e) => e.type === type);
/** Waits for triage to end: the card is no longer pending. */
const triaged = (id: number) => vi.waitFor(() => expect(db.getCard(id)!.status).not.toBe("pending"));
const blocked = async (reason = "PR #34308 is open but CI stays red on tripProposer.test.js, which fails on main as well; the endpoint itself is done and its own tests pass") => {
  const run = await runs.start(ISSUE, "dispatcher");
  await runs.onHook(run.id, "Stop", { last_assistant_message: `I built the weekly-review endpoint.\n\nBLOCKED: ${reason}` });
  const card = db.openCards(run.id, undefined, true)[0]!;
  return { run, card };
};

describe("the verdict", () => {
  it("is the last line of JSON, with its fields trimmed", () => {
    expect(parseVerdict('Thinking...\n{"verdict":"question","line":" #7: built, but main is red. Fix main first, or merge anyway? ","choices":["fix main first"," merge anyway"],"why":"main is red"}')).toEqual({ verdict: "question", line: "#7: built, but main is red. Fix main first, or merge anyway?", answer: null, choices: ["fix main first", "merge anyway"], why: "main is red", precedent: null, pattern: "" });
    expect(parseVerdict('{"verdict":"handled","line":"told it to merge main in","answer":"Bring main in and carry on."}\n')).toMatchObject({ verdict: "handled", answer: "Bring main in and carry on.", precedent: null, pattern: "" });
    // The precedent is a card's number, as a number or as the list names it; the pattern is a few words.
    expect(parseVerdict('{"verdict":"handled","line":"x","answer":"y","precedent":12,"pattern":" main is red  on a check\\nthe branch did not touch "}')).toMatchObject({ precedent: 12, pattern: "main is red on a check the branch did not touch" });
    expect(parseVerdict('{"verdict":"handled","line":"x","answer":"y","precedent":"card 12"}')).toMatchObject({ precedent: 12 });
    expect(parseVerdict('{"verdict":"handled","line":"x","answer":"y","precedent":"none"}')).toMatchObject({ precedent: null });
    // Waits names the work it waits for.
    expect(parseVerdict('{"verdict":"waits","line":"#7 needs #41 first","on":" #41 ","why":"it adds the table"}')).toEqual({ verdict: "waits", line: "#7 needs #41 first", answer: null, choices: [], why: "it adds the table", precedent: null, pattern: "", on: "#41" });
    expect(parseVerdict('{"verdict":"waits","line":"x"}')).not.toHaveProperty("on");
    expect(parseVerdict("no json here")).toBeNull();
    expect(parseVerdict('{"verdict":"merge","line":"x"}')).toBeNull();
    expect(parseVerdict("{not json}")).toBeNull();
  });

  it("must fit the card: one short line, two or three short choices where the agent gave none, handled only where a session waits", () => {
    const blockedCard = { kind: "blocked" as const, choices: [] };
    const ok = { verdict: "question" as const, line: "#7: built, but main is red. Fix main first, or merge anyway?", answer: null, choices: ["fix main first", "merge anyway"], why: "" };
    expect(checkVerdict(ok, blockedCard, true)).toBeNull();
    expect(checkVerdict({ ...ok, line: "" }, blockedCard, true)).toBe("no line");
    expect(checkVerdict({ ...ok, line: "a".repeat(161) }, blockedCard, true)).toMatch(/161 characters, over 160/);
    expect(checkVerdict({ ...ok, line: "one\ntwo" }, blockedCard, true)).toMatch(/2 lines/);
    expect(checkVerdict({ ...ok, choices: ["only one"] }, blockedCard, true)).toMatch(/1 choices/);
    expect(checkVerdict({ ...ok, choices: ["a", "b", "c", "d"] }, blockedCard, true)).toMatch(/4 choices/);
    expect(checkVerdict({ ...ok, choices: ["a", "b".repeat(41)] }, blockedCard, true)).toMatch(/over 40 characters/);
    // A note on a report is the rewrite itself: the owner reads triage's line, not the agent's text.
    const report = { kind: "report" as const, choices: [] };
    const note = { verdict: "note" as const, line: "#7: PR #41 adds the health endpoint, reviewed OK.\nNothing is on you but the merge.", answer: null, choices: [], why: "" };
    expect(checkVerdict(note, report, false)).toMatch(/can only be rewritten/);
    expect(fitted(note, report)).toMatchObject({ verdict: "question", choices: [] });
    expect(checkVerdict(fitted(note, report), report, false)).toBeNull();
    expect(fitted(note, blockedCard)).toEqual(note);
    // A card with choices of its own keeps them: the agent's are not checked.
    expect(checkVerdict({ ...ok, choices: [] }, { kind: "blocked", choices: [{ label: "try again" }, { label: "stop the run" }] }, true)).toBeNull();
    expect(checkVerdict({ ...ok, choices: [] }, { kind: "failed", choices: [{ label: "retry" }, { label: "leave it" }] }, false)).toBeNull();
    // A report is two lines at most, no choices.
    expect(checkVerdict({ ...ok, line: "The endpoint is built and reviewed.\nNothing is on you: merge it when you like.", choices: [] }, { kind: "report", choices: [] }, false)).toBeNull();
    expect(checkVerdict({ ...ok, line: "one\ntwo\nthree", choices: [] }, { kind: "report", choices: [] }, false)).toMatch(/3 lines/);
    // A report's lines are read on the board: each may run to 240 characters.
    expect(checkVerdict({ ...ok, line: `${"a".repeat(240)}\nNothing is on you.`, choices: [] }, { kind: "report", choices: [] }, false)).toBeNull();
    expect(checkVerdict({ ...ok, line: `${"a".repeat(241)}\nNothing is on you.`, choices: [] }, { kind: "report", choices: [] }, false)).toMatch(/241 characters, over 240/);
    const longReport = fitted({ ...ok, line: `${"The endpoint is built and reviewed. ".repeat(9)}\nNothing is on you.` }, report);
    expect(checkVerdict(longReport, report, false)).toBeNull();
    expect(longReport.line.split("\n")[0]).toMatch(/…$/);
    expect(longReport.line.split("\n")[0]!.length).toBeLessThanOrEqual(240);
    // Handled needs an answer and someone to give it to.
    const handled = { ...ok, verdict: "handled" as const, answer: "Bring main in and carry on.", choices: [] };
    expect(checkVerdict(handled, blockedCard, true)).toBeNull();
    expect(checkVerdict({ ...handled, answer: null }, blockedCard, true)).toBe("handled without an answer");
    expect(checkVerdict(handled, blockedCard, false)).toMatch(/the run has ended/);
    expect(checkVerdict(handled, { kind: "report", choices: [] }, true)).toMatch(/can only be rewritten, not handled/);
    expect(checkVerdict({ ...ok, verdict: "note", choices: [] }, { kind: "plan", choices: [{ label: "build it" }, { label: "not now" }] }, true)).toMatch(/can only be rewritten, not note/);
    const hostCard = { kind: "blocked" as const, choices: [{ label: "allow data.example.org for this project" }, { label: "use another source" }] };
    expect(checkVerdict({ ...handled, answer: "Build the data from another reachable source." }, hostCard, true, ["data.example.org"])).toMatch(/owner decides/);
    expect(checkVerdict({ ...note, line: "the builder can use a different source" }, hostCard, true, ["data.example.org"])).toMatch(/owner decides/);
    expect(checkVerdict({ ...handled, answer: "Build the data from another reachable source." }, hostCard, true)).toBeNull();
    expect(checkVerdict({ ...handled, answer: "allow data.example.org" }, hostCard, true)).toMatch(/cannot allow/);
    expect(checkVerdict({ ...handled, answer: "allow data.example.org" }, blockedCard, true)).toMatch(/cannot allow/);
    expect(checkVerdict(ok, hostCard, true, ["data.example.org"])).toBeNull();
    // Waits: on an ask or a blocked card, naming an issue, a pull request or the base.
    const waits = { verdict: "waits" as const, line: "#7 needs #41 first", answer: null, choices: [], why: "", on: "#41" };
    for (const on of ["#41", "ENG-12", "PR #41", "base"]) expect(checkVerdict({ ...waits, on }, blockedCard, true)).toBeNull();
    expect(checkVerdict(waits, { kind: "ask", choices: [{ label: "a" }, { label: "b" }] }, true)).toBeNull();
    expect(checkVerdict(waits, blockedCard, false)).toBeNull();
    expect(checkVerdict(waits, { kind: "report", choices: [] }, false)).toMatch(/can only be rewritten, not waits/);
    expect(checkVerdict(waits, { kind: "failed", choices: [{ label: "retry" }] }, false)).toMatch(/can only be rewritten, not waits/);
    expect(checkVerdict(waits, { kind: "plan", choices: [{ label: "build it" }] }, false)).toMatch(/can only be rewritten, not waits/);
    expect(checkVerdict({ ...waits, on: undefined }, blockedCard, true)).toBe("waits without the work it waits for");
    expect(checkVerdict({ ...waits, on: "the schema change" }, blockedCard, true)).toBe("waits without the work it waits for");
    expect(fitted(waits, blockedCard)).toEqual(waits);
  });

  it("rewrites the card: the line as its text, the agent's choices only where it had none", () => {
    const v = { verdict: "question" as const, line: "  #7: built, but main is red.  Fix main first, or merge anyway? ", answer: null, choices: ["fix main first", "merge anyway"], why: "" };
    expect(rewritten({ kind: "blocked", choices: [] }, v)).toEqual({ question: "#7: built, but main is red. Fix main first, or merge anyway?", choices: [{ label: "fix main first" }, { label: "merge anyway" }] });
    const own = [{ label: "try again" }, { label: "stop the run" }];
    expect(rewritten({ kind: "blocked", choices: own }, v)).toEqual({ question: "#7: built, but main is red. Fix main first, or merge anyway?", choices: own });
    expect(rewritten({ kind: "report", choices: [] }, { ...v, line: "What changed: the endpoint.\n\nNothing is on you." })).toEqual({ question: "What changed: the endpoint.\nNothing is on you.", choices: [] });
  });

  it("is read from the stream's result line", () => {
    expect(resultText('{"type":"system","subtype":"init"}\n{"type":"assistant"}\n{"type":"result","result":"done\\n{\\"verdict\\":\\"note\\",\\"line\\":\\"x\\"}"}\n')).toBe('done\n{"verdict":"note","line":"x"}');
    expect(resultText("nothing\n")).toBeNull();
  });
});

describe("what the prompt gets", () => {
  it("says the card, whether its run waits, the feed oldest first, the checks and the past answers", () => {
    expect(cardText({ kind: "blocked", question: "CI is red", detail: "the tail", choices: [] }, { status: "idle", role: "builder" })).toBe("kind: blocked (the builder's session is paused on it: a handled answer goes to the session)\n\nCI is red\n\ndetail:\nthe tail");
    expect(cardText({ kind: "blocked", question: "CI is red", detail: null, choices: [{ label: "try again" }, { label: "stop the run" }] }, { status: "failed", role: "builder" })).toContain("choices (the owner's, kept as they are):\na) try again\nb) stop the run");
    expect(cardText({ kind: "report", question: "ready", detail: null, choices: [] }, { status: "done", role: "builder" })).toMatch(/^kind: report \(a report: it can only be rewritten\)/);
    expect(feedText([{ id: 2, project: "p", run_id: "r", ts: 0, actor: "agent", type: "turn.end", summary: "BLOCKED: x" }, { id: 1, project: "p", run_id: "r", ts: 0, actor: "agent", type: "tool", summary: "Bash: pnpm test" }])).toBe("00:00 agent tool: Bash: pnpm test\n00:00 agent turn.end: BLOCKED: x");
    expect(feedText([])).toBe("(nothing yet)");
    expect(checksText(null, "main", null)).toBe("(no pull request)");
    expect(checksText({ number: 41, url: "u", state: "open", checks: "red", branch: "b", head: "h", mergeable: false, held: false, files: null }, "main", 41)).toMatch(/^pull request #41 \(u\): open, head h, checks red, conflicts with its base\nthe base branch is main/);
    expect(answersText([])).toBe("(none yet)");
    expect(answersText([{ question: "which framework", answer: "the one in package.json", ts: 0 }])).toBe('- 1970-01-01: asked "which framework" → answered "the one in package.json"');
    expect(answersText([{ id: 12, question: "which framework", answer: "the one in package.json", ts: 0 }])).toBe('- card 12, 1970-01-01: asked "which framework" → answered "the one in package.json"');
  });

  it("the database keeps the owner's answers by kind, never triage's own, newest first", () => {
    const a = db.openCard({ project: "acme/widgets", run_id: "r1", kind: "blocked", question: "first", replace: false });
    db.closeCard(a.id, "answered", "merge main in");
    const b = db.openCard({ project: "acme/widgets", run_id: "r2", kind: "blocked", question: "second", replace: false, status: "pending" });
    db.triageCard(b.id, { triage: "handled", before: { question: "second", detail: null, choices: [] } });
    db.closeCard(b.id, "answered", "Bring main in.");
    const c = db.openCard({ project: "acme/widgets", run_id: "r3", kind: "blocked", question: "third", replace: false, status: "pending" });
    db.triageCard(c.id, { triage: "question", question: "#7: short?", before: { question: "third, at length", detail: null, choices: [] } });
    db.closeCard(c.id, "answered", "fix main first");
    const d = db.openCard({ project: "acme/widgets", run_id: "r4", kind: "ask", question: "other kind", replace: false });
    db.closeCard(d.id, "answered", "yes");
    const e = db.openCard({ project: "acme/widgets", run_id: "r5", kind: "blocked", question: "dismissed", replace: false });
    db.closeCard(e.id, "dismissed", "the run finished");
    expect(db.pastAnswers("acme/widgets", "blocked").map((r) => [r.question, r.answer])).toEqual([
      ["third, at length", "fix main first"],
      ["first", "merge main in"],
    ]);
  });
});

describe("triage on a card", () => {
  it("keeps a named refused source for the owner and preserves its allow choice", async () => {
    tracker.issue = async () => ({ ...ISSUE, body: "Use https://data.example.org/elements as the data source." });
    verdict = async () => json({ verdict: "handled", line: "Use another reachable source", answer: "Build the data from another reachable source." });
    const run = await runs.start(ISSUE, "dispatcher");
    const transcript = join(deps.dataDir, "refusal.jsonl");
    writeFileSync(transcript, `${JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tool-1", content: "<sandbox_violations>\ndeny network-outbound data.example.org:443 (host is not on the allow list)\n</sandbox_violations>" }] } })}\n`);
    await runs.onHook(run.id, "PostToolUseFailure", { tool_name: "Bash", tool_use_id: "tool-1", tool_input: { command: "curl https://data.example.org/elements" }, error: "Exit code 1", transcript_path: transcript });
    await runs.onHook(run.id, "PostToolUseFailure", { tool_name: "Bash", tool_use_id: "tool-2", tool_input: { command: "curl https://data.example.org/elements" }, error: "CONNECT tunnel failed, response 403" });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: sandbox refused the source" });
    const card = db.openCards(run.id, undefined, true)[0]!;
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "failed", choices: [{ label: "allow data.example.org for this project" }, { label: "use another source" }, { label: "stop the run" }] });
    expect(events("net.refused")).toHaveLength(1);
    expect(events("triage.failed")[0]?.summary).toMatch(/owner decides/);
  });

  it("keeps a source named at the end of a sentence for the owner", async () => {
    tracker.issue = async () => ({ ...ISSUE, body: "The element data comes from data.example.org." });
    verdict = async () => json({ verdict: "handled", line: "Use another reachable source", answer: "Build the data from another reachable source." });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    const card = db.openCards(run.id, undefined, true)[0]!;
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "failed" });
    expect(events("triage.failed")[0]?.summary).toMatch(/owner decides/);
  });

  it("lets triage choose another source when the issue leaves it open", async () => {
    verdict = async () => json({ verdict: "handled", line: "Use another reachable source", answer: "Build the data from another reachable source." });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    const card = db.openCards(run.id, undefined, true)[0]!;
    await triaged(card.id);
    expect(db.getCard(card.id)?.triage).toBe("handled");
    expect(sessions.sent).toContain("text:Build the data from another reachable source.");
  });

  it("leaves a named source on the owner's card when triage says note", async () => {
    tracker.issue = async () => ({ ...ISSUE, body: "Use https://data.example.org/elements as the data source." });
    verdict = async () => json({ verdict: "note", line: "Another source will do" });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    const card = db.openCards(run.id, undefined, true)[0]!;
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "failed" });
    expect(events("triage.failed")[0]?.summary).toMatch(/owner decides/);
  });

  it("does not offer the sandbox's built-in hosts when a request redirects to a refused host", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://github.com/acme/data https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    expect(events("net.refused").map((e) => e.summary)).toEqual([expect.stringContaining("data.example.org")]);
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    expect(db.openCards(run.id)[0]?.choices.map((choice) => choice.label)).toEqual(["allow data.example.org for this project", "use another source", "stop the run"]);
  });

  it("adds an allow choice after the agent's ask options", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "wget https://data.example.org/elements", text: "X-Proxy-Error: blocked-by-allowlist", toolUseId: null });
    await runs.onSignal(run, { kind: "ask", questions: [{ question: "Which source?", options: [{ label: "Wait" }, { label: "Continue" }] }] });
    expect(db.openCards(run.id)[0]?.choices.map((choice) => choice.label)).toEqual(["Wait", "Continue", "allow data.example.org for this project"]);
  });

  it("reads a Codex shell result beside its pull request signal", () => {
    expect(new CodexAgent().signals("PostToolUse", { tool_name: "Bash", tool_use_id: "cmd-1", tool_input: { command: "curl https://data.example.org/file" }, tool_response: "Tunnel connection failed: 403" })).toEqual([{ kind: "output", text: "Tunnel connection failed: 403", toolUseId: "cmd-1", command: "curl https://data.example.org/file", errors: "" }]);
  });

  it("resumes with the newly allowed host without spending a recovery resume", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "started", sessionId: "session-1" });
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    const card = db.openCards(run.id)[0]!;
    hosts.push("data.example.org");
    await runs.allowHost(card.id, "data.example.org");
    expect(db.getCard(card.id)?.status).toBe("answered");
    expect(db.getRun(run.id)?.resumes).toBe(0);
    expect(events("host.allowed")).toHaveLength(1);
    expect(events("answer")).toEqual([expect.objectContaining({ actor: "owner", run_id: run.id, summary: "blocked: allow data.example.org for this project" })]);
    expect(sessions.started).toHaveLength(2);
    expect(readFileSync(sessions.started[1]!, "utf8")).toContain("The owner allowed data.example.org for this project");
    const settings = JSON.parse(readFileSync(join(deps.dataDir, "runs", run.id, "settings.json"), "utf8"));
    expect(settings.sandbox.network.allowedDomains).toContain("data.example.org");
    expect(readFileSync(join(deps.dataDir, "runs", run.id, "resume.txt"), "utf8")).toContain("The owner allowed data.example.org for this project");
  });

  it("tells the builder to name the replacement source and lets the owner stop instead", async () => {
    off = ["triage"];
    const first = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(first, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(first.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    const card = db.openCards(first.id)[0]!;
    await runs.answer(card.id, { option: 1 });
    expect(sessions.sent.at(-1)).toContain("say in the pull request which source and licence you used");
    expect(db.getRun(first.id)?.status).toBe("working");
    await runs.onSignal(first, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(first.id, "Stop", { last_assistant_message: "BLOCKED: still refused" });
    const next = db.openCards(first.id)[0]!;
    await runs.answer(next.id, { option: 2 });
    expect(db.getRun(first.id)?.status).toBe("stopped");
  });

  it("uses a blocked card's labels after Settings allows its host", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    const card = db.openCards(run.id)[0]!;
    hosts.push("data.example.org");
    expect(runs.refusedOn(run)).toEqual([]);
    await runs.answer(card.id, { option: 1 });
    expect(sessions.sent.at(-1)).toContain("say in the pull request which source and licence you used");
    expect(db.getRun(run.id)?.status).toBe("working");
  });

  it("still stops when Settings allows the host before the owner answers", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    const card = db.openCards(run.id)[0]!;
    hosts.push("data.example.org");
    await runs.answer(card.id, { option: 2 });
    expect(db.getRun(run.id)?.status).toBe("stopped");
    expect(sessions.sent).toEqual([]);
  });

  it("does not attach an old refusal to a later unrelated card", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: source refused" });
    await runs.answer(db.openCards(run.id)[0]!.id, { option: 1 });
    await runs.onHook(run.id, "Stop", { last_assistant_message: "BLOCKED: the tests need Postgres" });
    expect(db.openCards(run.id)[0]?.choices).toEqual([]);
  });

  it("cancels an ask screen before telling the session to use another source", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "output", command: "curl https://data.example.org/elements", text: "CONNECT tunnel failed, response 403", toolUseId: null });
    await runs.onSignal(run, { kind: "ask", questions: [{ question: "Use another source?", options: [{ label: "Wait" }, { label: "Continue" }] }] });
    const card = db.openCards(run.id)[0]!;
    await runs.answer(card.id, { text: "use another source" });
    expect(sessions.sent).toEqual([`keys:${new ClaudeAgent().cancelKeys().join(",")}`, expect.stringContaining("text:The owner says: don't wait for data.example.org")]);
  });

  it("holds the card pending, off the inbox and the phone, while the role reads it", async () => {
    let answer!: (r: TriageSessionResult) => void;
    verdict = () => new Promise((resolve) => (answer = resolve));
    const { run, card } = await blocked();
    expect(card.status).toBe("pending");
    expect(db.openCards()).toEqual([]);
    expect(db.openCards(run.id, undefined, true)).toHaveLength(1);
    expect(inboxView(db.openCards().map((c) => ({ ...c, run })))).toEqual([]);
    expect(phone.got).toEqual([]);
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain("Triage #7: kind: blocked (the builder's session is paused on it");
    expect(prompts[0]).toContain("CI stays red on tripProposer.test.js");
    expect(prompts[0]).toContain("MESSAGE I built the weekly-review endpoint.");
    expect(prompts[0]).toContain("CHECKS (no pull request)");
    expect(prompts[0]).toContain("REFS PR #34308: not read");
    expect(prompts[0]).toContain("ANSWERS (none yet)");
    answer(json({ verdict: "question", line: "#7: the weekly-review endpoint is built, but main's own tests are red so it can't merge. Fix main first, or merge anyway?", choices: ["fix main first", "merge anyway"], why: "main is red" }));
    await triaged(card.id);
  });

  /** The triage session's options, with one Bedrock account on the machine whose check says `reason`, and a triage role that names no model. */
  const onBedrock = async (reason: string | null) => {
    const seen: TriageSessionOptions[] = [];
    deps.triageSession = (o) => (seen.push(o), Promise.resolve(json({ verdict: "note", line: "#7: blocked on main's red tests." })));
    deps.accounts = () => [{ name: "credits", agent: "claude", provider: "bedrock", aws: { profile: "sample", region: "us-east-1" }, budget: { credit: 100, expires: "2030-12-31" } }];
    deps.roles = () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in"), parseRole("triage.md", "---\nname: triage\non: card\n---\nTriage {{issue}}: {{card}}", "built-in")];
    vi.spyOn(deps.agent, "ready").mockResolvedValue(reason);
    runs = new RunManager(deps);
    const { card } = await blocked();
    await triaged(card.id);
    return seen[0]!;
  };

  it("reads the card on a Bedrock account that answers, with its profile and the Bedrock model", async () => {
    const o = await onBedrock(null);
    expect(o.env).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: "1", AWS_PROFILE: "sample", AWS_REGION: "us-east-1", SHOGUN_ACCOUNT: "credits" });
    expect(o.model).toBe("global.anthropic.claude-sonnet-5-5");
  });

  it("reads the card on the owner's own login when the Bedrock account does not answer", async () => {
    const o = await onBedrock("AWS profile sample does not resolve");
    expect(o.env).not.toHaveProperty("CLAUDE_CODE_USE_BEDROCK");
    expect(o.model).toBe("sonnet");
  });

  it("question: the owner sees one plain line and the choices, the agent's note behind them, and the phone gets it", async () => {
    verdict = async () => json({ verdict: "question", line: "#7: the weekly-review endpoint is built, but main's own tests are red so it can't merge. Fix main first, or merge anyway?", choices: ["fix main first", "merge anyway"], why: "main is red" });
    const { run, card } = await blocked();
    await triaged(card.id);
    const now = db.getCard(card.id)!;
    expect(now).toMatchObject({ status: "open", triage: "question", question: "#7: the weekly-review endpoint is built, but main's own tests are red so it can't merge. Fix main first, or merge anyway?", choices: [{ label: "fix main first" }, { label: "merge anyway" }] });
    expect(now.before).toMatchObject({ question: expect.stringContaining("PR #34308 is open but CI stays red"), choices: [] });
    expect(phone.got).toEqual([{ kind: "blocked", question: now.question }]);
    expect(events("triage.question")).toHaveLength(1);
    const item = inboxItem({ ...now, run: db.getRun(run.id) });
    expect(item.needs).toBe(now.question);
    expect(item.what).toBe(words(now.question));
    expect(item.message).toBeNull();
    expect(item.note).toContain("PR #34308 is open but CI stays red on tripProposer.test.js");
    expect(item.note).toContain("I built the weekly-review endpoint.");
    // A choice triage put on the card is the owner's words: the one chosen is typed to the session.
    await runs.answer(now.id, { option: 1 });
    expect(sessions.sent).toEqual(["text:merge anyway"]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "merge anyway" });
    expect(db.getRun(run.id)!.status).toBe("working");
  });

  /** A blocked card triage rewrote with two choices of its own, on a run that has ended since. */
  const endedQuestion = async (pr?: number) => {
    verdict = async () => json({ verdict: "question", line: "#7: the endpoint is done but E2E is red. Build both here, or fix E2E only?", choices: ["build both in this PR", "follow-ups, fix E2E only"], why: "a scope call" });
    const { run, card } = await blocked();
    await triaged(card.id);
    sessions.alive.delete(run.session);
    db.updateRun(run.id, { status: "failed", ended_at: Date.now(), ...(pr ? { pr } : {}) });
    return { run, card: db.getCard(card.id)! };
  };
  const promptOf = (id: string) => readFileSync(join(deps.dataDir, "runs", id, "prompt.txt"), "utf8");

  for (const option of [0, 1]) {
    it(`a triage choice on a blocked card of an ended run with no pull request starts the run again with it (option ${option})`, async () => {
      const { run, card } = await endedQuestion();
      expect(card).toMatchObject({ status: "open", triage: "question" });
      const label = card.choices[option]!.label;
      await runs.answer(card.id, { option });
      const [again, ...more] = db.liveRuns();
      expect(more).toEqual([]);
      expect(again).toMatchObject({ role: "builder", issue: "7" });
      expect(again!.id).not.toBe(run.id);
      expect(promptOf(again!.id)).toContain(`The owner read that and answered: ${label}`);
      expect(promptOf(again!.id)).toContain(card.question);
      expect(sessions.sent).toEqual([]);
      expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: `started again: ${label}` });
      expect(db.runEvents(run.id).filter((e) => e.type === "blocked.again").map((e) => e.summary)).toEqual([`#7 starts again with the owner's answer: ${label}`]);
    });
  }

  it("a triage choice on a blocked card of an ended run with a pull request starts a builder on it with that choice", async () => {
    const { run, card } = await endedQuestion(41);
    await runs.answer(card.id, { option: 1 });
    const [fix] = db.liveRuns();
    expect(fix).toMatchObject({ role: "builder", pr: 41, branch: run.branch });
    expect(promptOf(fix!.id)).toContain("The owner answered: follow-ups, fix E2E only");
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "sent to a builder" });
  });

  it("keeps the card of an ended run when another run already works on its issue", async () => {
    const { card } = await endedQuestion();
    await runs.start(ISSUE, "dispatcher");
    await expect(runs.answer(card.id, { option: 0 })).rejects.toThrow("a builder run is working on it");
    expect(db.getCard(card.id)).toMatchObject({ status: "open" });
  });

  it("handled: the session gets the answer as the owner's reply would, a line on the board, nothing on the phone", async () => {
    verdict = async () => json({ verdict: "handled", line: "told the builder to bring main in and carry on", answer: "Bring main in and carry on; CI covers the rest.", why: "an engineer would" });
    const { run, card } = await blocked();
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", triage: "handled", answer: "Bring main in and carry on; CI covers the rest." });
    expect(sessions.sent).toEqual(["text:Bring main in and carry on; CI covers the rest."]);
    expect(db.getRun(run.id)!.status).toBe("working");
    expect(phone.got).toEqual([]);
    expect(db.openCards()).toEqual([]);
    expect(events("triage.handled").map((e) => [e.actor, e.summary])).toEqual([["triage", "blocked: told the builder to bring main in and carry on (an engineer would), no precedent"]]);
    expect(events("answer").map((e) => e.actor)).toEqual(["triage"]);
  });

  it("note: the card closes as a line on the board", async () => {
    verdict = async () => json({ verdict: "note", line: "the builder stopped on a check that is red on main too; nothing to do", why: "" });
    const { card } = await blocked();
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", triage: "note", answer: "the builder stopped on a check that is red on main too; nothing to do" });
    expect(phone.got).toEqual([]);
    expect(sessions.sent).toEqual([]);
    expect(events("triage.note")).toHaveLength(1);
  });

  describe("waits", () => {
    const OTHER: Issue = { id: "8", title: "Add the events table", body: "", url: "https://github.com/acme/widgets/issues/8", labels: [] };
    const marks: string[] = [];
    beforeEach(() => {
      marks.length = 0;
      tracker.issue = async (id: string) => [ISSUE, OTHER].find((i) => i.id === id) ?? null;
      tracker.mark = async (n: string, as: string) => void marks.push(`${n} ${as}`);
    });
    const because = "the endpoint reads the events table, which is not on main yet";

    it("is told where each issue the card names stands, since its session may not reach the tracker", async () => {
      tracker.issue = async (id: string) => (id === "8" ? { ...OTHER, closed: true, state: "Done", closedAt: Date.UTC(2026, 11, 9, 15) } : id === "9" ? { ...OTHER, id: "9", closed: false } : id === ISSUE.id ? ISSUE : null);
      tracker.open = async () => [ISSUE, { ...OTHER, id: "9", openChildren: [ISSUE.id] }];
      verdict = async () => json({ verdict: "note", line: "#7 waits for nothing" });
      await blocked("#8 and #9 have to land first, should I stub them?");
      await vi.waitFor(() => expect(prompts).toHaveLength(1));
      expect(prompts[0]).toContain("REFS #8: Done (closed 2026-12-09), #9: parent of this issue, open");
    });

    it("closes the pending card as dismissed, never open, and parks the issue on the work, with triage as the actor", async () => {
      verdict = async () => json({ verdict: "waits", line: "#7 needs #8's events table first", on: "#8", why: "the table comes from #8" });
      const { run, card } = await blocked(because);
      await triaged(card.id);
      await vi.waitFor(() => expect(db.getRun(run.id)!.status).toBe("stopped"));
      expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", triage: "waits", answer: "parked: waits for #8", before: { question: because } });
      expect(db.getRun(run.id)!.outcome).toBe("parked: waits for #8");
      expect(phone.got).toEqual([]);
      expect(db.openCards()).toEqual([]);
      expect(marks).toEqual(["7 waiting"]);
      expect(events("triage.waits").map((e) => [e.actor, e.summary])).toEqual([["triage", "blocked: waits for #8: #7 needs #8's events table first (the table comes from #8)"]]);
      expect(events("issues.park").map((e) => [e.actor, e.summary])).toEqual([["triage", "#7 parked: waits for #8"]]);
      expect(events("park.wait").map((e) => e.actor)).toEqual(["triage"]);
      expect(runs.parks()).toMatchObject([{ issue: "7", auto: true }]);
      expect(runs.parks()[0]!.back).toBeUndefined();
    });

    it("opens the card as written when what it waits on is not open work of the project", async () => {
      tracker.issue = async (id: string) => (id === "8" ? { ...OTHER, closed: true } : id === ISSUE.id ? ISSUE : null);
      verdict = async () => json({ verdict: "waits", line: "#7 needs #8 first", on: "#8" });
      const { run, card } = await blocked(because);
      await triaged(card.id);
      expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "failed", question: because });
      expect(events("triage.failed").map((e) => e.summary)).toEqual(["blocked: waits on #8, which is not open work of this project"]);
      expect(phone.got).toEqual([{ kind: "blocked", question: because }]);
      expect(runs.parks()).toEqual([]);
      expect(db.getRun(run.id)!.status).toBe("idle");
    });

    it("opens a ci-fixer's card as written: its pull request is open, so its issue is never parked", async () => {
      verdict = async () => json({ verdict: "waits", line: "#7's failing test is fixed by #8", on: "#8" });
      const run = await runs.start(ISSUE, "dispatcher");
      db.updateRun(run.id, { role: "ci-fixer", pr: 41 });
      await runs.onHook(run.id, "Stop", { last_assistant_message: `BLOCKED: ${because}` });
      const card = db.openCards(run.id, undefined, true)[0]!;
      await triaged(card.id);
      expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "failed", question: because });
      expect(events("triage.failed").map((e) => e.summary)).toEqual(["blocked: waits, but only a builder's or a planner's card parks its issue, not the ci-fixer's"]);
      expect(events("triage.waits")).toEqual([]);
      expect(events("park.wait")).toEqual([]);
      expect(runs.parks()).toEqual([]);
      expect(marks).toEqual([]);
      expect(db.getRun(run.id)!.status).toBe("idle");
    });

    it("parks a planner's blocked card to go back to the plan queue", async () => {
      deps.roles = () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in"), parseRole("planner.md", "---\nname: planner\n---\nPlan #{{number}}", "built-in"), TRIAGE_ROLE];
      runs = new RunManager(deps);
      verdict = async () => json({ verdict: "waits", line: "#7 can be planned once #8 settles the schema", on: "#8" });
      const run = await runs.plan(ISSUE, "dispatcher");
      await runs.onHook(run.id, "Stop", { last_assistant_message: "PLAN BLOCKED: the schema #8 settles decides the plan" });
      const card = db.openCards(run.id, undefined, true)[0]!;
      await triaged(card.id);
      await vi.waitFor(() => expect(db.getRun(run.id)!.status).toBe("stopped"));
      expect(runs.parks()).toMatchObject([{ issue: "7", back: "plan" }]);
      tracker.issue = async (id: string) => (id === "8" ? { ...OTHER, closed: true } : ISSUE);
      await runs.probes(Date.now());
      expect(marks).toEqual(["7 waiting", "7 plan"]);
      expect(events("issues.unpark").map((e) => e.summary)).toEqual(["#7 queued to plan again: #8 landed"]);
    });
  });

  it("no answer in time: the card goes through as written, with a triage.failed event", async () => {
    verdict = () => new Promise(() => {});
    const { card } = await blocked();
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "failed", question: expect.stringContaining("PR #34308"), before: null });
    expect(events("triage.failed").map((e) => e.summary)).toEqual(["blocked: no answer in 0 s"]);
    expect(phone.got).toEqual([{ kind: "blocked", question: card.question }]);
  });

  it("reads a report it failed on once more on the first pass after a start, its run over or not, and only once", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { status: "done", pr: 41 });
    const card = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "report", question: "#7 Add a health endpoint: pull request #41 is ready, reviewed, nothing must change", detail: "https://github.com/acme/widgets/pull/41\n\nREVIEW OK" });
    db.pendCard(card.id);
    db.triageCard(card.id, { triage: "failed" });
    verdict = async () => json({ verdict: "question", line: "#7: a health endpoint answers on /health, reviewed with checks green.\nNothing is on you: merge it.", choices: [] });
    await new RunManager(deps).monitor();
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ triage: "question", question: "#7: a health endpoint answers on /health, reviewed with checks green.\nNothing is on you: merge it." });
    expect(events("triage.again").map((e) => e.summary)).toEqual([expect.stringMatching(new RegExp(`^report: card ${card.id} read once more, `))]);
    // Failed again, it is not read a third time on the next start.
    db.pendCard(card.id, true);
    db.triageCard(card.id, { triage: "failed" });
    await new RunManager(deps).monitor();
    expect(events("triage.again")).toHaveLength(1);
  });

  it("reads a report it rewrote under older summary rules once more, from the agent's own text", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    db.updateRun(run.id, { status: "done", pr: 41 });
    const card = db.openCard({ project: "acme/widgets", run_id: run.id, kind: "report", question: "#7 Add a health endpoint: pull request #41 is ready, reviewed, nothing must change", detail: "https://github.com/acme/widgets/pull/41\n\nREVIEW OK" });
    db.pendCard(card.id);
    db.triageCard(card.id, { triage: "question", question: "#7: the helper is in PR #41, checks green.", before: { question: card.question, detail: card.detail, choices: [] } });
    // Opened before the rules changed: read once more, from what the reviewer wrote, not from the old line.
    (db as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db.prepare("UPDATE cards SET ts = ? WHERE id = ?").run(REPORT_RULES.since - 60_000, card.id);
    verdict = async () => json({ verdict: "question", line: "The app now answers a health check, so the host can tell it is up.\nNothing is on you but the merge.", choices: [] });
    await new RunManager(deps).monitor();
    await triaged(card.id);
    expect(prompts.at(-1)).toContain("pull request #41 is ready, reviewed, nothing must change");
    expect(prompts.at(-1)).not.toContain("the helper is in PR #41");
    expect(db.getCard(card.id)).toMatchObject({ triage: "question", question: "The app now answers a health check, so the host can tell it is up.\nNothing is on you but the merge.", before: { question: card.question } });
    await new RunManager(deps).monitor();
    expect(events("triage.again")).toHaveLength(1);
  });

  it("cuts a long question at a word boundary, and still fails without a verdict", async () => {
    verdict = async () => json({ verdict: "question", line: `#7: ${"the builder found the pull request and its checks are green ".repeat(4)}`, choices: ["a", "b"] });
    const { run, card } = await blocked();
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", triage: "question", question: expect.stringMatching(/…$/) });
    expect(db.getCard(card.id)!.question.length).toBeLessThanOrEqual(160);
    expect(db.getCard(card.id)!.question).toMatch(/(?:request|its|checks|are|green)…$/);
    expect(events("triage.failed")).toEqual([]);
    verdict = async () => ({ text: "I could not decide." });
    await runs.stop(run.id);
    const second = await blocked("something else");
    await triaged(second.card.id);
    expect(events("triage.failed").map((e) => e.summary)).toContain("blocked: no verdict on the session's last line");
    verdict = async () => ({ error: "the session ended without an answer: not logged in" });
    await runs.stop(second.run.id);
    const third = await blocked("a third thing");
    await triaged(third.card.id);
    expect(events("triage.failed").map((e) => e.summary)).toContain("blocked: the session ended without an answer: not logged in");
    expect(phone.got).toHaveLength(3);
  });

  it("cuts a long note before it closes the card", async () => {
    verdict = async () => json({ verdict: "note", line: `The builder is waiting for the code host to answer. ${"The owner has nothing to do while the request retries. ".repeat(4)}` });
    const { card } = await blocked();
    await triaged(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", triage: "note", answer: expect.stringMatching(/…$/) });
    expect(db.getCard(card.id)!.answer!.length).toBeLessThanOrEqual(160);
    expect(events("triage.failed")).toEqual([]);
  });

  it("a card closed while triage reads it is left closed", async () => {
    let answer!: (r: TriageSessionResult) => void;
    verdict = () => new Promise((resolve) => (answer = resolve));
    const { run, card } = await blocked();
    await runs.stop(run.id);
    expect(db.getCard(card.id)!.status).toBe("dismissed");
    answer(json({ verdict: "handled", line: "x", answer: "carry on" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(db.getCard(card.id)).toMatchObject({ status: "dismissed", triage: null });
    expect(sessions.sent).toEqual([]);
  });

  it("a report is rewritten to two plain lines and still merges from the inbox; its hold is still read from the agent's text", async () => {
    verdict = async () => json({ verdict: "question", line: "The health endpoint is built, reviewed and green.\nNothing is on you but the merge." });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "Opened the pull request.\n\nREADY PR 41" });
    await vi.waitFor(() => expect(db.openCards(run.id, undefined, true).some((c) => c.kind === "report")).toBe(true));
    const card = db.openCards(run.id, undefined, true).find((c) => c.kind === "report")!;
    await triaged(card.id);
    const now = db.getCard(card.id)!;
    expect(now).toMatchObject({ status: "open", triage: "question", question: "The health endpoint is built, reviewed and green.\nNothing is on you but the merge.", choices: REPORT_CHOICES });
    expect(now.before!.question).toMatch(/^#7 Add a health endpoint: pull request #41 is ready, /);
    const item = inboxItem({ ...now, run: db.getRun(run.id) });
    expect(item).toMatchObject({ verb: "MERGE", group: "merge", what: "The health endpoint is built, reviewed and green.", needs: "The health endpoint is built, reviewed and green.\nNothing is on you but the merge.", prUrl: "https://github.com/acme/widgets/pull/41" });
    expect(item.note).toMatch(/^#7 Add a health endpoint: pull request #41 is ready/);
    expect(ntfyMessage("topic", now, db.getRun(run.id)!)).toBeNull();
  });

  it("reads a held report again when its head changes, and only once on that head", async () => {
    let line = "The health endpoint is ready at the old head.";
    verdict = async () => json({ verdict: "question", line });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    const card = db.openCards(run.id, undefined, true).find((c) => c.kind === "report")!;
    await triaged(card.id);
    expect(db.getCard(card.id)!.report_state).toEqual({ head: "1f3a9c0", checks: "green", mergeable: true });
    tracker.checks = "pending";
    await runs.monitor();
    expect(db.openCards(run.id)).toEqual([]);
    tracker.head = "5a6b7c8";
    line = "The health endpoint is ready at the new head.";
    tracker.checks = "green";
    await runs.monitor();
    await vi.waitFor(() => expect(db.getCard(card.id)!.question).toBe(line));
    expect(db.runEvents(run.id).filter((e) => e.type === "card.held" || e.type === "card.back").map((e) => e.type)).toEqual(["card.back", "card.held"]);
    expect(db.getCard(card.id)!.report_state).toEqual({ head: "5a6b7c8", checks: "green", mergeable: true });
    expect(events("triage.again").map((e) => e.summary)).toContain(`report: card ${card.id} read once more, pull request #41 head changed`);
    tracker.checks = "red";
    await runs.monitor();
    expect(events("triage.again").filter((e) => e.summary.includes(`card ${card.id} `))).toHaveLength(1);
  });

  it("brings back an unchanged held report without reading it again", async () => {
    verdict = async () => json({ verdict: "question", line: "The health endpoint is ready." });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    const card = db.openCards(run.id, undefined, true).find((c) => c.kind === "report")!;
    await triaged(card.id);
    tracker.checks = "pending";
    await runs.monitor();
    tracker.checks = "green";
    await runs.monitor();
    expect(db.getCard(card.id)!.question).toBe("The health endpoint is ready.");
    expect(prompts).toHaveLength(1);
    expect(events("triage.again")).toEqual([]);
  });

  it("reads changed checks on the same head once", async () => {
    let line = "The checks are green.";
    verdict = async () => json({ verdict: "question", line });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    const card = db.openCards(run.id, undefined, true).find((c) => c.kind === "report")!;
    await triaged(card.id);
    tracker.checks = "red";
    line = "The checks are red.";
    await runs.monitor();
    await vi.waitFor(() => expect(db.getCard(card.id)!.question).toBe(line));
    expect(events("triage.again").map((e) => e.summary)).toContain(`report: card ${card.id} read once more, pull request #41 checks changed`);
    tracker.checks = "green";
    await runs.monitor();
    expect(events("triage.again").filter((e) => e.summary.includes(`card ${card.id} `))).toHaveLength(1);
  });

  it("does not count an unknown conflict state as a change, so the head's one read is kept", async () => {
    let line = "The checks are green.";
    verdict = async () => json({ verdict: "question", line });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    const card = db.openCards(run.id, undefined, true).find((c) => c.kind === "report")!;
    await triaged(card.id);
    tracker.mergeable = null;
    await runs.monitor();
    expect(prompts).toHaveLength(1);
    expect(events("triage.again")).toEqual([]);
    expect(db.getCard(card.id)!.report_state).toEqual({ head: "1f3a9c0", checks: "green", mergeable: true });
    tracker.checks = "red";
    line = "The checks are red.";
    await runs.monitor();
    await vi.waitFor(() => expect(db.getCard(card.id)!.question).toBe(line));
    expect(events("triage.again").map((e) => e.summary)).toContain(`report: card ${card.id} read once more, pull request #41 checks changed`);
    expect(prompts).toHaveLength(2);
  });

  it("refreshes a queued merge card before bringing it back", async () => {
    let line = "The health endpoint is ready at the old head.";
    verdict = async () => json({ verdict: "question", line });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    const card = db.openCards(run.id, undefined, true).find((c) => c.kind === "report")!;
    await triaged(card.id);
    tracker.checks = "pending";
    expect(await runs.mergeByOwner(41)).toBe("queued");
    tracker.head = "5a6b7c8";
    tracker.checks = "red";
    line = "The updated pull request has a red check.";
    await runs.monitor();
    await vi.waitFor(() => expect(db.getCard(card.id)!.question).toBe(line));
    expect(events("card.back")).toHaveLength(1);
    expect(events("triage.again").map((e) => e.summary)).toContain(`report: card ${card.id} read once more, pull request #41 head, checks changed`);
  });

  it("notes an older head in the detail when triage is off", async () => {
    off = ["triage"];
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "READY PR 41" });
    const card = db.openCards(run.id)[0]!;
    tracker.head = "5a6b7c8";
    await runs.monitor();
    expect(db.getCard(card.id)!.detail).toContain("This card's text is older than the current head 5a6b7c8.");
    expect(db.getCard(card.id)!.question).toBe(card.question);
  });

  it("an idle card never reaches triage, and a permission goes straight through", async () => {
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(run.id, "Stop", { last_assistant_message: "I am looking into it." });
    const [idle] = db.openCards(run.id, undefined, true);
    expect(idle).toBeUndefined();
    expect(TRIAGED).not.toContain("idle");
    expect(TRIAGED).not.toContain("permission");
    expect(prompts).toEqual([]);
  });

  it("with the role off, or on an agent that cannot run headless, every card opens as written", async () => {
    off = ["triage"];
    const { run, card } = await blocked();
    expect(card).toMatchObject({ status: "open", triage: null });
    expect(phone.got).toHaveLength(1);
    off = [];
    deps.roles = () => [parseRole("builder.md", "---\nname: builder\n---\nWork", "built-in"), parseRole("triage.md", "---\nname: triage\non: card\nagent: codex\n---\nTriage", "repository")];
    runs = new RunManager(deps);
    await runs.stop(run.id);
    const second = await blocked("another");
    expect(second.card).toMatchObject({ status: "open", triage: null });
    expect(prompts).toEqual([]);
  });

  it("the owner's past answers of the kind are in the prompt", async () => {
    verdict = async () => json({ verdict: "note", line: "noted" });
    const first = db.openCard({ project: "acme/widgets", run_id: "old", kind: "blocked", question: "which framework?", replace: false });
    db.closeCard(first.id, "answered", "the one in package.json");
    const { card } = await blocked();
    await triaged(card.id);
    expect(prompts[0]).toContain('asked "which framework?" → answered "the one in package.json"');
  });
});

describe("the role on cards", () => {
  it("is the card trigger, one role at most, read only, with its own placeholders", () => {
    expect(parseTrigger("card")).toEqual({ kind: "card" });
    expect(triggerText({ kind: "card" })).toBe("card");
    expect(whenText({ kind: "card" })).toBe("when a card opens, before you see it");
    const triage = parseRole("triage.md", "---\nname: triage\n---\nx", "repository");
    expect(triage.trigger).toEqual({ kind: "card" });
    expect(groupOf(triage)).toBe("inbox");
    expect(placeholderWarnings("{{card}} {{feed}} {{checks}} {{answers}} {{message}} {{pr}} {{issue}}", { kind: "card" })).toEqual([]);
    expect(placeholderWarnings("{{card}}", { kind: "place", place: "build" })).toEqual(["{{card}} is empty at build"]);
    expect(roleOnCards([TRIAGE_ROLE], [])).toBe(TRIAGE_ROLE);
    expect(roleOnCards([TRIAGE_ROLE], ["triage"])).toBeNull();
  });

  it("a second role on cards is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "shogun-triage-roles-"));
    const repo = mkdtempSync(join(tmpdir(), "shogun-triage-repo-roles-"));
    writeFileSync(join(dir, "triage.md"), "---\nname: triage\non: card\n---\nx");
    writeFileSync(join(repo, "gate.md"), "---\nname: gate\non: card\n---\ny");
    const roles = loadRoles(dir, repo);
    expect(roles.find((r) => r.name === "triage")!.error).toBeNull();
    expect(roles.find((r) => r.name === "gate")!.error).toBe("on: card is triage's: one role at most reads the cards. replace triage.md, or pick a place");
  });
});

describe("a card asking for a secret", () => {
  const VALUE = "sk_test_sample_4f9a2c71e";
  const ASKS = "The checkout is built; its payment test talks to Stripe.\n\nNEEDS SECRET: STRIPE_API_KEY\nBLOCKED: the payment test needs Stripe's test key";
  /** What the project keeps, by name, as its grants would read the store. */
  let kept: Record<string, string>;
  const grants: Grants = {
    refusal: (name) => (name === "GH_TOKEN" ? "GH_TOKEN would give agents your GitHub login inside the sandbox: it is never granted" : null),
    kept: (name) => !!kept[name],
    command: (names) => (names.length ? `grant-reader ${names.join(" ")}` : null),
    values: (names) => names.flatMap((name) => (kept[name] ? [{ name, value: kept[name]! }] : [])),
  };
  const asking = async (message = ASKS) => {
    runs = new RunManager({ ...deps, grants });
    const run = await runs.start(ISSUE, "dispatcher");
    await runs.onSignal(run, { kind: "started", sessionId: "session-1" });
    await runs.onHook(run.id, "Stop", { last_assistant_message: message });
    return { run, card: db.openCards(run.id, undefined, true)[0]! };
  };

  beforeEach(() => {
    kept = {};
    off = ["triage"];
  });

  it("offers do it for me and skip, whether the builder's pull request is open or not", async () => {
    const { run, card } = await asking();
    expect(card).toMatchObject({ kind: "blocked", status: "open", question: "the payment test needs Stripe's test key", choices: grantChoices(["STRIPE_API_KEY"]) });
    expect(events("secret.asked").map((e) => [e.actor, e.summary])).toEqual([["agent", "the builder asked for STRIPE_API_KEY"]]);
    expect(runs.askedOn(card)).toEqual(["STRIPE_API_KEY"]);
    expect(db.getRun(run.id)?.status).toBe("idle");
    // Its pull request open and green: still the owner's card, not the checks' to read.
    Object.assign(tracker, { prForBranch: async () => 41 });
    tracker.pr = async (number) => ({ number, url: "https://github.com/acme/widgets/pull/41", state: "open", checks: "green", branch: run.branch, head: "1f3a9c0", mergeable: true, held: false, files: ["src/pay.ts"] });
    await runs.onHook(run.id, "Stop", { last_assistant_message: ASKS });
    expect(db.openCards(run.id)[0]).toMatchObject({ choices: grantChoices(["STRIPE_API_KEY"]) });
    expect(events("blocked.pr")).toEqual([]);
    // A restart's first pass leaves it too.
    await runs.monitor();
    expect(db.openCards(run.id)[0]).toMatchObject({ choices: grantChoices(["STRIPE_API_KEY"]) });
  });

  it("never offers a name that is never granted: an ordinary blocked card", async () => {
    const { card } = await asking(ASKS.replace("STRIPE_API_KEY", "GH_TOKEN"));
    expect(card.choices).toEqual([]);
    expect(events("secret.asked")).toEqual([]);
  });

  it("is granted in one click once the value is kept: the run resumes with it, a resume that does not count, told the names only", async () => {
    const { run, card } = await asking();
    await expect(runs.grant(card.id)).rejects.toThrow("type STRIPE_API_KEY's value first");
    expect(runs.missingSecrets(card)).toEqual(["STRIPE_API_KEY"]);
    expect(db.getCard(card.id)?.status).toBe("open");
    kept.STRIPE_API_KEY = VALUE;
    expect(runs.missingSecrets(card)).toEqual([]);
    await runs.answer(card.id, { option: 0 });
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "(granted STRIPE_API_KEY)" });
    expect(events("answer").map((e) => [e.actor, e.summary])).toEqual([["owner", "blocked: (granted STRIPE_API_KEY)"]]);
    expect(events("secret.granted").map((e) => e.summary)).toEqual([`granted STRIPE_API_KEY to run ${run.id}`]);
    expect(runs.grantedTo(run)).toEqual(["STRIPE_API_KEY"]);
    expect(db.getRun(run.id)).toMatchObject({ status: "starting", resumes: 0 });
    expect(events("run.resume")[0]?.summary).toBe("the owner granted STRIPE_API_KEY · conversation session-1");
    const script = readFileSync(sessions.started[1]!, "utf8");
    expect(script).toContain('__shogun_grant="$(grant-reader STRIPE_API_KEY)" || exit 1');
    expect(script).toContain(grantedNote(["STRIPE_API_KEY"]));
    const resume = readFileSync(join(deps.dataDir, "runs", run.id, "resume.txt"), "utf8");
    expect(resume).toContain(grantedNote(["STRIPE_API_KEY"]));
    for (const text of [script, resume]) expect(text).not.toContain(VALUE);
    // The answer in parentheses: no precedent for triage.
    expect(db.pastAnswers("acme/widgets", "blocked")).toEqual([]);
    // Asked again once granted: the value was wrong, so it is the owner's to type again.
    await runs.onHook(run.id, "Stop", { last_assistant_message: ASKS });
    const again = db.openCards(run.id)[0]!;
    expect(runs.missingSecrets(again)).toEqual(["STRIPE_API_KEY"]);
    expect(runs.missingSecrets(again, ["STRIPE_API_KEY"])).toEqual([]);
  });

  it("is skipped: the agent goes on without it, and it is not offered again on the run", async () => {
    const { run, card } = await asking();
    await runs.answer(card.id, { option: 2 });
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "(skipped STRIPE_API_KEY)" });
    expect(events("secret.skipped").map((e) => [e.actor, e.summary])).toEqual([["owner", `skipped STRIPE_API_KEY on run ${run.id}: the builder goes on without it`]]);
    expect(sessions.sent).toEqual([`text:${skipText(["STRIPE_API_KEY"])}`]);
    expect(db.getRun(run.id)?.status).toBe("working");
    await runs.onHook(run.id, "Stop", { last_assistant_message: ASKS });
    expect(db.openCards(run.id)[0]).toMatchObject({ kind: "blocked", choices: [] });
    expect(runs.askedOn(db.openCards(run.id)[0]!)).toEqual([]);
    expect(db.pastAnswers("acme/widgets", "blocked")).toEqual([]);
  });

  it("is triage's to rewrite, never to answer, and triage learns nothing from the grant", async () => {
    off = [];
    verdict = async () => json({ verdict: "handled", line: "Use the test key in .env", answer: "Read the key from .env.example and carry on.", pattern: "a missing API key" });
    const first = await asking();
    await triaged(first.card.id);
    expect(db.getCard(first.card.id)).toMatchObject({ status: "open", triage: "failed", choices: grantChoices(["STRIPE_API_KEY"]) });
    expect(events("triage.failed")[0]?.summary).toBe("blocked: a secret is the owner's to give");
    expect(sessions.sent).toEqual([]);
    expect(checkVerdict({ verdict: "note", line: "nothing to do", answer: null, choices: [], why: "" }, { kind: "blocked", choices: grantChoices(["STRIPE_API_KEY"]) }, true)).toBe("a secret is the owner's to give");
    // A question keeps the card's choices, with triage's line.
    await runs.stop(first.run.id);
    verdict = async () => json({ verdict: "question", line: "#7: the checkout is built; its payment test needs Stripe's test key. Give it, or skip?", pattern: "a missing API key" });
    const second = await asking();
    await triaged(second.card.id);
    expect(db.getCard(second.card.id)).toMatchObject({ status: "open", triage: "question", question: "#7: the checkout is built; its payment test needs Stripe's test key. Give it, or skip?", choices: grantChoices(["STRIPE_API_KEY"]) });
    kept.STRIPE_API_KEY = VALUE;
    await runs.answer(second.card.id, { option: 0 });
    expect(db.getCard(second.card.id)?.answer).toBe("(granted STRIPE_API_KEY)");
    expect(db.triageRules("acme/widgets")).toEqual([]);
    expect(db.pastAnswers("acme/widgets", "blocked")).toEqual([]);
  });

  it("keeps the granted value out of what the run's words are kept as", async () => {
    kept.STRIPE_API_KEY = VALUE;
    const { run, card } = await asking();
    await runs.grant(card.id);
    await runs.onSignal(run, { kind: "tool", summary: `Bash: echo ${VALUE}` });
    await runs.onHook(run.id, "Stop", { last_assistant_message: `The key ${VALUE} works.\n\nREADY PR 41` });
    expect(db.getRun(run.id)?.last_message).toBe("The key [STRIPE_API_KEY] works.\n\nREADY PR 41");
    expect(events("tool")[0]?.summary).toBe("Bash: echo [STRIPE_API_KEY]");
    expect(JSON.stringify(db.events(200))).not.toContain(VALUE);
  });
});

describe("triage under the local stack", () => {
  it("gets none of the run's ports, and is told a missing capture is the run's to make", async () => {
    const seen: TriageSessionOptions[] = [];
    deps.settings = () => ({ permissions: "auto", model: null, hosts, off: [...off, "reviewer", "ci-fixer"], merge: { auto: false, method: "squash" }, localStack: true });
    deps.roles = () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in"), parseRole("triage.md", "---\nname: triage\non: card\n---\nTriage {{issue}}\n\nSTACK {{stack}}", "built-in")];
    deps.triageSession = (o) => (seen.push(o), Promise.resolve(json({ verdict: "note", line: "#7: blocked on main's red tests." })));
    runs = new RunManager(deps);
    const { run, card } = await blocked();
    await triaged(card.id);
    expect(db.getRun(run.id)!.ports).toBe("42000-42009");
    expect(seen[0]!.prompt).toContain("STACK The project's local stack is open: the run can start the app on its own ports, so a missing capture is the run's to make.");
    for (const v of ["SHOGUN_PORTS", "PORT", "SHOGUN_LOCAL_STACK"]) expect(seen[0]!.env[v], v).toBeUndefined();
    // Its one-shot session is a triage session's: today's sandbox.
    const launch = new ClaudeAgent().oneShotLaunch({ runId: run.id, name: "triage", runDir: deps.dataDir, workdir: run.workdir, promptFile: join(deps.dataDir, "p"), permissions: "auto", model: null, env: seen[0]!.env, hookCommand: () => "true", guardCommand: "guard" }, { maxTurns: 1, comment: "triage" });
    expect(JSON.parse(launch.files["settings.json"]!).sandbox.network.allowLocalBinding).toBe(false);
  });
});
