import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { CodexAgent } from "../src/adapters/codex.ts";
import { CtoLine } from "../src/core/cto.ts";
import { Db } from "../src/core/db.ts";
import { slotRange, STACK_SLOTS } from "../src/core/ports.ts";
import { parseRole } from "../src/core/roles.ts";
import { RunManager, type RunDeps } from "../src/core/runs.ts";
import { triageSession, type TriageSessionOptions, type TriageSessionResult } from "../src/core/triage.ts";
import type { Card, CodeHost, Issue, MergeMethod, Notifier, PrState, ReadingCheckout, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { VERIFY_PLACE_WAIT_MS, VERIFY_TURNS, VERIFY_WAIT_MAX_MS } from "../src/core/verifier.ts";

const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "GET /health returns ok", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };
const CHECKS = ["build the web image locally", "run its migrator against a local database"];

class FakeTracker implements Tracker, CodeHost {
  kind = "fake";
  log: string[] = [];
  created: Array<{ title: string; body: string }> = [];
  repoInfo = async () => ({ slug: "acme/widgets", baseBranch: "main" });
  setup = async () => [];
  ready = async () => [ISSUE];
  issue = async (id: string) => (id === ISSUE.id ? ISSUE : null);
  claim = async (n: string) => void this.log.push(`claim ${n}`);
  handOver = async (n: string, pr: number) => void this.log.push(`handOver ${n} ${pr}`);
  release = async (n: string) => void this.log.push(`release ${n}`);
  toPlan = async () => [];
  next = async () => [];
  markReady = async () => {};
  open = async () => [ISSUE];
  mark = async () => {};
  create = async (title: string, body: string) => {
    this.created.push({ title, body });
    return { ...ISSUE, id: "99", title, body };
  };
  prForBranch = async () => null;
  pr = async (number: number): Promise<PrState | null> => (number === 41 ? { number, url: "https://github.com/acme/widgets/pull/41", state: "open", checks: "green", branch: "shogun/7-add-a-health-endpoint", head: "1f3a9c0", mergeable: true, held: false, files: ["src/health.ts"] } : null);
  merge = async (pr: number, method: MergeMethod) => void this.log.push(`merge ${pr} ${method}`);
  updateBranch = async () => {};
  behind = async () => false;
  touched = async () => [];
  revert = async () => ({ number: 43, url: "https://github.com/acme/widgets/pull/43", branch: "revert" });
  merged = async (n: string) => void this.log.push(`merged ${n}`);
  reopen = async () => {};
}

class FakeWorkspace implements Workspace {
  kind = "fake";
  root = mkdtempSync(join(tmpdir(), "shogun-verify-wt-"));
  asked: Array<{ name: string; want: unknown }> = [];
  made: ReadingCheckout | null = { dir: join(this.root, ".reading-verify"), at: "9c1d2e3f4a5b6c7d", wanted: true };
  prepare = async (n: string) => {
    mkdirSync(join(this.root, `issue-${n}`), { recursive: true });
    return join(this.root, `issue-${n}`);
  };
  head = async () => "1f3a9c0";
  release = async () => "removed";
  reading = async (name: string, want: unknown) => {
    this.asked.push({ name, want });
    return this.made;
  };
}

class FakeSessions implements Sessions {
  alive = new Map<string, { dead: boolean; exitStatus: number | null }>();
  start = async (name: string) => void this.alive.set(name, { dead: false, exitStatus: null });
  list = async () => this.alive;
  capture = async () => "";
  sendText = async () => {};
  sendKeys = async () => {};
  kill = async (name: string) => void this.alive.delete(name);
  attachCommand = (name: string) => `attach ${name}`;
}

class FakePhone implements Notifier {
  kind = "fake-phone";
  got: string[] = [];
  cardOpened = async (card: Card) => void this.got.push(card.question);
}

const BUILDER = parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}: {{title}}", "built-in");
const REVIEWER = parseRole("reviewer.md", "---\nname: reviewer\n---\nReview pull request #{{pr}}", "built-in");
const TRIAGE_ROLE = parseRole("triage.md", "---\nname: triage\non: card\n---\nTriage {{issue}}: {{card}}", "built-in");
const CTO_ROLE = parseRole("cto.md", "---\nname: cto\non: escalation\n---\nCTO {{issue}}: {{card}}", "built-in");
const VERIFIER = parseRole("verifier.md", "---\nname: verifier\nmodel: claude-sonnet-5-5\n---\nVerify {{issue}} PR {{pr}} on {{branch}}\n\nCHECKS\n{{card}}\n\nWHERE {{checks}}\n\nSTACK {{stack}}", "built-in");

let db: Db;
let tracker: FakeTracker;
let workspace: FakeWorkspace;
let phone: FakePhone;
let deps: RunDeps;
let runs: RunManager;
let off: string[];
let place: boolean;
let live: boolean;
let localStack: boolean;
let triaged: number;
let ctoAsked: number;
let asked: TriageSessionOptions[];
let verify: () => Promise<TriageSessionResult>;

const json = (checks: unknown[]): TriageSessionResult => ({ text: `I ran them.\n${JSON.stringify({ checks })}`, usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, model: "claude-sonnet-5-5" } });
const done = (n: number) => ({ n, status: "done", command: "docker build -t web .", lines: ["Successfully built 3f2a", "exit 0"] });
const failed = (n: number) => ({ n, status: "failed", saw: "the migrator stops on migration 0042", command: "pnpm db:migrate", lines: ['error: column "kind" already exists'] });
const yours = (n: number) => ({ n, status: "yours", why: "needs Docker, which is closed to the session" });
const events = (type: string) => db.events(300).filter((e) => e.type === type);
const settled = (id: number) => vi.waitFor(() => expect(db.getCard(id)!.status).not.toBe("pending"), { timeout: 10_000 });

beforeEach(() => {
  db = new Db(":memory:");
  tracker = new FakeTracker();
  workspace = new FakeWorkspace();
  phone = new FakePhone();
  off = [];
  place = true;
  live = true;
  localStack = false;
  triaged = 0;
  ctoAsked = 0;
  asked = [];
  verify = async () => json([done(1), done(2)]);
  deps = {
    db,
    project: "acme/widgets",
    baseBranch: "main",
    dataDir: mkdtempSync(join(tmpdir(), "shogun-verify-test-")),
    tmpRoot: mkdtempSync(join(tmpdir(), "shogun-verify-tmp-")),
    tracker,
    codeHost: tracker,
    workspace,
    agent: new ClaudeAgent(),
    agents: { codex: new CodexAgent({ home: mkdtempSync(join(tmpdir(), "shogun-codex-")) }) },
    sessions: new FakeSessions(),
    notifiers: [phone],
    roles: () => [BUILDER, REVIEWER, TRIAGE_ROLE, CTO_ROLE, VERIFIER],
    settings: () => ({ permissions: "auto", model: null, off: [...off, "ci-fixer"], merge: { auto: true, method: "squash" }, localStack }),
    mayStart: () => place,
    live: () => live,
    hookCommand: (e) => `hook ${e}`,
    guardCommand: "guard",
    env: (id) => ({ SHOGUN_RUN_ID: id }),
    changed: () => {},
    cleanupDelayMs: 0,
    followEveryMs: 0,
    // Triage keeps a report's words: the card reaches the owner as the verifier left it.
    triageSession: async () => {
      triaged++;
      return { error: "no verdict" };
    },
    triageTimeoutMs: 200,
    cto: () => true,
    ctoSession: async () => {
      ctoAsked++;
      return { text: JSON.stringify({ verdict: "note", line: "nothing to do", why: "x", checked: ["gh pr view 41"], confidence: "high" }) };
    },
    ctoTimeoutMs: 200,
    ctoLine: new CtoLine(),
    verifySession: (o) => {
      asked.push(o);
      return verify();
    },
    verifyTimeoutMs: 300,
  };
  runs = new RunManager(deps);
});

/** A builder leaves checks, the reviewer passes, auto-merge merges: the card a merge leaves. */
const merged = async (checks = CHECKS) => {
  const builder = await runs.start(ISSUE, "dispatcher");
  await runs.onHook(builder.id, "Stop", { last_assistant_message: `Done.\n${checks.map((c) => `FOLLOW-UP: ${c}`).join("\n")}\nREADY PR 41` });
  const reviewer = db.liveRuns()[0]!;
  await runs.onHook(reviewer.id, "Stop", { last_assistant_message: "Read the diff.\n\nREVIEW OK" });
  expect(tracker.log).toContain("merge 41 squash");
  const card = db.pendingCards("acme/widgets").concat(db.openCards()).find((c) => c.kind === "report")!;
  return { builder, reviewer, card };
};

describe("a card a merge leaves", () => {
  it("is the verifier's first: pending in its line, read by nobody else, out of the inbox and the phone", async () => {
    const { card } = await merged();
    expect(card).toMatchObject({ status: "pending", verify: { state: "waiting", by: "verifier" } });
    expect(db.openCards()).toEqual([]);
    expect(phone.got).toEqual([]);
    expect(triaged).toBe(0);
    expect(events("verify.queued").map((e) => e.summary)).toEqual([`card ${card.id}: the verifier runs the 2 checks a merge left before the card reaches the owner`]);
    expect(asked).toHaveLength(0);
  });

  it("closes itself when every check is done, with the evidence kept on it and a verify.done event", async () => {
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    const closed = db.getCard(card.id)!;
    expect(closed).toMatchObject({ status: "answered", answer: "(verified: the verifier ran all 2 checks and they passed)", cto: null, triage: null });
    expect(closed.verify).toMatchObject({ state: "done", commit: "9c1d2e3f4a5b6c7d", tokens: { input: 10, output: 20 } });
    expect(closed.verify!.checks).toEqual(CHECKS.map((check) => ({ check, status: "done", command: "docker build -t web .", lines: ["Successfully built 3f2a", "exit 0"] })));
    expect(events("verify.done").map((e) => `${e.actor}: ${e.summary}`)).toEqual([`verifier: pull request #41: the verifier ran all 2 checks left for the owner at 9c1d2e3, nothing is left: ${CHECKS[0]} (docker build -t web .); ${CHECKS[1]} (docker build -t web .)`]);
    // Nobody was asked: no inbox card, no phone, no triage, no CTO; and it is no answer of the owner's for triage to follow.
    expect(db.openCards()).toEqual([]);
    expect(phone.got).toEqual([]);
    expect(triaged + ctoAsked).toBe(0);
    expect(db.pastAnswers("acme/widgets", "report")).toEqual([]);
    expect(db.decisions(["acme/widgets"])).toEqual([]);
    // The session's tokens are the run's.
    expect(db.getRun(card.run_id!)).toMatchObject({ tokens_in: 10, tokens_out: 20 });
  });

  it("runs in a checkout of the base branch that is nobody's, headless, with the verifier's ceiling and no local stack unless the project opened it", async () => {
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    expect(workspace.asked).toEqual([{ name: "verify", want: {} }]);
    const o = asked[0]!;
    expect(o.run).toEqual({ id: `verify-${card.id}`, workdir: join(workspace.root, ".reading-verify") });
    expect(o).toMatchObject({ label: "verify", maxTurns: VERIFY_TURNS, timeoutMs: 300, model: "claude-sonnet-5-5" });
    expect(o.localStack).toBeUndefined();
    expect(o.env.SHOGUN_PORTS).toBeUndefined();
    expect(o.prompt).toContain("Verify #7 PR 41 on main");
    expect(o.prompt).toContain(`CHECKS\n1. ${CHECKS[0]}\n2. ${CHECKS[1]}`);
    expect(o.prompt).toContain("WHERE You are in a checkout of main at 9c1d2e3f4a5b, made for you and nobody else's: it holds the merge of pull request #41.");
    expect(o.prompt).toContain("STACK Your shell cannot bind a port or reach localhost");
  });

  it("gets ports of its own, from the top, where the project's local stack is open on this machine", async () => {
    localStack = true;
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    const range = slotRange(STACK_SLOTS - 1);
    expect(asked[0]!.localStack).toEqual({ ports: range });
    expect(asked[0]!.env).toMatchObject({ SHOGUN_PORTS: range, SHOGUN_LOCAL_STACK: "1" });
    expect(asked[0]!.prompt).toContain(`SHOGUN_PORTS (${range};`);
  });

  it("reaches the owner rewritten when a check failed: what failed first, a follow-up issue suggested, no builder started", async () => {
    verify = async () => json([done(1), failed(2)]);
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    const open = db.getCard(card.id)!;
    expect(open.status).toBe("open");
    expect(open.verify).toMatchObject({ state: "failed" });
    // Triage read it after the verifier and kept its words; the CTO's gate left it to the owner.
    expect(triaged).toBe(1);
    expect(ctoAsked).toBe(0);
    expect(open.cto).toMatchObject({ verdict: "skipped", why: "its pull request is merged, and a check the merge left failed when the verifier ran it: what happens next is the owner's" });
    expect(open.question).toBe("#7 Add a health endpoint: pull request #41 is merged; 1 check failed when the verifier ran it, 1 verified");
    expect(open.detail!.split("\n").slice(0, 5)).toEqual(["Follow-up for you:", "Failed when the verifier ran it:", `- ${CHECKS[1]}`, "  saw: the migrator stops on migration 0042", "  ran: pnpm db:migrate"]);
    expect(open.detail).toContain(`Verified at 9c1d2e3:\n- ${CHECKS[0]}`);
    expect(phone.got).toEqual([open.question]);
    expect(events("verify.red").map((e) => e.summary)).toEqual([`pull request #41: a check failed when the verifier ran it: ${CHECKS[1]} (the migrator stops on migration 0042)`]);
    // A suggestion on What's next, for the owner to accept: nothing filed, nothing built.
    const suggestions = db.suggestionCards("acme/widgets");
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]!.question).toContain(`${CHECKS[1]} failed after the merge of pull request #41`);
    expect(tracker.created).toEqual([]);
    expect(db.liveRuns()).toEqual([]);
    // It is still the card a merge left: any answer closes it.
    await runs.answer(card.id, { text: "seen, filing it" });
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "seen, filing it" });
  });

  it("reaches the owner shortened to what is theirs, the verified ones listed as done", async () => {
    verify = async () => json([yours(1), { n: 2, status: "done", command: "pnpm db:migrate", lines: ["42 migrations applied"] }]);
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    const open = db.getCard(card.id)!;
    expect(open).toMatchObject({ status: "open", verify: { state: "yours" } });
    expect(open.question).toBe("#7 Add a health endpoint: pull request #41 is merged; 1 check is left for you, 1 verified");
    expect(open.detail).toBe(["Follow-up for you:", "Left for you:", `- ${CHECKS[0]} (needs Docker, which is closed to the session)`, "", "Verified at 9c1d2e3:", `- ${CHECKS[1]}`, "  ran: pnpm db:migrate", "  > 42 migrations applied"].join("\n"));
    expect(events("verify.yours").map((e) => e.summary)).toEqual([`pull request #41: 1 of 2 checks left for the owner, the verifier did the rest; missing: ${CHECKS[0]} (needs Docker, which is closed to the session)`]);
    expect(db.suggestionCards("acme/widgets")).toEqual([]);
  });

  it("says per check what was missing and what it could read when it can finish none of them", async () => {
    verify = async () =>
      json([
        { n: 1, status: "yours", why: "needs Docker", missing: "Docker, to build the image: containers are closed to this session" },
        { n: 2, status: "yours", why: "needs the migrator against a database", missing: "a local database: the local stack is closed to sessions here", saw: "the migration file is in the merge and the checks passed on it", command: "gh pr view 41 --repo acme/widgets --json statusCheckRollup", lines: ["db / migrate  SUCCESS"] },
      ]);
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    const open = db.getCard(card.id)!;
    expect(open).toMatchObject({ status: "open", verify: { state: "yours" } });
    expect(open.question).toBe("#7 Add a health endpoint: pull request #41 is merged; 2 checks are left for you");
    expect(open.detail).toBe(
      [
        "Follow-up for you:",
        "Left for you:",
        `- ${CHECKS[0]} (needs Docker)`,
        "  missing: Docker, to build the image: containers are closed to this session",
        `- ${CHECKS[1]} (needs the migrator against a database)`,
        "  missing: a local database: the local stack is closed to sessions here",
        "  what it could check: the migration file is in the merge and the checks passed on it",
        "  ran: gh pr view 41 --repo acme/widgets --json statusCheckRollup",
        "  > db / migrate  SUCCESS",
      ].join("\n"),
    );
    expect(open.verify!.checks![1]).toMatchObject({ status: "yours", missing: "a local database: the local stack is closed to sessions here", command: "gh pr view 41 --repo acme/widgets --json statusCheckRollup" });
    expect(events("verify.yours").map((e) => e.summary)).toEqual([`pull request #41: the verifier finished none of the 2 checks (it made part of 1); missing: ${CHECKS[0]} (Docker, to build the image: containers are closed to this session); ${CHECKS[1]} (a local database: the local stack is closed to sessions here)`]);
  });

  it("never loses the card when the verifier itself fails: it goes to the owner as written", async () => {
    for (const [answer, why] of [
      [async () => ({ error: "the session ended without an answer" }), "the session ended without an answer"],
      [async () => ({ text: "all good, trust me" }), "no verdict on the session's last line"],
      [async () => json([done(3)]), "the verdict names check 3, and the card lists 2"],
      [async () => Promise.reject(new Error("spawn failed")), "spawn failed"],
      [() => new Promise<TriageSessionResult>(() => {}), "no answer in 0 min"],
    ] as Array<[() => Promise<TriageSessionResult>, string]>) {
      verify = answer;
      const { card } = await merged();
      await runs.monitor();
      await settled(card.id);
      const open = db.getCard(card.id)!;
      expect(open).toMatchObject({ status: "open", verify: { state: "error", why }, detail: `Follow-up for you:\n- ${CHECKS[0]}\n- ${CHECKS[1]}` });
      expect(open.question).toContain("pull request #41 is merged; 2 checks are left for you");
      expect(events("verify.error").at(0)!.summary).toBe(`card ${card.id}: ${why}: the card goes to the owner as written`);
      db.closeCard(card.id, "answered", "ok");
    }
  });

  it("goes to the owner as written when no checkout of the base could be made", async () => {
    workspace.made = { dir: "/nowhere", at: "aaaaaaa", wanted: false };
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error", why: "no checkout of the base branch could be made" } });
    expect(asked).toHaveLength(0);
  });
});

describe("the line", () => {
  it("waits for a free place, runs over the cap after twenty minutes, and is no run of its own", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { card } = await merged();
      place = false;
      await runs.monitor();
      expect(asked).toHaveLength(0);
      expect(db.getCard(card.id)!.verify!.state).toBe("waiting");
      vi.setSystemTime(Date.now() + VERIFY_PLACE_WAIT_MS + 1000);
      await runs.monitor();
      await settled(card.id);
      expect(asked).toHaveLength(1);
      expect(events("verify.start").map((e) => e.summary)).toEqual([`card ${card.id}: the verifier runs the 2 checks a merge left, over the cap: it waited 20 min for a free place`]);
      expect(db.liveRuns()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands a card that waited too long to the owner as written, and never starts in a dry run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { card } = await merged();
      live = false;
      place = false;
      vi.setSystemTime(Date.now() + VERIFY_PLACE_WAIT_MS + 1000);
      await runs.monitor();
      expect(asked).toHaveLength(0);
      vi.setSystemTime(Date.now() + VERIFY_WAIT_MAX_MS);
      await runs.monitor();
      await settled(card.id);
      expect(asked).toHaveLength(0);
      expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error" } });
      expect(events("verify.error")[0]!.summary).toMatch(/it waited \d+ min for the verifier: the card goes to the owner as written/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs one session at a time for the project", async () => {
    let release!: (r: TriageSessionResult) => void;
    verify = () => new Promise<TriageSessionResult>((resolve) => (release = resolve));
    deps.verifyTimeoutMs = 10_000;
    const first = (await merged()).card;
    await runs.monitor();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    // A second card joins the line while the first session runs.
    const builder = db.prRuns("acme/widgets", 41).find((r) => r.role === "builder")!;
    const second = db.openCard({ project: "acme/widgets", run_id: builder.id, kind: "report", question: "#7 Add a health endpoint: pull request #41 is merged; a check is left for you", detail: "Follow-up for you:\n- run the smoke test", status: "pending" });
    db.setVerify(second.id, { state: "waiting", by: "verifier", at: Date.now() });
    await runs.monitor();
    await runs.monitor();
    expect(asked).toHaveLength(1);
    expect(db.getCard(second.id)!.verify!.state).toBe("waiting");
    verify = async () => json([done(1)]);
    release(json([done(1), done(2)]));
    await settled(first.id);
    await runs.monitor();
    await settled(second.id);
    expect(asked).toHaveLength(2);
    expect(db.getCard(second.id)).toMatchObject({ status: "answered", verify: { state: "done" } });
  });

  it("gives a card whose session a restart cut short one more try, and says so", async () => {
    const { card } = await merged();
    db.setVerify(card.id, { state: "running", by: "verifier", at: Date.now(), tries: 1 });
    // A new daemon: nothing runs, and its first pass finds the card left running.
    runs = new RunManager(deps);
    await runs.monitor();
    await settled(card.id);
    expect(events("verify.again").map((e) => e.summary)).toEqual([`card ${card.id}: the daemon restarted while its checks ran (attempt 1 of 2): the verifier runs the 2 checks once more, the last time`]);
    expect(events("verify.start").map((e) => e.summary)).toEqual([`card ${card.id}: the verifier runs the 2 checks a merge left (attempt 2 of 2)`]);
    expect(events("verify.error")).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", verify: { state: "done" } });
  });

  it("hands it to the owner as written when a restart cuts the second session short too: two attempts in all", async () => {
    const { card } = await merged();
    db.setVerify(card.id, { state: "running", by: "verifier", at: Date.now(), tries: 2 });
    runs = new RunManager(deps);
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error", why: "the daemon restarted while its checks ran again, after 2 attempts", tries: 2 } });
    expect(events("verify.error").map((e) => e.summary)).toEqual([`card ${card.id}: the daemon restarted while its checks ran again, after 2 attempts: the card goes to the owner as written`]);
    expect(events("verify.again")).toEqual([]);
    // No start after that takes it back.
    runs = new RunManager(deps);
    await runs.monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error" } });
    expect(asked).toHaveLength(0);
  });

  it("takes back, once after a start, a card an older build gave up on a restart", async () => {
    const { card } = await merged();
    // As an older build left it: given up on the restart, open in the inbox, its sessions not counted.
    db.setVerify(card.id, { state: "error", by: "verifier", at: Date.now(), why: "the daemon restarted while its checks ran" });
    db.openPending(card.id);
    place = false;
    runs = new RunManager(deps);
    await runs.monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "pending", verify: { state: "waiting", tries: 1 } });
    expect(db.openCards()).toEqual([]);
    expect(events("verify.queued").map((e) => e.summary)[0]).toBe(`card ${card.id}: the daemon restarted while its checks ran (attempt 1 of 2): the verifier runs the 2 checks once more, the last time, and the card is out of the inbox until it has`);
    // Cut short again: it is the owner's for good.
    db.setVerify(card.id, { state: "running", by: "verifier", at: Date.now(), tries: 2 });
    runs = new RunManager(deps);
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error", tries: 2 } });
    runs = new RunManager(deps);
    await runs.monitor();
    expect(db.getCard(card.id)!.status).toBe("open");
    expect(asked).toHaveLength(0);
  });

  it("leaves with the owner a card the verifier itself handed back, whatever restarts follow", async () => {
    // The rest is the owner's.
    verify = async () => json([done(1), yours(2)]);
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "yours", tries: 1 } });
    runs = new RunManager(deps);
    await runs.monitor();
    await runs.monitor();
    expect(asked).toHaveLength(1);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "yours" } });
    expect(events("verify.again")).toEqual([]);
  });

  it("leaves with the owner a card the verifier failed on for a reason of its own: only a restart earns the second try", async () => {
    verify = async () => ({ text: "I could not tell." });
    const { card } = await merged();
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error", why: "no verdict on the session's last line", tries: 1 } });
    runs = new RunManager(deps);
    await runs.monitor();
    await runs.monitor();
    expect(asked).toHaveLength(1);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error" } });
    expect(events("verify.queued")).toHaveLength(1);
  });

  it("leaves a waiting card to the line across a restart: nobody else reads it", async () => {
    const { card } = await merged();
    place = false;
    runs = new RunManager(deps);
    await runs.monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "pending", verify: { state: "waiting" } });
    expect(triaged + ctoAsked).toBe(0);
    place = true;
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", verify: { state: "done" } });
  });
});

describe("a card left before the verifier could run", () => {
  /** A card a merge left while the role was off: it reached the owner as written. */
  const left = async () => {
    off = ["verifier"];
    const { card } = await merged();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: null });
    off = [];
    return card;
  };

  it("is picked up on the first pass after a start: out of the inbox, its checks run, and it closes itself", async () => {
    const card = await left();
    runs = new RunManager(deps);
    await runs.monitor();
    expect(events("verify.queued").map((e) => e.summary)).toEqual([`card ${card.id}: left for the owner before the verifier could run the 2 checks; it runs them now, and the card is out of the inbox until it has`]);
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", verify: { state: "done" } });
    expect(asked).toHaveLength(1);
  });

  it("is picked up once: a card the verifier handed back stays the owner's across the next start", async () => {
    const card = await left();
    verify = async () => json([yours(1), yours(2)]);
    runs = new RunManager(deps);
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "yours" } });
    runs = new RunManager(deps);
    await runs.monitor();
    await runs.monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "yours" } });
    expect(events("verify.queued")).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it("is picked up without a restart once the role is turned on, and never in a dry run", async () => {
    off = ["verifier"];
    const { card } = await merged();
    await settled(card.id);
    await runs.monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: null });
    off = [];
    live = false;
    await runs.monitor();
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: null });
    live = true;
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", verify: { state: "done" } });
  });

  it("leaves alone a card that lists no check, one the owner answered and one of another kind", async () => {
    const card = await left();
    db.closeCard(card.id, "answered", "done by hand");
    const builder = db.getRun(card.run_id!)!;
    const plain = db.openCard({ project: "acme/widgets", run_id: builder.id, kind: "report", question: "pull request #41 is ready", detail: "no follow-up here" });
    const blocked = db.openCard({ project: "acme/widgets", run_id: builder.id, kind: "blocked", question: "blocked", detail: card.detail });
    runs = new RunManager({ ...deps, roles: () => [BUILDER, REVIEWER, VERIFIER] });
    await runs.monitor();
    expect(events("verify.queued")).toEqual([]);
    expect(db.getCard(card.id)).toMatchObject({ status: "answered", answer: "done by hand", verify: null });
    expect(db.getCard(plain.id)!.verify).toBeNull();
    expect(db.getCard(blocked.id)!.verify).toBeNull();
    expect(asked).toHaveLength(0);
  });
});

describe("with the verifier off", () => {
  it("the card goes its way as before: triage, then the owner", async () => {
    off = ["verifier"];
    const { card } = await merged();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: null, triage: "failed" });
    expect(asked).toHaveLength(0);
    expect(events("verify.queued")).toEqual([]);
    // The CTO's gate says of it what is true: the pull request is merged, never that it waits for the merge.
    expect(events("cto.skipped").map((e) => e.summary)).toEqual([`report: card ${card.id} not read: its pull request is merged, and the checks the merge left are the owner's to make`]);
  });

  it("a card already in the line goes to the owner as written once the role is turned off", async () => {
    const { card } = await merged();
    off = ["verifier"];
    await runs.monitor();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: { state: "error", why: "the verifier is off" } });
  });

  it("is off where the workspace has no checkout to give it", async () => {
    (workspace as { reading?: unknown }).reading = undefined;
    const { card } = await merged();
    await settled(card.id);
    expect(db.getCard(card.id)).toMatchObject({ status: "open", verify: null });
  });
});

describe("the session as it is launched", () => {
  it("is a reading session that may run: the sandbox on, no file tools, no MCP server, gh reads only, local ports only when given", async () => {
    const workdir = mkdtempSync(join(tmpdir(), "shogun-verify-repo-"));
    mkdirSync(join(workdir, ".git"));
    const tmp = mkdtempSync(join(tmpdir(), "shogun-verify-launch-"));
    type Seen = { script: string; settings: { sandbox: { enabled: boolean; failIfUnavailable: boolean; allowUnsandboxedCommands: boolean; network: { allowLocalBinding: boolean; deniedDomains: string[] } }; permissions: { deny: string[] } }; mcp: unknown };
    const launch = async (localStack?: { ports: string }): Promise<Seen> => {
      const seen: Seen[] = [];
      await triageSession({
        agent: new ClaudeAgent(),
        run: { id: "verify-1", workdir },
        role: VERIFIER,
        prompt: "verify",
        permissions: "auto",
        model: null,
        env: { SHOGUN_RUN_ID: "verify-1" },
        guardCommand: "guard",
        closedDirs: [],
        tmp,
        label: "verify",
        maxTurns: VERIFY_TURNS,
        ...(localStack ? { localStack } : {}),
        run_: (async (_cmd: string, args: string[]) => {
          const dir = dirname(args[0]!);
          if (existsSync(join(dir, "settings.json"))) seen.push({ script: readFileSync(args[0]!, "utf8"), settings: JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")), mcp: JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8")) });
          return { code: 0, stdout: "", stderr: "" };
        }) as never,
      });
      return seen[0]!;
    };
    const closed = await launch();
    expect(closed.settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false });
    expect(closed.settings.sandbox.network.allowLocalBinding).toBe(false);
    expect(closed.settings.sandbox.network.deniedDomains).toContain("localhost");
    expect(closed.settings.permissions.deny).toEqual(expect.arrayContaining(["Edit", "Write", "mcp__*"]));
    expect(closed.mcp).toEqual({ mcpServers: {} });
    expect(closed.script).toContain("SHOGUN_GH_READS='1'");
    expect(closed.script).toContain("SHOGUN_READ_ONLY='1'");
    expect(closed.script).toContain(`--max-turns ${VERIFY_TURNS}`);
    expect(closed.script).toContain("--strict-mcp-config");
    expect(closed.script).toMatch(/--disallowedTools='[^']*Edit/);
    expect((await launch({ ports: "42490-42499" })).settings.sandbox.network.allowLocalBinding).toBe(true);
    // The session's folder is removed after.
    expect(readdirSync(tmp)).toEqual([]);
  });
});
