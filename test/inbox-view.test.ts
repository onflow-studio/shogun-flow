import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MERGE_QUEUED, HELD, type Card, type Run } from "../src/core/types.ts";
import { inboxItem } from "../src/inbox.ts";
import type { BoardCard, Overview } from "../src/web/api.ts";
import { InboxView } from "../src/web/InboxView.tsx";
import { agentText, askOf, inSections, isHumanTask, KIND_LABELS, kindLabel, matches, sentences, shortAge, shownLabels, sourceName, writer } from "../src/web/inboxView.ts";
import type { BoardViewProps } from "../src/web/Shell.tsx";

const NOW = Date.UTC(2026, 9, 9, 12);
const run = (over: Partial<Run> = {}): Run => ({
  id: "r1", project: "acme/widgets", issue: "52", title: "Add a health endpoint", url: "https://github.com/acme/widgets/issues/52", role: "builder", role_version: "v1", agent: "claude", status: "waiting", stage: null, pr: null,
  branch: "shogun/52", workdir: "/tmp/widgets/.shogun/worktrees/issue-52", session: "s1", session_id: null, resumes: 0, resumed_at: null, last_message: null, outcome: null, started_at: NOW - 600_000, ended_at: null,
  last_event_at: NOW, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null, ...over,
});
let id = 0;
const card = (kind: Card["kind"], question: string, over: Partial<BoardCard> = {}): BoardCard => ({ id: ++id, project: "acme/widgets", run_id: "r1", issue: null, ts: NOW - id * 60_000, kind, question, detail: null, choices: [], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, run: run(), ...over });

describe("the inbox's words", () => {
  it("names every verb in plain words, and a task for a person as the owner's own", () => {
    expect(Object.values(KIND_LABELS)).toEqual(["Answer", "Allow", "Decide", "Merge", "Retry", "Unblock", "Proposal", "Your task"]);
    expect(kindLabel("DO")).toBe("Your task");
    expect(kindLabel("ANSWER", ["ready"])).toBe("Answer");
    expect(kindLabel("ANSWER", ["Human task", "area: infra"])).toBe("Your task");
    expect(isHumanTask(undefined)).toBe(false);
    expect(shownLabels(["human task", "shogun:working", "area: infra"])).toEqual(["human task", "area: infra"]);
  });

  it("says ages short, and the tracker by its address", () => {
    expect(shortAge(20_000)).toBe("now");
    expect(shortAge(5 * 60_000)).toBe("5 min");
    expect(shortAge(2 * 3_600_000 + 5)).toBe("2 h");
    expect(shortAge(26 * 3_600_000)).toBe("1 d");
    expect(sourceName("https://linear.app/acme/issue/ENG-4")).toBe("Linear");
    expect(sourceName("https://github.com/acme/widgets/issues/4")).toBe("GitHub");
  });

  it("keeps the first sentences, never cutting a version or a path", () => {
    expect(sentences("Pick a port. The service uses 8080. Metrics too.")).toEqual({ text: "Pick a port. The service uses 8080.", cut: true });
    expect(sentences("Bump pkg to 1.2.3 in src/a.ts please.").cut).toBe(false);
  });

  it("splits an issue's description at its section words", () => {
    expect(inSections("Owner-only (billing). The bill. Goal. Cut it. Done when. It is cut.")).toBe("**Owner-only (billing).** The bill.\n\n**Goal.** Cut it.\n\n**Done when.** It is cut.");
  });
});

describe("what the open item says", () => {
  it("takes triage's rewrite as what the work is for and the ask, and the agent's own words as what it wrote", () => {
    const c = card("ask", "Learners get a health check page.\nPick the port it listens on.", { triage: "question", before: { question: "Which port? 8080 is taken by metrics.", detail: null, choices: [] }, choices: [{ label: "3000" }] });
    const item = inboxItem(c);
    const ask = askOf(item, "What. A health endpoint.");
    expect(ask).toEqual({ purpose: "Learners get a health check page.", ask: "Pick the port it listens on.", cut: false });
    expect(agentText(item, ask)).toBe("Which port? 8080 is taken by metrics.");
  });

  it("asks an agent's question itself, the issue's description saying what it is for", () => {
    const item = inboxItem(card("ask", "Which port should it listen on? The service already uses 8080. Metrics live there too."));
    const ask = askOf(item, "What. Add a health endpoint for the load balancer. It answers 200.");
    expect(ask.purpose).toBe("Add a health endpoint for the load balancer.");
    expect(ask.ask).toBe("Which port should it listen on? The service already uses 8080.");
    // The box cut the question short: the whole of it is what the builder wrote.
    expect(agentText(item, ask)).toContain("Metrics live there too.");
  });

  it("reads a card on no run after the line naming its issue", () => {
    const item = inboxItem(card("ask", "#120 Rotate the staging keys\nMark it done when it is.", { run: null, run_id: null, issue: "120" }));
    expect(item.title).toBe("Rotate the staging keys");
    expect(askOf(item, null).ask).toBe("Mark it done when it is.");
    expect(writer(item)).toBe("agent");
  });

  it("says what a merge needs, and shows the report whole", () => {
    const item = inboxItem(card("report", "PR #218 https://github.com/acme/widgets/pull/218 is ready, reviewed, nothing must change; not merged on its own: it changes the agents' own setup: CLAUDE.md", { detail: "https://github.com/acme/widgets/pull/218\n\nAll **done**.", run: run({ status: "done", ended_at: NOW, pr: 218 }) }));
    const ask = askOf(item, null);
    expect(ask.ask).toBe("Merge it. Auto-merge held it because it changes CLAUDE.md.");
    expect(agentText(item, ask)).toBe("All **done**.");
  });

  it("finds an item by its reference, its title and its text", () => {
    const item = inboxItem(card("blocked", "the tests fail", { detail: "The flaky widget test times out." }));
    expect(matches(item, "")).toBe(true);
    expect(matches(item, "#52")).toBe(true);
    expect(matches(item, "52")).toBe(true);
    expect(matches(item, "health endpoint")).toBe(true);
    expect(matches(item, "flaky")).toBe(true);
    expect(matches(item, "gadgets")).toBe(false);
  });
});

const props = (cards: BoardCard[], over: Partial<BoardViewProps> = {}): BoardViewProps => ({
  project: null,
  projects: ["acme/widgets", "acme/gadgets"],
  overview: { cards: cards.filter((c) => !c.snoozed_until), snoozed: cards.filter((c) => c.snoozed_until) } as unknown as Overview,
  state: null,
  id: null,
  search: { query: "", onQuery: () => {}, project: null },
  tick: 0,
  roleIndex: () => 0,
  onError: () => {},
  ...over,
});

describe("the Inbox view", () => {
  const ask = card("ask", "Which port should it listen on?", { choices: [{ label: "3000" }, { label: "8081" }], recommended: 1 });
  const report = card("report", "PR #218 https://github.com/acme/widgets/pull/218 is ready, reviewed, nothing must change", { project: "acme/gadgets", detail: "https://github.com/acme/gadgets/pull/218\n\nThe endpoint answers 200. It follows #51.", run: run({ id: "r2", project: "acme/gadgets", issue: "60", title: "Log the slow queries", status: "done", ended_at: NOW, pr: 218 }) });
  const queued = card("report", "PR #300 https://github.com/acme/widgets/pull/300 is ready, reviewed, nothing must change", { snoozed_until: MERGE_QUEUED, run: run({ id: "r3", issue: "61", title: "Sort by last change", pr: 300 }) });
  const checking = card("report", "PR #301 https://github.com/acme/widgets/pull/301 is ready, reviewed, nothing must change", { snoozed_until: HELD, run: run({ id: "r4", issue: "62", title: "Cache the catalogue", pr: 301 }) });

  it("lists each card by its kind, the issue's title, the project and the reference, with the folds at the foot", () => {
    const html = renderToStaticMarkup(h(InboxView, props([ask, report, queued, checking])));
    expect(html).toContain("Answer");
    expect(html).toContain("Merge");
    expect(html).toContain("Add a health endpoint");
    expect(html).toContain("Log the slow queries");
    expect(html).toContain("gadgets");
    expect(html).toContain('data-issue="acme/widgets|52"');
    expect(html).toMatch(/Checking <b>1<\/b>/);
    expect(html).toMatch(/Queued <b>1<\/b>/);
    // The first item is open: its ask in the box, the recommended choice as the primary button.
    expect(html).toContain("Which port should it listen on?");
    expect(html).toMatch(/<button[^>]*class="ix-b1"[^>]*>8081<\/button>/);
    expect(html).toMatch(/<button[^>]*class="ix-b2"[^>]*>3000<\/button>/);
    expect(html).toContain("Snooze 4 h");
  });

  it("opens the card the address names, with what the agent wrote in full", () => {
    const html = renderToStaticMarkup(h(InboxView, props([ask, report], { id: String(report.id) })));
    expect(html).toContain(`data-open-card="${report.id}"`);
    expect(html).toContain("What the builder wrote");
    expect(html).toContain("The endpoint answers 200.");
    // A reference inside the text is hoverable, in its project.
    expect(html).toContain('data-issue="acme/gadgets|51"');
    expect(html).toContain("PR #218 ↗");
  });

  it("filters by the project picked and by the search, and says when nothing needs the owner", () => {
    const one = renderToStaticMarkup(h(InboxView, props([ask, report], { project: "acme/gadgets" })));
    expect(one).not.toContain("Add a health endpoint");
    expect(one).toContain("Log the slow queries");
    const searched = renderToStaticMarkup(h(InboxView, props([ask, report], { search: { query: "slow", onQuery: () => {}, project: null } })));
    expect(searched).not.toContain("Add a health endpoint");
    const none = renderToStaticMarkup(h(InboxView, props([ask], { search: { query: "nothing like it", onQuery: () => {}, project: null } })));
    expect(none).toContain("Nothing matches");
    expect(renderToStaticMarkup(h(InboxView, props([])))).toContain("Nothing needs you.");
  });
});
