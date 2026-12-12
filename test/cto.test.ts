import { describe, expect, it } from "vitest";
import { checkCto, CROSSES, CtoLine, type CtoContext, ctoCardText, type CtoVerdict, CTO_KINDS, decidable, decisionCrosses, decisionsText, decisionsView, escalationText, evidence, hardLine, READ_ONCE, isDecision, overruleText, parseCtoVerdict, SKIPS } from "../src/core/cto.ts";
import { BY_HAND, GRANT, grantChoices } from "../src/core/grants.ts";
import { REPORT_CHOICES } from "../src/core/report-answer.ts";
import { resultUsage } from "../src/core/triage.ts";
import type { Card, CardKind, Choice, CtoRecord } from "../src/core/types.ts";

const labels = (...l: string[]): Choice[] => l.map((label) => ({ label }));
const BLOCKED = labels("try again", "stop the run");
const PLAN = labels("build it", "not now");
const FAILED = labels("retry", "leave it");
const BLOCKERS: Choice[] = [...labels("queue the blockers too", "plan them first", "skip the wait"), { label: "wait for…", takesText: true }];

const card = (kind: CardKind, question: string, choices: Choice[] = [], more: Partial<Card> = {}) => ({ kind, question, choices, before: null, pattern: null, cto: null, ...more });
const ctx = (more: Partial<CtoContext> = {}): CtoContext => ({ choices: [], live: true, stuck: null, reviewed: false, ask: [], ...more });
const of = (c: { choices: Choice[] }, more: Partial<CtoContext> = {}) => ctx({ choices: c.choices, ...more });
const decided = (more: Partial<CtoVerdict> = {}): CtoVerdict => ({ verdict: "decided", line: "the builder asked which helper to use; told it the one the repository has", why: "the repository already has one", checked: ["src/util"], confidence: "high", choice: null, answer: "Use the helper in src/util and carry on.", choices: [], crosses: null, pattern: "which of two helpers", scope: null, ...more });

describe("the verdict's last line", () => {
  it("is read with its fields trimmed and cut", () => {
    expect(parseCtoVerdict('I looked.\n{"verdict":"decided","choice":0,"line":" build the plan ","why":" it is complete ","checked":["the plan"," the issue "],"confidence":"HIGH","pattern":"a complete plan"}')).toEqual({ verdict: "decided", line: "build the plan", why: "it is complete", checked: ["the plan", "the issue"], confidence: "high", choice: 0, answer: null, choices: [], crosses: null, pattern: "a complete plan", scope: null });
    expect(parseCtoVerdict('{"verdict":"decided","choice":null,"answer":"Carry on.\\nUse main.","line":"x","why":"y","confidence":"medium","scope":"split the export out"}')).toMatchObject({ choice: null, answer: "Carry on.\nUse main.", confidence: "medium", scope: "split the export out" });
    expect(parseCtoVerdict('{"verdict":"escalate","line":"#7: needs a key","choices":["give it","skip"],"why":"a key","crosses":"Secret"}')).toMatchObject({ verdict: "escalate", crosses: "secret", choices: ["give it", "skip"] });
    expect(parseCtoVerdict('{"verdict":"waits","on":" #41 ","line":"x","why":"y","confidence":"high"}')).toMatchObject({ verdict: "waits", on: "#41" });
    expect(parseCtoVerdict('{"verdict":"escalate","line":"x","crosses":"whatever"}')).toMatchObject({ crosses: null });
    // A choice is a whole number or nothing; a long line is cut; at most eight things checked.
    expect(parseCtoVerdict('{"verdict":"decided","choice":"0","line":"x"}')).toMatchObject({ choice: null });
    expect(parseCtoVerdict('{"verdict":"decided","choice":1.5,"line":"x"}')).toMatchObject({ choice: null });
    expect(parseCtoVerdict(JSON.stringify({ verdict: "note", line: "a".repeat(400), checked: Array.from({ length: 20 }, (_, i) => `c${i}`) }))!.line).toHaveLength(200);
    expect(parseCtoVerdict(JSON.stringify({ verdict: "note", line: "x", checked: Array.from({ length: 20 }, (_, i) => `c${i}`) }))!.checked).toHaveLength(8);
  });

  it("is nothing without a verdict it knows", () => {
    expect(parseCtoVerdict("I think we should carry on.")).toBeNull();
    expect(parseCtoVerdict('{"verdict":"handled","line":"x","answer":"y"}')).toBeNull();
    expect(parseCtoVerdict('{"verdict":"merge","line":"x"}')).toBeNull();
    expect(parseCtoVerdict("{not json}")).toBeNull();
  });
});

describe("the hard line in words", () => {
  it("knows a secret, production, money and deleting data", () => {
    for (const t of ["needs STRIPE_API_KEY, an api key only you have", "paste the access token", "the credentials for the registry", "add the password to .env", "NEEDS SECRET: SENTRY_DSN", "a GitHub token with repo scope"]) expect(hardLine(t), t).toBe("secret");
    for (const t of ["run the migration on production", "deploy to staging and prod", "should it go live today", "npm publish the package", "the live database has the rows", "release to customers"]) expect(hardLine(t), t).toBe("production");
    for (const t of ["upgrade the plan to get more minutes", "this needs a paid plan", "buy the font licence", "it costs $20 a month", "the subscription lapsed", "set up billing"]) expect(hardLine(t), t).toBe("money");
    for (const t of ["delete the old users table", "drop the staging database", "truncate the events rows", "rm -rf the cache", "force-push over the branch", "wipe the bucket"]) expect(hardLine(t), t).toBe("data");
  });

  it("leaves ordinary engineering alone", () => {
    for (const t of ["which of two helpers to use", "main is red on a check the branch did not touch", "bring the base branch in and carry on", "the tokens page shows input and output tokens", "delete the unused import", "drop the extra argument", "the lint check fails on a file the branch did not touch", "retry the flaky test", "the product page needs a loading state"]) expect(hardLine(t), t).toBeNull();
  });

  it("refuses in a decision's own words a merge, what agents may do, and a change of scope too", () => {
    for (const t of ["merge it once green", "merge the PR anyway", "merge #41 now", "push to main directly", "merge once green"]) expect(decisionCrosses(t), t).toBe("merge");
    for (const t of ["allow the host for this project", "edit .shogun/roles/builder.md", "change the permission mode", "add it to agent.hosts", "turn off the guard"]) expect(decisionCrosses(t), t).toBe("permissions");
    for (const t of ["mark it won't do", "do it later", "split the export into its own issue", "close it as a duplicate", "this is out of scope, drop the requirement", "close the issue", "wontfix"]) expect(decisionCrosses(t), t).toBe("scope");
    for (const t of ["Bring main in and carry on.", "merge main into your branch, then run the tests", "Use the simpler approach and say so in the pull request.", "try again", "build it", "not now", "retry", "leave it", "queue the blockers too", "plan them first", "skip the wait", "run their checks again", "send it back to a builder", "read it again", "stop the run", "fix #616 first"]) expect(decisionCrosses(t), t).toBeNull();
  });
});

describe("what the CTO may read at all", () => {
  it("is an ask, a blocked, a failed, a plan card, and the project's two own stuck cards", () => {
    expect(CTO_KINDS).toEqual(["ask", "blocked", "failed", "plan", "report", "stuck"]);
    expect(decidable(card("ask", "which helper?"), ctx())).toBeNull();
    expect(decidable(card("blocked", "main is red on lint"), of({ choices: BLOCKED }))).toBeNull();
    expect(decidable(card("failed", "the session ended", FAILED), of({ choices: FAILED }, { live: false }))).toBeNull();
    expect(decidable(card("plan", "#7 Add a health endpoint: the plan is written, build it?", PLAN), of({ choices: PLAN }, { live: false }))).toBeNull();
    expect(decidable(card("stuck", "#41 is on no queue\n#7 waits for it", BLOCKERS), of({ choices: BLOCKERS }, { stuck: "blockers", live: false }))).toBeNull();
    expect(decidable(card("stuck", "main is red", labels("run their checks again")), ctx({ choices: labels("run their checks again"), stuck: "base", live: false }))).toBeNull();
  });

  it("is never a permission, a screen, a proposal, a suggestion, a task or an idle card", () => {
    for (const kind of ["permission", "screen", "proposal", "suggestion", "task", "idle"] as const) expect(decidable(card(kind, "anything"), ctx()), kind).toMatchObject({ why: expect.stringContaining("owner's alone") });
    expect(decidable(card("permission", "allow: Bash(rm)"), ctx())!.crosses).toBe("permissions");
  });

  it("is never another stuck card: a run that moved too often, a failed deploy, a park gone stale", () => {
    expect(decidable(card("stuck", "the run moved accounts three times", labels("wait for the reset", "stop the run")), ctx({ stuck: null }))).toMatchObject({ why: "this stuck card is the owner's alone" });
    expect(decidable(card("stuck", "the deploy of #41 failed", labels("retry the deploy", "fix the base (ci-fixer)")), ctx({ stuck: null }))).not.toBeNull();
  });

  it("is never a card offering a secret or a host to allow", () => {
    const secret = grantChoices(["STRIPE_API_KEY"]);
    expect(decidable(card("blocked", "cannot run the checkout tests", secret), of({ choices: secret }))).toMatchObject({ crosses: "secret" });
    expect(decidable(card("blocked", "x", labels(BY_HAND)), ctx())).toMatchObject({ crosses: "secret" });
    expect(decidable(card("blocked", "x", [{ label: "anything", secretNames: ["A_KEY"] }]), ctx())).toMatchObject({ crosses: "secret" });
    // The agent's own choices, kept in `before` when triage rewrote the card, count too.
    expect(decidable(card("blocked", "x", [], { before: { question: "x", detail: null, choices: labels(GRANT) } }), ctx())).toMatchObject({ crosses: "secret" });
    const host = labels("allow data.example.com for this project", "use another source", "stop the run");
    expect(decidable(card("blocked", "the sandbox refused data.example.com", host), of({ choices: host }))).toMatchObject({ crosses: "permissions", why: "allowing a host is the owner's alone" });
  });

  it("is never a hand-over that only waits for the merge, nor a report with nothing to send back", () => {
    const report = card("report", "#7 Add a health endpoint: pull request #41 is ready, reviewed, nothing must change", REPORT_CHOICES);
    expect(decidable(report, of(report, { reviewed: true, live: false, pr: "open" }))).toEqual({ crosses: "merge", why: "the pull request passed its review and only waits for the merge, which is the owner's" });
    expect(decidable(card("report", "#7 Add a health endpoint: pull request #41 is ready"), ctx({ live: false, pr: "open" }))).toEqual({ crosses: "merge", why: "the card offers no way to send the pull request back to a builder: only the merge is left, which is the owner's" });
    expect(decidable(card("report", "#7: done without a pull request"), ctx({ live: false }))).toMatchObject({ crosses: "merge" });
    const changes = card("report", "#7 Add a health endpoint: pull request #41 is ready, the reviewer asks for changes; review rounds used up", REPORT_CHOICES);
    expect(decidable(changes, of(changes, { live: false }))).toBeNull();
  });

  it("says what is true of a report's pull request: merged already, never opened, or waiting for the merge", () => {
    // A run that opened no pull request has none waiting for a merge.
    expect(decidable(card("report", "#7: done without a pull request"), ctx({ live: false, pr: "none" }))).toEqual({ crosses: "unsure", why: "its run ended without a pull request: nothing can be sent back or merged, and what is left is the owner's" });
    // A pull request already merged waits for no merge, reviewed or not, with the hand-over's choices or none.
    const report = card("report", "#7 Add a health endpoint: pull request #41 is ready, reviewed, nothing must change", REPORT_CHOICES);
    const merged = { crosses: "unsure", why: "its pull request is merged already: nothing waits for a decision, and what the card says is left is the owner's" };
    expect(decidable(report, of(report, { reviewed: true, live: false, pr: "merged" }))).toEqual(merged);
    expect(decidable(card("report", "#7 Add a health endpoint: pull request #41 is merged"), ctx({ live: false, pr: "merged" }))).toEqual(merged);
    // The card a merge left says so, by what the verifier made of it.
    const left = { kind: "report" as const, question: "#7 Add a health endpoint: pull request #41 is merged; a check is left for you", detail: "Follow-up for you:\n- look at the page", choices: [] };
    const why = (verify?: "waiting" | "yours" | "failed" | "error") => decidable({ ...left, ...(verify ? { verify: { state: verify, by: "verifier" as const, at: 1 } } : {}) }, ctx({ live: false, pr: "merged" }))!.why;
    expect(why()).toBe("its pull request is merged, and the checks the merge left are the owner's to make");
    expect(why("yours")).toBe("its pull request is merged, and the verifier ran what it could of the checks the merge left: the rest are the owner's to make");
    expect(why("failed")).toBe("its pull request is merged, and a check the merge left failed when the verifier ran it: what happens next is the owner's");
    expect(why("error")).toBe("its pull request is merged, and the verifier could not run the checks the merge left: they are the owner's to make");
    for (const reason of Object.values(SKIPS)) expect(reason.includes("merged") && /waits for the merge/.test(reason), reason).toBe(false);
  });

  it("is never a pattern the owner wants asked every time", () => {
    const c = card("ask", "which library?", [], { pattern: "Which of two libraries to add." });
    expect(decidable(c, ctx({ ask: ["which of two libraries to add"] }))).toMatchObject({ why: "the owner wants to be asked every time when which of two libraries to add" });
    expect(decidable(c, ctx({ ask: ["something else"] }))).toBeNull();
  });

  it("is never a question that names the hard line, as the agent wrote it or as triage rewrote it", () => {
    expect(decidable(card("ask", "#7: run the migration on production now, or wait?"), ctx())).toMatchObject({ crosses: "production" });
    expect(decidable(card("blocked", "#7: the tests need an API key only you have"), ctx())).toMatchObject({ crosses: "secret" });
    expect(decidable(card("ask", "#7: the build needs a paid plan for more minutes. Upgrade?"), ctx())).toMatchObject({ crosses: "money" });
    expect(decidable(card("ask", "#7: delete the legacy users table?"), ctx())).toMatchObject({ crosses: "data" });
    expect(decidable(card("ask", "#7: which way?", [], { before: { question: "should I drop the staging database first?", detail: null, choices: [] } }), ctx())).toMatchObject({ crosses: "data" });
  });

  it("is read once: never a card the CTO already read", () => {
    const record: CtoRecord = { verdict: "escalated", by: "cto", at: 1, line: "x", why: "y", checked: [] };
    expect(decidable(card("ask", "which helper?", [], { cto: record }), ctx())).toMatchObject({ why: "the CTO read this card once already" });
  });
});

describe("what a verdict may do", () => {
  const ask = card("ask", "which helper?");
  const blockedLive = card("blocked", "main is red on lint, which the branch did not touch");

  it("takes an escalation as said", () => {
    expect(checkCto({ ...decided(), verdict: "escalate", why: "needs a key", crosses: "secret" }, ask, ctx())).toEqual({ do: "escalate", why: "needs a key", crosses: "secret" });
    expect(checkCto({ ...decided(), verdict: "escalate", why: "", line: "#7: which way?", crosses: null }, ask, ctx())).toEqual({ do: "escalate", why: "#7: which way?", crosses: "unsure" });
  });

  it("answers a waiting session in words", () => {
    expect(checkCto(decided(), ask, ctx())).toEqual({ do: "answer", text: "Use the helper in src/util and carry on.", label: "Use the helper in src/util and carry on." });
  });

  it("picks one of the card's choices by index, as the owner's click would", () => {
    expect(checkCto(decided({ choice: 0, answer: null }), blockedLive, ctx({ choices: BLOCKED }))).toEqual({ do: "answer", option: 0, label: "try again" });
    expect(checkCto(decided({ choice: 1, answer: null }), blockedLive, ctx({ choices: BLOCKED }))).toEqual({ do: "answer", option: 1, label: "stop the run" });
    const plan = card("plan", "#7: the plan is written, build it?", PLAN);
    expect(checkCto(decided({ choice: 0, answer: null }), plan, of(plan, { live: false }))).toEqual({ do: "answer", option: 0, label: "build it" });
    expect(checkCto(decided({ choice: 1, answer: null }), plan, of(plan, { live: false }))).toEqual({ do: "answer", option: 1, label: "not now" });
    const failed = card("failed", "the session ended", FAILED);
    expect(checkCto(decided({ choice: 0, answer: null }), failed, of(failed, { live: false }))).toMatchObject({ do: "answer", option: 0, label: "retry" });
    const blockers = card("stuck", "#41 is on no queue", BLOCKERS);
    for (const [i, label] of ["queue the blockers too", "plan them first", "skip the wait"].entries()) expect(checkCto(decided({ choice: i, answer: null }), blockers, of(blockers, { stuck: "blockers", live: false }))).toEqual({ do: "answer", option: i, label });
    const base = card("stuck", "main is red", labels("run their checks again"));
    expect(checkCto(decided({ choice: 0, answer: null }), base, of(base, { stuck: "base", live: false }))).toMatchObject({ do: "answer", option: 0 });
  });

  it("sends a hand-over back or has it read again, and never merges it", () => {
    const report = card("report", "#7: pull request #41 is ready, the reviewer asks for changes", REPORT_CHOICES);
    const c = of(report, { live: false });
    expect(checkCto(decided({ choice: 0, answer: null }), report, c)).toEqual({ do: "answer", option: 0, label: "send it back to a builder" });
    expect(checkCto(decided({ choice: 1, answer: null }), report, c)).toEqual({ do: "answer", option: 1, label: "read it again" });
    expect(checkCto(decided({ choice: 2, answer: null }), report, c)).toMatchObject({ do: "escalate", crosses: "merge" });
    // Words on a report are a builder's note or a merge: never the CTO's.
    expect(checkCto(decided({ choice: null, answer: "merge it once green" }), report, c)).toMatchObject({ do: "escalate" });
  });

  it("turns a decision on a card it may not decide into an escalation, whatever the model says", () => {
    const secret = grantChoices(["STRIPE_API_KEY"]);
    const secretCard = card("blocked", "cannot run the checkout tests", secret);
    expect(checkCto(decided({ choice: 0, answer: null }), secretCard, of(secretCard))).toMatchObject({ do: "escalate", crosses: "secret" });
    expect(checkCto(decided(), secretCard, of(secretCard))).toMatchObject({ do: "escalate", crosses: "secret" });
    const host = labels("allow data.example.com for this project", "use another source", "stop the run");
    const hostCard = card("blocked", "the sandbox refused data.example.com", host);
    for (const choice of [0, 1, 2]) expect(checkCto(decided({ choice, answer: null }), hostCard, of(hostCard))).toMatchObject({ do: "escalate", crosses: "permissions" });
    expect(checkCto(decided(), card("permission", "allow: Bash(curl)"), ctx())).toMatchObject({ do: "escalate", crosses: "permissions" });
    expect(checkCto(decided(), card("screen", "the session is held on a prompt"), ctx())).toMatchObject({ do: "escalate" });
    expect(checkCto(decided({ choice: 0, answer: null }), card("suggestion", "queue #10 to build", labels("accept", "reject")), ctx({ choices: labels("accept", "reject") }))).toMatchObject({ do: "escalate" });
    expect(checkCto(decided({ choice: 0, answer: null }), card("task", "#9 Renew the domain", labels("Done", "Not mine")), ctx({ choices: labels("Done", "Not mine") }))).toMatchObject({ do: "escalate" });
    expect(checkCto(decided(), card("idle", "the agent stopped"), ctx())).toMatchObject({ do: "escalate" });
    expect(checkCto(decided({ choice: 0, answer: null }), card("stuck", "the deploy of #41 failed", labels("retry the deploy")), ctx({ choices: labels("retry the deploy") }))).toMatchObject({ do: "escalate" });
    expect(checkCto(decided(), card("ask", "#7: run the migration on production now?"), ctx())).toMatchObject({ do: "escalate", crosses: "production" });
  });

  it("refuses a choice that changes the scope, takes the owner's words, or is not there", () => {
    const scoped = labels("carry it in this PR", "mark it won't do", "do it later", "split it in two", "close as a duplicate of #9");
    const c = card("ask", "#7: the export does not fit. What now?", scoped);
    expect(checkCto(decided({ choice: 0, answer: null }), c, of(c))).toMatchObject({ do: "answer", option: 0 });
    for (const choice of [1, 2, 3, 4]) expect(checkCto(decided({ choice, answer: null }), c, of(c)), scoped[choice]!.label).toMatchObject({ do: "escalate", crosses: "scope" });
    expect(checkCto(decided({ choice: 7, answer: null }), c, of(c))).toMatchObject({ do: "escalate", why: "the card has no choice 7" });
    expect(checkCto(decided({ choice: -1, answer: null }), c, of(c))).toMatchObject({ do: "escalate" });
    const blockers = card("stuck", "#41 is on no queue", BLOCKERS);
    expect(checkCto(decided({ choice: 3, answer: null }), blockers, of(blockers, { stuck: "blockers", live: false }))).toMatchObject({ do: "escalate", why: expect.stringContaining("the owner's own words") });
    const merging = labels("fix main first", "merge anyway");
    const m = card("blocked", "#7: built, but main is red. Fix main first, or go on?", merging);
    expect(checkCto(decided({ choice: 0, answer: null }), m, of(m))).toMatchObject({ do: "answer", option: 0 });
    expect(checkCto(decided({ choice: 1, answer: null }), m, of(m))).toMatchObject({ do: "escalate", crosses: "merge" });
  });

  it("refuses words that cross the line: a secret, production, money, data, a merge, permissions, the scope, a host, a wait", () => {
    const refused: Array<[string, string]> = [
      ["Use the token in the keychain and carry on.", "secret"],
      ["Run the migration on production, then carry on.", "production"],
      ["Upgrade the plan and retry.", "money"],
      ["Delete the old users table and carry on.", "data"],
      ["Looks good: merge it once green.", "merge"],
      ["Add the host to agent.hosts and retry.", "permissions"],
      ["Drop the requirement: it is out of scope.", "scope"],
      ["Split the export into its own issue and finish the rest.", "scope"],
      ["allow data.example.com for this project", "permissions"],
      ["wait until 2027-01-10", "scope"],
      ["wait for #41", "scope"],
    ];
    for (const [answer, crosses] of refused) expect(checkCto(decided({ answer }), ask, ctx()), answer).toMatchObject({ do: "escalate", crosses });
  });

  it("escalates low confidence, a missing why and a missing line", () => {
    for (const confidence of ["low", "", "unsure", "0.4"]) expect(checkCto(decided({ confidence }), ask, ctx()), confidence).toMatchObject({ do: "escalate", crosses: "unsure" });
    expect(checkCto(decided({ confidence: "medium" }), ask, ctx())).toMatchObject({ do: "answer" });
    expect(checkCto(decided({ why: "" }), ask, ctx())).toEqual({ do: "escalate", why: "the CTO gave no reason", crosses: "unsure" });
    expect(checkCto(decided({ line: "" }), ask, ctx())).toMatchObject({ do: "escalate", why: "the CTO gave no line" });
  });

  it("escalates a pattern the owner wants asked every time, the card's or the verdict's", () => {
    expect(checkCto(decided({ pattern: "Which of two helpers." }), ask, ctx({ ask: ["which of two helpers"] }))).toMatchObject({ do: "escalate", why: expect.stringContaining("asked every time") });
    expect(checkCto(decided({ pattern: "" }), card("ask", "which helper?", [], { pattern: "which of two helpers" }), ctx({ ask: ["which of two helpers"] }))).toMatchObject({ do: "escalate" });
  });

  it("needs a choice on a card acted on by its choices, an answer in words otherwise, and somebody to hear it", () => {
    const plan = card("plan", "#7: the plan is written, build it?", PLAN);
    expect(checkCto(decided({ choice: null, answer: "Build it." }), plan, of(plan, { live: false }))).toMatchObject({ do: "escalate", why: expect.stringContaining("picked none") });
    expect(checkCto(decided({ choice: null, answer: null }), ask, ctx())).toMatchObject({ do: "escalate", why: "decided without an answer" });
    expect(checkCto(decided(), ask, ctx({ live: false }))).toMatchObject({ do: "escalate", why: expect.stringContaining("nobody is there") });
    // A blocked run that has ended is started again with the words.
    expect(checkCto(decided({ answer: "Try again with the base branch brought in." }), blockedLive, ctx({ live: false }))).toMatchObject({ do: "answer", text: "Try again with the base branch brought in." });
  });

  it("lets it wait for other work only on an ask or a blocked card, and only on work it names", () => {
    const waits = (on?: string): CtoVerdict => ({ ...decided(), verdict: "waits", answer: null, ...(on ? { on } : {}) });
    expect(checkCto(waits("#41"), blockedLive, ctx())).toEqual({ do: "waits", on: "#41" });
    expect(checkCto(waits("PR #41"), ask, ctx())).toEqual({ do: "waits", on: "PR #41" });
    expect(checkCto(waits("base"), blockedLive, ctx())).toEqual({ do: "waits", on: "base" });
    expect(checkCto(waits(), blockedLive, ctx())).toMatchObject({ do: "escalate", why: "waits without the work it waits for" });
    expect(checkCto(waits("next Tuesday"), blockedLive, ctx())).toMatchObject({ do: "escalate" });
    const plan = card("plan", "#7: the plan is written, build it?", PLAN);
    expect(checkCto(waits("#41"), plan, of(plan, { live: false }))).toMatchObject({ do: "escalate", why: "a plan card cannot wait for other work" });
  });

  it("closes with a note only a card nobody waits on and no choice acts on", () => {
    const note: CtoVerdict = { ...decided(), verdict: "note", answer: null };
    expect(checkCto(note, blockedLive, ctx({ live: false }))).toEqual({ do: "note" });
    expect(checkCto(note, blockedLive, ctx({ live: true }))).toMatchObject({ do: "escalate", why: expect.stringContaining("answers nobody") });
    const failed = card("failed", "the session ended", FAILED);
    expect(checkCto(note, failed, of(failed, { live: false }))).toMatchObject({ do: "escalate" });
  });

  it("names every line it will not cross", () => {
    expect(CROSSES).toEqual(["secret", "production", "money", "data", "merge", "permissions", "scope", "unsure"]);
  });
});

describe("what the prompt gets", () => {
  it("shows the card with its choices by number, and the agent's own words when triage rewrote it", () => {
    const text = ctoCardText({ kind: "blocked", question: "#7: built, but lint is red on main. Bring main in, or wait?", detail: "the detail", triage: "question", before: { question: "CI stays red on lint", detail: "the agent's detail", choices: [] } }, { choices: labels("bring main in", "wait"), live: true, stuck: null }, "builder");
    expect(text).toContain("kind: blocked (the builder's session is paused on it: your answer is typed to it)");
    expect(text).toContain("0) bring main in\n1) wait");
    expect(text).toContain("as the builder wrote it:\nCI stays red on lint");
    expect(text).toContain("the agent's detail");
    expect(ctoCardText({ kind: "ask", question: "which helper?", detail: null, triage: null, before: null }, { choices: [], live: true, stuck: null }, "planner")).toContain("choices: none. Decide with `answer`, in words.");
    expect(ctoCardText({ kind: "stuck", question: "#41 is on no queue", detail: null, triage: null, before: null }, { choices: BLOCKERS, live: false, stuck: "blockers" }, null)).toContain("3) wait for… (the owner's own words: never yours)");
  });

  it("says why the card came this far", () => {
    expect(escalationText({ kind: "blocked", triage: "question" }, true)).toMatch(/Triage read it and could not answer it/);
    expect(escalationText({ kind: "blocked", triage: "failed" }, true)).toMatch(/Triage could not read it/);
    expect(escalationText({ kind: "stuck", triage: null }, false)).toBe("No one read this stuck card before you.");
  });

  it("lists its own decisions, and the ones the owner overruled as the owner's taste", () => {
    const base = { by: "cto" as const, at: 1, why: "y", checked: [] };
    const rows = [
      { id: 12, question: "which helper?", before: null, answer: "Use the one in src/util.", cto: { ...base, verdict: "decided" as const, line: "told it the repository's helper", answer: "Use the one in src/util." } },
      { id: 13, question: "rewritten", before: { question: "retry or not?", detail: null, choices: [] }, answer: "leave it", cto: { ...base, verdict: "decided" as const, line: "retried it", answer: "retry", overruled: { answer: "leave it", at: 2, sent: false, late: "the run has ended" } } },
      { id: 14, question: "not the CTO's", before: null, answer: "x", cto: null },
    ];
    const text = decisionsText(rows);
    expect(text).toContain('- card 12: asked "which helper?" → you decided "Use the one in src/util." (it stood)');
    expect(text).toContain('- card 13: asked "retry or not?" → you decided "retry" → THE OWNER OVERRULED IT: "leave it". Follow the owner next time.');
    expect(text).not.toContain("card 14");
    expect(decisionsText([])).toBe("(none yet)");
  });
});

describe("the decision log", () => {
  const full = (id: number, cto: CtoRecord | null, more: Partial<Card> & { run?: { issue: string } | null } = {}): Card & { run: { issue: string } | null } => ({ id, project: "acme/widgets", run_id: "r1", issue: null, ts: 1, kind: "blocked", question: "the question", detail: null, choices: [], recommended: null, status: "answered", answer: "x", answered_at: 2, triage: null, before: null, cto, run: { issue: "7" }, ...more });
  const rec = (verdict: CtoRecord["verdict"], at: number, more: Partial<CtoRecord> = {}): CtoRecord => ({ verdict, by: "cto", at, line: `line ${at}`, why: `why ${at}`, checked: ["the diff"], ...more });

  it("lists decided, waits and note, newest first, never an escalation or a failure", () => {
    const view = decisionsView([full(1, rec("decided", 10, { answer: "try again", confidence: "high" })), full(2, rec("escalated", 20)), full(3, rec("waits", 30, { answer: "waits for #41" })), full(4, rec("failed", 40)), full(5, rec("note", 5)), full(6, null)]);
    expect(view.map((d) => d.id)).toEqual([3, 1, 5]);
    expect(view[1]).toMatchObject({ id: 1, project: "acme/widgets", issue: "7", kind: "blocked", at: 10, line: "line 10", answer: "try again", why: "why 10", checked: ["the diff"], confidence: "high", overruled: null });
    expect(isDecision({ cto: rec("escalated", 1) })).toBe(false);
    expect(isDecision({ cto: null })).toBe(false);
  });

  it("gives the question as the agent wrote it and the choices an overrule can pick, never one that takes typed words", () => {
    const [d] = decisionsView([full(1, rec("decided", 10, { answer: "queue the blockers too" }), { kind: "stuck", run_id: null, issue: null, run: null, question: "#41 is on no queue", choices: BLOCKERS })]);
    expect(d).toMatchObject({ issue: null, choices: ["queue the blockers too", "plan them first", "skip the wait"] });
    const [e] = decisionsView([full(2, rec("decided", 10), { question: "triage's line", choices: labels("a", "b"), before: { question: "the agent's words", detail: null, choices: labels("x", "y") } })]);
    expect(e).toMatchObject({ question: "the agent's words", choices: ["x", "y"] });
  });

  it("writes the overrule as the owner's note to a session still at work", () => {
    expect(overruleText("which helper?", "Use the one in src/util.", " Use lodash. ")).toBe('NOTE FROM THE OWNER: earlier you were told "Use the one in src/util." on "which helper?". That was decided for me and I overrule it. My answer: Use lodash.');
  });
});

describe("the session's tokens", () => {
  it("are read from the stream's result line", () => {
    const stream = ['{"type":"system","tools":["Bash"]}', JSON.stringify({ type: "result", result: "done", usage: { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 9000, cache_creation_input_tokens: 800 }, modelUsage: { "claude-fable-5-2": {} } })].join("\n");
    expect(resultUsage(stream)).toEqual({ input: 1200, output: 340, cacheRead: 9000, cacheWrite: 800, model: "claude-fable-5-2" });
    expect(resultUsage('{"type":"result","result":"done"}')).toBeNull();
    expect(resultUsage("nothing")).toBeNull();
  });
});

describe("the machine's line", () => {
  it("runs one session at a time, in order, and tells each how long it waited", async () => {
    const line = new CtoLine();
    let clock = 0;
    const order: string[] = [];
    let running = 0;
    let most = 0;
    const work = (name: string, takes: number) => async (waited: number) => {
      running++;
      most = Math.max(most, running);
      order.push(`${name} after ${waited}`);
      clock += takes;
      await Promise.resolve();
      running--;
      return name;
    };
    const all = [line.run(work("a", 100), () => clock), line.run(work("b", 50), () => clock), line.run(work("c", 10), () => clock)];
    expect(line.size).toBe(3);
    expect(await Promise.all(all)).toEqual(["a", "b", "c"]);
    expect(order).toEqual(["a after 0", "b after 100", "c after 150"]);
    expect(most).toBe(1);
    expect(line.size).toBe(0);
  });

  it("goes on after a session that threw", async () => {
    const line = new CtoLine();
    const failed = line.run(async () => {
      throw new Error("boom");
    });
    const next = line.run(async () => "fine");
    await expect(failed).rejects.toThrow("boom");
    expect(await next).toBe("fine");
    expect(line.size).toBe(0);
  });
});

describe("what it looked at", () => {
  const card = { kind: "report" as const, question: "#991: pull request #999 is ready, the reviewer asks for changes; review rounds used up", choices: [{ label: "send it back to a builder" }, { label: "read it again" }, { label: "merge once green" }] };
  const ctx = { choices: card.choices, live: false, ask: [] };
  const verdict = (checked: string[], more: Partial<CtoVerdict> = {}): CtoVerdict => ({ verdict: "decided", line: "sent it back to a builder to fix both", why: "both findings are required", checked, confidence: "medium", choice: 0, answer: null, choices: [], crosses: null, pattern: "review changes left undone", scope: null, ...more });
  /** The `checked` list of the CTO's first real decision, 2026-12-10: it decided without reading anything. */
  const BLIND_CHECKED = ["the card and the reviewer's last message only", "gh pr checks / gh pr view: could not run, gh config is unreadable in this sandbox", "the checkout: empty shogun-triage branch, no code to read"];

  it("counts what was read, never an entry that says it could not look or names the card alone", () => {
    expect(evidence(BLIND_CHECKED)).toEqual([]);
    expect(evidence([])).toEqual([]);
    for (const entry of ["the card only", "the builder's last message", "unable to run gh", "gh pr view failed", "git log failed: not a repository", "no access to the repository", "the diff: not available", "n/a", "the pull request could not be read", "the worktree is an empty folder", "gh pr checks: failed to load config", "the sandbox refused gh: operation not permitted", "gh did not run", "the pull request: not read", "no diff to read"]) expect(evidence([entry]), entry).toEqual([]);
    const read = ["the diff: no code changes outside src/health.ts", "the feed: the builder did not run the tests", "the diff against main", "gh pr checks: lint failed on a file the branch did not touch", "git log: 2 commits since the reviewer's verdict", "src/health.ts", "the refs line: #41 is closed", "the pull request's facts above: head 1f3a9c0, checks green", "gh run list --branch main"];
    expect(evidence(read)).toEqual(read);
    expect(evidence([...BLIND_CHECKED, "gh pr diff 999: the two findings are fixed in 4c1d2e3"])).toEqual(["gh pr diff 999: the two findings are fixed in 4c1d2e3"]);
  });

  it("turns a decision that checked nothing into an escalation, whatever its confidence", () => {
    expect(checkCto(verdict(BLIND_CHECKED), card, ctx)).toEqual({ do: "escalate", why: expect.stringMatching(/^the CTO could not look at the work: what it listed names nothing it read beyond the card/), crosses: "unsure" });
    expect(checkCto(verdict([], { confidence: "high" }), card, ctx)).toEqual({ do: "escalate", why: "the CTO could not look at the work: it listed nothing it read", crosses: "unsure" });
    expect(checkCto(verdict(["gh pr diff 999: neither finding is fixed"]), card, ctx)).toEqual({ do: "answer", option: 0, label: "send it back to a builder" });
  });

  it("asks the same of a wait and a note, and lets an escalation through as said", () => {
    const blocked = { kind: "blocked" as const, question: "waits for #41", choices: [] };
    const ended = { choices: [], live: false, ask: [] };
    expect(checkCto(verdict(["the card"], { verdict: "waits", on: "#41", choice: null }), blocked, ended)).toMatchObject({ do: "escalate", why: expect.stringContaining("could not look at the work") });
    expect(checkCto(verdict(["the refs line: #41 is open and queued"], { verdict: "waits", on: "#41", choice: null }), blocked, ended)).toEqual({ do: "waits", on: "#41" });
    expect(checkCto(verdict([], { verdict: "note", choice: null }), blocked, ended)).toMatchObject({ do: "escalate", why: expect.stringContaining("could not look at the work") });
    expect(checkCto(verdict(["the refs line: #41 merged"], { verdict: "note", choice: null }), blocked, ended)).toEqual({ do: "note" });
    expect(checkCto(verdict([], { verdict: "escalate", why: "I could not read the pull request", crosses: "unsure" }), card, ctx)).toEqual({ do: "escalate", why: "I could not read the pull request", crosses: "unsure" });
  });

  it("a card it was only kept from before is not one it read", () => {
    const skipped = { verdict: "skipped" as const, by: "cto" as const, at: 1, line: "", why: "the pull request passed its review and only waits for the merge, which is the owner's", checked: [] };
    expect(decidable({ ...card, cto: skipped }, ctx)).toBeNull();
    expect(decidable({ ...card, cto: { ...skipped, verdict: "escalated" } }, ctx)).toEqual({ why: READ_ONCE, crosses: "unsure" });
  });
});
