import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Card, Run } from "../src/core/types.ts";
import type { MergeItem } from "../src/web/api.ts";
import { holdOf, inboxItem, inboxView, ownerAsk, words } from "../src/inbox.ts";
import { baseCardText, RERUN_HELD } from "../src/core/base.ts";
import { messageTail } from "../src/core/outcome.ts";
import { SECOND_CHANGES } from "../src/trust.ts";
import { taskChoices, taskText } from "../src/core/tasks.ts";
import { InboxEmpty, inboxStopped, ItemDetail, lastMerged } from "../src/web/Inbox.tsx";
import { parseRoute } from "../src/web/route.ts";

const NOW = Date.UTC(2026, 9, 9, 12);
const noop = () => {};
const run = (over: Partial<Run> = {}): Run => ({
  id: "r1",
  project: "acme/widgets",
  issue: "52",
  title: "Add a health endpoint",
  url: "https://example.com/acme/widgets/issues/52",
  role: "builder",
  role_version: "v1",
  agent: "claude",
  status: "waiting",
  stage: null,
  pr: null,
  branch: "shogun/52",
  workdir: "/home/alex/widgets/.shogun/worktrees/issue-52",
  session: "s1",
  session_id: null,
  resumes: 0,
  resumed_at: null,
  last_message: null,
  outcome: null,
  started_at: NOW - 600_000,
  ended_at: null,
  last_event_at: NOW,
  cleaned_at: null,
  merged_at: null,
  pr_closed_at: null,
  head: null,
  tokens_in: 0,
  tokens_out: 0,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  model: null,
  account: null,
  ...over,
});
let id = 0;
const card = (kind: Card["kind"], question: string, over: Partial<Card & { run: Run | null }> = {}) => ({ id: ++id, project: "acme/widgets", run_id: "r1", issue: null, ts: NOW - id * 1000, kind, question, detail: null, choices: [], recommended: null, status: "open" as const, answer: null, answered_at: null, triage: null, before: null, run: run(), ...over });

const done = run({ status: "done", ended_at: NOW - 1000, pr: 218 });
const every = [
  card("failed", "the session ended without a pull request", { choices: [{ label: "retry" }, { label: "leave it" }], run: run({ status: "failed", ended_at: NOW }) }),
  card("report", "#52 Add a health endpoint: pull request #218 is ready, reviewed, nothing must change; not merged on its own: it changes the agents' own setup: CLAUDE.md", { detail: "https://example.com/acme/widgets/pull/218\n\nAll **done**.", run: done }),
  card("plan", "#52 Add a health endpoint: the plan is written, build it?", { choices: [{ label: "build it" }, { label: "not now" }], run: run({ role: "planner", status: "done", ended_at: NOW }) }),
  card("proposal", "HR proposes: dispatch.maxAgents 3 → 4", { run: null, choices: [{ label: "apply" }, { label: "reject" }] }),
  card("permission", "allow: git push --force", { choices: [{ label: "Yes" }, { label: "No" }] }),
  card("ask", "Which port should the health endpoint listen on? The service already uses 8080 for metrics.", { choices: [{ label: "3000" }, { label: "8081" }], recommended: 1 }),
  card("blocked", "the tests fail, after 3 attempts to fix it", { choices: [{ label: "try again" }, { label: "stop the run" }] }),
];

describe("the inbox's items", () => {
  it("says the one round of changes on a reviewer's second ask: it is the owner's, never merged", () => {
    const item = inboxItem(card("report", "#52 Add a health endpoint: pull request #218 is ready, the reviewer asks for changes: make the test assert the body", { run: done }));
    expect(item.needs).toBe(`The reviewer asks for changes; ${SECOND_CHANGES}. Merge it anyway, or leave it.`);
  });

  it("shows a report whole: an older card that kept only its tail shows the run's whole report", () => {
    const report = "The reviewer read every file.\n\nThe new helper swallows nothing.\n\nREVIEW OK";
    const cut = inboxItem(card("report", "#52 Add a health endpoint: pull request #218 is ready, reviewed, nothing must change", { detail: `https://example.com/acme/widgets/pull/218\n\n${report.slice(-30)}`, run: run({ ...done, last_message: report }) }));
    expect(cut.message).toBe(report);
    // A card written whole, or a run that says something else since, keeps the card's own text.
    const other = inboxItem(card("report", "#52 Add a health endpoint: pull request #218 is ready, reviewed, nothing must change", { detail: "https://example.com/acme/widgets/pull/218\n\nAll done.", run: run({ ...done, last_message: "Something later." }) }));
    expect(other.message).toBe("All done.");
  });

  it("shows the agent's whole last message on a blocked, plan or idle card that kept only its tail", () => {
    const message = Array.from({ length: 60 }, (_, n) => `Paragraph ${n} of what the builder found, with enough words to fill a line of the report.`).join("\n\n");
    const tail = messageTail(message);
    expect(tail.length).toBeLessThan(message.length);
    const blocked = inboxItem(card("blocked", "BLOCKED: the migration needs a decision", { detail: tail, run: run({ last_message: message }) }));
    expect(blocked.message).toBe(message);
    const plan = inboxItem(card("plan", "#52 Add a health endpoint: the plan is written, build it?", { detail: `https://example.com/acme/widgets/issues/52\n\n${tail}`, run: run({ role: "planner", last_message: message }) }));
    expect(plan.message).toBe(message);
    const idle = inboxItem(card("idle", "Paragraph 59 of what the builder found", { detail: tail, run: run({ last_message: message }) }));
    expect(idle.message).toBe(message);
    // A screen's lines are no message: a card whose text is not the end of the last message keeps its own.
    const screen = inboxItem(card("screen", "the session is held on a prompt", { detail: "Do you want to proceed?\n❯ 1. Yes", run: run({ last_message: message }) }));
    expect(screen.message).toBe("Do you want to proceed?\n❯ 1. Yes");
  });

  it("gives every kind its verb, the issue's own title and a sentence saying what it needs", () => {
    const items = every.map(inboxItem);
    expect(items.map((i) => i.verb)).toEqual(["RETRY", "MERGE", "DECIDE", "APPLY", "ALLOW", "ANSWER", "UNBLOCK"]);
    for (const i of items) {
      expect(i.needs).toMatch(/^[A-Z].*\.$/);
      expect(i.title).not.toContain("pull request #218 is ready");
    }
    const merge = items[1]!;
    expect(merge.title).toBe("Add a health endpoint");
    expect(merge.what).toBe("auto-merge held it: changes CLAUDE.md");
    expect(merge.needs).toBe("Merge it. Auto-merge held it because it changes CLAUDE.md.");
    // The address is a link of its own, not part of the message.
    expect(merge.message).toBe("All **done**.");
    expect(items[4]!.needs).toBe("Allow or deny: `git push --force` in issue-52.");
    expect(items[5]!.needs).toBe("Answer the builder's question; its run is paused.");
    expect(items[3]!.title).toBe("HR proposes dispatch.maxAgents 3 → 4");
  });

  it("orders by what blocks first: answers, permissions, decisions, merges, then retries; newest first in each", () => {
    const groups = inboxView(every);
    expect(groups.map((g) => g.group)).toEqual(["waiting", "permissions", "decisions", "merge", "stopped"]);
    expect(groups[0]!.items.map((i) => i.verb)).toEqual(["ANSWER", "UNBLOCK"]);
    expect(groups[2]!.items.map((i) => i.verb)).toEqual(["DECIDE", "APPLY"]);
  });

  it("shows every open card: the daemon closes a report once its pull request merged, so the counts and the phone agree", () => {
    const merged = card("report", "#52 x: pull request #218 is ready, reviewed, nothing must change", { run: run({ status: "done", pr: 218, ended_at: NOW, merged_at: NOW }) });
    expect(inboxView([merged]).flatMap((g) => g.items.map((i) => i.verb))).toEqual(["MERGE"]);
  });

  it("cuts a long line at a word, never in the middle of one", () => {
    expect(words("Which port should the health endpoint listen on? The service already uses 8080", 40)).toBe("Which port should the health endpoint…");
    expect(words("short")).toBe("short");
  });

  it("reads why auto-merge held a pull request", () => {
    expect(holdOf("#7 x: pull request #3 is ready, reviewed, nothing must change; not merged on its own: its checks are red")).toBe("its checks are red");
    expect(holdOf("#7 x: pull request #3 is ready, reviewed, nothing must change")).toBeNull();
  });
});

describe("the open item", () => {
  const detail = (c: ReturnType<typeof card>, merge?: Parameters<typeof ItemDetail>[0]["merge"]) =>
    renderToStaticMarkup(h(ItemDetail, { item: inboxItem(c), merge, roleIndex: () => 0, onBack: noop, onError: noop, mergeArmed: false, setMergeArmed: noop, choiceArmed: null, setChoiceArmed: noop }));

  it("shows its own actions, primary first, and never a bare done", () => {
    for (const c of every) expect(detail(c)).not.toContain(`<span class="label">done</span>`);
    expect(detail(every[0]!)).toMatch(/retry[\s\S]*leave it/);
    expect(detail(every[2]!)).toMatch(/build it[\s\S]*not now/);
    expect(detail(every[3]!)).toMatch(/apply[\s\S]*reject/);
    const ask = detail(every[5]!);
    expect(ask.match(/btn-recommended/g)).toHaveLength(1);
    expect(ask).toContain("dismiss: nothing to answer");
  });

  it("merges a merge item through the board, with its facts as chips", () => {
    const merge = { method: "squash", holdLabel: "hold", item: { issue: "52", title: "Add a health endpoint", url: "", run: "r1", role: "reviewer", pr: 218, prUrl: "https://example.com/acme/widgets/pull/218", review: { verdict: "ok" as const, reason: null }, checks: "green" as const, mergeable: true, held: false, reverts: null, auto: "", refused: null, doing: null, queued: false, files: 3, at: NOW } };
    const html = detail(every[1]!, merge);
    expect(html).toMatch(/btn-flow[\s\S]*merge/);
    expect(html).toContain("checks green");
    expect(html).toContain("reviewed: ok");
    expect(html).toContain("3 files changed");
    expect(html).toContain("no conflicts");
    expect(html).toContain("held: changes CLAUDE.md");
    expect(html).toContain("open pull request");
  });

  it("shows an enabled merge and the reason when no checks ran", () => {
    const item: MergeItem = { issue: "52", title: "Add a health endpoint", url: "", run: "r1", role: "builder", pr: 218, prUrl: null, review: { verdict: "none", reason: null }, checks: "none", noChecks: "no checks in this repository", mergeable: true, held: false, reverts: null, auto: "", refused: null, doing: null, queued: false, files: 1, at: NOW };
    const html = detail(every[1]!, { method: "squash", holdLabel: "hold", item });
    expect(html).toContain("no checks in this repository");
    expect(html).toContain("btn-flow");
    expect(html).not.toContain("cannot merge");
  });

  it("calls a reviewed pull request updated to main reviewed, and a pending re-read one chip", () => {
    const item = { issue: "52", title: "Add a health endpoint", url: "", run: "r1", role: "reviewer", pr: 218, prUrl: null, checks: "green" as const, mergeable: true, held: false, reverts: null, auto: "", refused: null, doing: null, queued: false, files: 3, at: NOW };
    const facts = (review: MergeItem["review"]) => detail(every[1]!, { method: "squash", holdLabel: "hold", item: { ...item, review } });
    const updated = facts({ verdict: "ok", reason: null, updated: "main", changed: null });
    expect(updated).toContain("reviewed · updated to main since");
    expect(updated).not.toContain("not reviewed");
    expect(updated).not.toContain("read again");
    const reread = facts({ verdict: "ok", reason: null, reread: true });
    expect(reread).toContain("reviewed · read again after the update");
    expect(reread).not.toContain("not reviewed");
    expect(reread.match(/read again/g)).toHaveLength(1);
    expect(facts({ verdict: "ok", reason: null, changed: "new commits by ci-fixer" })).toContain("reviewed · then new commits by ci-fixer");
    expect(facts({ verdict: "none", reason: null })).toContain("not reviewed");
  });

  it("is still while a pull request's facts are read: merge waits", () => {
    expect(detail(every[1]!)).toContain("cannot merge: reading the pull request");
  });
});

describe("the empty inbox", () => {
  it("says nothing needs you, with a large orb, what is running and the last merge", () => {
    const html = renderToStaticMarkup(h(InboxEmpty, { runs: [run({ id: "a", issue: "212" }), run({ id: "b", issue: "211" })], merged: { issue: "210", title: "Fix the docs", pr: 220, at: NOW - 60_000, project: "acme/widgets" }, dry: false }));
    expect(html).toContain("Nothing needs you.");
    expect(html).toContain("width:160px");
    expect(html).toContain("2 agents at work: ");
    expect(html).toContain("#212");
    expect(html).toContain("Fix the docs");
  });

  it("agrees with the overview: what has stopped, with the way there", () => {
    const html = renderToStaticMarkup(h(InboxEmpty, { runs: [], merged: null, dry: false, stopped: { count: 2, href: "#/" } }));
    expect(html).toContain("Nothing needs you.");
    expect(html).toContain("2 things have stopped → home");
    expect(renderToStaticMarkup(h(InboxEmpty, { runs: [], merged: null, dry: false, stopped: { count: 0, href: "#/" } }))).not.toContain("stopped");
    const overview = { pipeline: { stopped: 3 }, projects: [{ project: "acme/widgets", pipeline: { stopped: 1 } }] } as unknown as Parameters<typeof inboxStopped>[0];
    expect(inboxStopped(overview, parseRoute("#/inbox"))).toEqual({ count: 3, href: "#/" });
    // Filtered to one project, or reached by its old address: that project's count, to its timeline.
    for (const hash of ["#/inbox?project=acme/widgets", "#/p/acme/widgets/inbox"]) {
      expect(inboxStopped(overview, parseRoute(hash))).toEqual({ count: 1, href: expect.stringMatching(/\/timeline$/) });
    }
    expect(inboxStopped(null, parseRoute("#/inbox"))).toBeNull();
  });

  it("finds the last merge across projects or in one", () => {
    const recent = [
      { kind: "merged" as const, issue: "1", title: "a", pr: 1, run: null, at: 5, page: "done", project: "acme/widgets" },
      { kind: "merged" as const, issue: "2", title: "b", pr: 2, run: null, at: 9, page: "done", project: "acme/gadgets" },
    ];
    const overview = { pipeline: { recent } } as unknown as Parameters<typeof lastMerged>[0];
    expect(lastMerged(overview, null, null)?.issue).toBe("2");
    expect(lastMerged(overview, "acme/widgets", null)?.issue).toBe("1");
  });
});

describe("the owner's own task, on no run", () => {
  const issue = { id: "120", title: "Rotate the staging keys", body: "Goal. New keys in staging.\n\nDone when. The deploy passes.", url: "https://example.com/acme/widgets/issues/120", labels: ["human task"] };
  const task = () => card("task", taskText(issue).question, { run_id: null, run: null, issue: "120", detail: taskText(issue).detail, choices: taskChoices(issue, { complete: true, unlabel: true }) });

  it("is the owner's to do, titled by the issue, with its description as the message and nothing to dismiss or type", () => {
    expect(inboxItem(task())).toMatchObject({
      verb: "DO",
      group: "tasks",
      title: "Rotate the staging keys",
      issue: { id: "120", url: "https://example.com/acme/widgets/issues/120" },
      what: "your own task",
      needs: "This one is yours: do it, then press Done. Not mine sends it back to the backlog.",
      message: "Goal. New keys in staging.\n\nDone when. The deploy passes.",
      dismiss: null,
      paused: false,
      takesText: false,
    });
    expect(inboxItem(card("task", taskText({ ...issue, body: "" }).question, { run_id: null, run: null, issue: "120", detail: taskText({ ...issue, body: "" }).detail })).message).toBeNull();
  });

  it("comes last, after what blocks an agent", () => {
    expect(inboxView([task(), ...every]).map((g) => g.group).at(-1)).toBe("tasks");
  });
});

describe("a stuck issue's card, on no run", () => {
  const stuck = () =>
    card("stuck", "#204 Fix the widget\nwaits for #331, which isn't queued. Queue #331 too, plan it first, or skip the wait?", {
      run_id: null,
      run: null,
      issue: "204",
      detail: "https://example.com/acme/widgets/issues/204\n\n#331 Add the gadget\nhttps://example.com/acme/widgets/issues/331",
      choices: [{ label: "queue #331 too" }, { label: "plan it first" }, { label: "skip the wait" }],
    });

  it("the one card on unqueued blockers, on no issue, is titled by what is missing and says who waits", () => {
    const item = inboxItem(
      card("stuck", "Waiting on #331, which isn't queued\n#204 and #205 wait for it. Queue it too, plan it first, or skip the wait?", {
        run_id: null,
        run: null,
        issue: null,
        detail: "#331 Add the gadget\nhttps://example.com/acme/widgets/issues/331\nholds up:\n- #204 Fix the widget\n- #205 Paint the widget",
        choices: [{ label: "queue #331 too" }, { label: "plan it first" }, { label: "skip the wait" }],
      }),
    );
    expect(item).toMatchObject({
      verb: "DECIDE",
      group: "decisions",
      title: "Waiting on #331, which isn't queued",
      issue: null,
      what: "#204 and #205 wait for it",
      needs: "Queue #331 too, plan it first, or skip the wait: nothing there moves until you do.",
      message: "#331 Add the gadget\nhttps://example.com/acme/widgets/issues/331\nholds up:\n- #204 Fix the widget\n- #205 Paint the widget",
    });
  });

  it("the red base's card says its pull requests go on by themselves, its one choice only asking sooner", () => {
    const text = baseCardText("main", ["test"], [{ pr: 41, title: "Add a health endpoint" }, { pr: 44, title: "Paint the widget" }], "https://example.com/acme/widgets/commit/1f3a9c0");
    const item = inboxItem(card("stuck", text.question, { run_id: null, run: null, issue: null, detail: text.detail, choices: [{ label: RERUN_HELD }] }));
    expect(item).toMatchObject({
      verb: "DECIDE",
      group: "decisions",
      title: "main is red on test",
      what: "pull requests #41, #44 wait for main to be green on test",
      needs: "Run their checks again now, or leave it: they go on by themselves once the base is green.",
      dismiss: "dismiss: leave it waiting",
    });
    expect(item.needs).not.toContain("until you do");
  });

  it("is a decision titled by the issue, with its address, what it waits for and the choices as what it needs", () => {
    const item = inboxItem(stuck());
    expect(item).toMatchObject({
      verb: "DECIDE",
      group: "decisions",
      title: "Fix the widget",
      issue: { id: "204", url: "https://example.com/acme/widgets/issues/204" },
      what: "waits for #331, which isn't queued",
      needs: "Queue #331 too, plan it first, or skip the wait: nothing moves #204 until you do.",
      message: "#331 Add the gadget\nhttps://example.com/acme/widgets/issues/331",
      dismiss: "dismiss: leave it waiting",
      paused: false,
      takesText: false,
      prUrl: null,
    });
    expect(inboxView([stuck()]).map((g) => g.group)).toEqual(["decisions"]);
  });

  it("renders without a run: the issue's link, the choices and what it waits for", () => {
    const html = renderToStaticMarkup(h(ItemDetail, { item: inboxItem(stuck()), merge: undefined, roleIndex: () => 0, onBack: noop, onError: noop, mergeArmed: false, setMergeArmed: noop, choiceArmed: null, setChoiceArmed: noop }));
    expect(html).toContain('href="https://example.com/acme/widgets/issues/204"');
    expect(html).toContain("issue #204");
    for (const label of ["queue #331 too", "plan it first", "skip the wait", "what it waits for", "#331 Add the gadget"]) expect(html).toContain(label);
    expect(html).not.toContain("open run");
  });
});

describe("an idle card's line", () => {
  const idle = (question: string, detail: string | null, role = "ci-fixer") => inboxItem(card("idle", question, { detail, run: run({ role, status: "idle" }) }));

  it("names what the agent asks the owner to run, not only that it waits", () => {
    const item = idle("the migration cannot run from my sandbox", "The fix is pushed.\nPlease run the migration in docs/DEPLOY.md by hand; the checks should turn green.");
    expect(item.needs).toBe("The ci-fixer stopped and asks you: Please run the migration in docs/DEPLOY.md by hand; the checks should turn green. Then reply to set it going again.");
  });

  it("names an imperative or a question to the owner", () => {
    expect(ownerAsk("Pushed the fix.\nRun `pnpm db:migrate` by hand, then tell me when it is done.")).toBe("Run `pnpm db:migrate` by hand, then tell me when it is done.");
    expect(ownerAsk("Should I drop the old column?")).toBe("Should I drop the old column?");
    expect(ownerAsk("You need to approve the schema change first.")).toBe("You need to approve the schema change first.");
    expect(ownerAsk("Merge it once the checks are green.")).toBe("Merge it once the checks are green.");
    expect(ownerAsk("Can you restart the staging worker?")).toBe("Can you restart the staging worker?");
  });

  it("keeps the generic line for statements that ask the owner nothing", () => {
    const generic = "The ci-fixer stopped and waits for you: reply to set it going again.";
    for (const text of [
      "Checked the logs.",
      "Tried to run the migration but the sandbox refused it.",
      "I couldn't parse the API reply from the registry.",
      "The logs tell me nothing about the failure.",
      "⏺ I'll run the tests again now.",
      "I will run the build, then apply the patch.",
      "Waiting for the checks to finish.",
      "Run 4812 failed on the lint step.",
      "Deploy failed on staging because the token expired.",
      "Merge conflicts are resolved in src/a.ts.",
      "Restart loop fixed by the new backoff.",
      "Allow list now includes example.com.",
    ]) {
      expect(ownerAsk(text), text).toBeNull();
      expect(idle("the agent stopped without saying it is done", text).needs, text).toBe(generic);
    }
  });

  it("never takes the owner's own words on a screen capture as the agent's ask", () => {
    const screen = "⏺ Pushed.\n\n> please run the tests again\n\n⏺ Done, tests are green.\n\n> \n? for shortcuts";
    expect(ownerAsk(screen)).toBeNull();
    expect(ownerAsk("NOTE FROM THE OWNER: please run the lint before you push")).toBeNull();
    expect(ownerAsk("❯ please run the tests again", "› could you restart it")).toBeNull();
    expect(idle("the session is waiting for input", screen).needs).toBe("The ci-fixer stopped and waits for you: reply to set it going again.");
    expect(ownerAsk(`${screen}\n⏺ Please run the migration by hand.`)).toBe("Please run the migration by hand.");
  });

  it("reads past a screen marker to the ask", () => {
    expect(ownerAsk("⏺ Please run the migration by hand.")).toBe("Please run the migration by hand.");
  });

  it("keeps the ask in the built-in triage prompt, after the example it follows", () => {
    const prompt = readFileSync(join(import.meta.dirname, "..", "roles", "triage.md"), "utf8");
    const rule = prompt.indexOf("When the agent's text asks the owner to run something by hand");
    expect(rule).toBeGreaterThan(prompt.indexOf("weekly-review endpoint is built"));
    expect(prompt.slice(rule, rule + 400)).toContain("names that ask");
  });
});
