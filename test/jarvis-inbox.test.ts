import { describe, expect, it } from "vitest";
import { Confirmations, runTool, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { grantChoices } from "../src/core/grants.ts";
import { MERGE_QUEUED, type Card, type Run } from "../src/core/types.ts";

const run = (over: Partial<Run> = {}): Run =>
  ({ id: "r1", project: "acme/widgets", issue: "42", title: "Fix the widget", url: "https://example.com/acme/widgets/issues/42", role: "builder", status: "waiting", workdir: "/tmp/wt/acme-widgets-42", pr: null, ...over }) as Run;

const card = (over: Partial<Card> & { run?: Run | null } = {}): Card & { run: Run | null } => ({
  id: 7,
  project: "acme/widgets",
  run_id: "r1",
  issue: null,
  ts: 1_000,
  kind: "ask",
  question: "Which API should the widget call?",
  detail: "The old one is documented at https://example.com/docs, the new one is not.",
  choices: [{ label: "the old API" }, { label: "the new API" }],
  recommended: 0,
  status: "open",
  answer: null,
  answered_at: null,
  triage: null,
  before: null,
  run: run(),
  ...over,
});

/** A board answering from fixtures; every request recorded. */
function board(cards: Array<Card & { run: Run | null }>, projects = ["acme/widgets", "acme/gadgets"], snoozed: Array<Card & { run: Run | null }> = [], note = "") {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      calls.push({ method, path, body });
      if (path === "/api/inbox") return { cards, snoozed } as T;
      if (path.endsWith("/notes") && method === "GET") return { notes: note } as T;
      if (path.endsWith("/notes")) return { notes: "", sent: 2, skipped: 1 } as T;
      return { ok: true } as T;
    },
    projects: () => projects,
    now: () => 1_000,
  };
  return { ctx, calls, posts: () => calls.filter((c) => c.method === "POST") };
}

const tokenOf = (s: string) => s.match(/confirm "([0-9a-f]+)"/)![1]!;

describe("Jarvis's inbox tools", () => {
  it("lists the open cards in the inbox's order, with ids, issues, verbs and numbered choices, capped", async () => {
    const merge = card({ id: 8, kind: "report", ts: 5_000, question: "PR #108 is ready, reviewed, nothing must change", choices: [], run: run({ id: "r2", issue: "43", pr: 108, status: "done" }) });
    const many = Array.from({ length: 12 }, (_, i) => card({ id: 100 + i, project: "acme/gadgets", ts: i, run: run({ project: "acme/gadgets", issue: String(200 + i) }) }));
    const { ctx } = board([merge, card(), ...many]);
    const out = (await runTool("list_cards", {}, ctx, new Confirmations())).text;
    expect(out).toMatch(/^14 cards wait for the owner\./);
    // Agents waiting on the owner come before the pull requests to merge.
    expect(out.indexOf("Card 7, widgets, issue 42, ANSWER, agent paused")).toBeGreaterThan(0);
    expect(out).toContain("Choices: 1 the old API (recommended), 2 the new API.");
    expect(out).toContain("And 4 more.");
    expect(out).not.toContain("Card 8,");
    expect(out).not.toMatch(/https?:/);
  });

  it("lists one project's cards, and says when nothing waits", async () => {
    const { ctx } = board([card()]);
    expect((await runTool("list_cards", { project: "gadgets" }, ctx, new Confirmations())).text).toBe("Nothing waits for the owner on gadgets.");
    expect((await runTool("list_cards", { project: "nope" }, ctx, new Confirmations())).text).toMatch(/^No project "nope"/);
  });

  it("reads one card in full: the rewrite, the agent's note, choices, paused, no addresses", async () => {
    const triaged = card({ triage: "question", question: "Pick the API the widget calls: the old one is documented.", before: { question: "Which API should the widget call?", detail: null, choices: [] } });
    const { ctx } = board([triaged]);
    const out = (await runTool("read_card", { card: "7" }, ctx, new Confirmations())).text;
    expect(out).toContain('Card 7, widgets, issue 42 "Fix the widget", ANSWER.');
    expect(out).toContain("The agent is paused until the owner answers.");
    expect(out).toContain("Needs: Pick the API the widget calls");
    expect(out).toContain("The agent's own note: Which API should the widget call?");
    expect(out).toContain("1 the old API (recommended)");
    expect(out).not.toMatch(/https?:/);
    expect((await runTool("read_card", { card: "99" }, ctx, new Confirmations())).text).toMatch(/no open card 99/);
  });

  it("answers by choice only after the yes, through the inbox's endpoint", async () => {
    const { ctx, posts } = board([card()]);
    const c = new Confirmations();
    const asked = await runTool("answer_card", { card: "7", choice: 1 }, ctx, c);
    expect(asked.text).toContain('"Answer widgets\'s builder on 42 with "the old API"?"');
    expect(posts()).toEqual([]);
    const done = await runTool("answer_card", { card: "7", choice: 1, confirm: tokenOf(asked.text) }, ctx, c);
    expect(done.acted).toBe(true);
    expect(posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/cards/7/answer", body: { option: 0 } }]);
  });

  it("answers in the owner's words where the card takes them", async () => {
    const { ctx, posts } = board([card()]);
    const c = new Confirmations();
    const asked = await runTool("answer_card", { card: "7", text: "use the old API, it is stable" }, ctx, c);
    expect(asked.text).toContain('with "use the old API, it is stable"?');
    await runTool("answer_card", { card: "7", text: "use the old API, it is stable", confirm: tokenOf(asked.text) }, ctx, c);
    expect(posts()[0]!.body).toEqual({ text: "use the old API, it is stable" });
  });

  it("refuses a merge, the owner's own session, words on a permission, a choice out of range, and a missing card, sending nothing", async () => {
    const merge = card({ id: 8, kind: "report", question: "PR #108 is ready, reviewed, nothing must change", choices: [], run: run({ pr: 108, status: "done" }) });
    const permission = card({ id: 9, kind: "permission", question: "allow: rm -rf node_modules", choices: [{ label: "Yes" }, { label: "No" }] });
    const secret = card({ id: 10, kind: "blocked", question: "the payment test needs Stripe's test key", choices: grantChoices(["STRIPE_API_KEY"]) });
    const { ctx, posts } = board([card(), merge, permission, secret]);
    const c = new Confirmations();
    expect((await runTool("answer_card", { card: "8", choice: 1 }, ctx, c)).text).toMatch(/merging is a separate step/);
    expect((await runTool("answer_card", { card: "10", choice: 2 }, ctx, c)).text).toMatch(/pressed in the inbox, on this machine/);
    expect((await runTool("answer_card", { card: "9", text: "sure" }, ctx, c)).text).toMatch(/allow or deny is the choice/);
    expect((await runTool("answer_card", { card: "7", choice: 3 }, ctx, c)).text).toMatch(/choices 1 to 2/);
    expect((await runTool("answer_card", { card: "7" }, ctx, c)).text).toMatch(/Say which choice/);
    expect((await runTool("answer_card", { card: "12", choice: 1 }, ctx, c)).text).toMatch(/no open card 12/);
    expect(posts()).toEqual([]);
  });

  it("snoozes a card after the yes", async () => {
    const { ctx, posts } = board([card()]);
    const c = new Confirmations();
    const asked = await runTool("snooze_card", { card: "7" }, ctx, c);
    expect(asked.text).toContain("Snooze the card from widgets's builder on 42 for four hours?");
    expect(posts()).toEqual([]);
    await runTool("snooze_card", { card: "7", confirm: tokenOf(asked.text) }, ctx, c);
    expect(posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/cards/7/snooze", body: {} }]);
  });

  it("sets and clears the note to every agent after the yes, quoting it", async () => {
    const { ctx, posts } = board([]);
    const c = new Confirmations();
    const asked = await runTool("note_to_agents", { project: "widgets", text: "Do not touch the billing module today." }, ctx, c);
    expect(asked.text).toContain('Tell every agent on widgets: "Do not touch the billing module today."?');
    expect(posts()).toEqual([]);
    const done = await runTool("note_to_agents", { project: "widgets", text: "Do not touch the billing module today.", confirm: tokenOf(asked.text) }, ctx, c);
    expect(done.text).toContain("2 live sessions got it; 1 waiting on a prompt");
    expect(posts()[0]).toEqual({ method: "POST", path: "/api/p/acme%2Fwidgets/notes", body: { text: "Do not touch the billing module today." } });

    const clear = await runTool("clear_note", { project: "acme/widgets" }, ctx, c);
    expect(clear.text).toContain("Clear the note to every agent on widgets?");
    await runTool("clear_note", { project: "acme/widgets", confirm: tokenOf(clear.text) }, ctx, c);
    expect(posts()[1]).toEqual({ method: "POST", path: "/api/p/acme%2Fwidgets/notes", body: { clear: true } });

    expect((await runTool("note_to_agents", { project: "widgets", text: " " }, ctx, c)).text).toMatch(/note is empty/);
    expect((await runTool("clear_note", { project: "nope" }, ctx, c)).text).toMatch(/No project "nope"/);
  });

  it("reaches a snoozed card: counted in the list, read, answered and dismissed", async () => {
    const asleep = card({ id: 9, snoozed_until: 5_000, question: "Ship the beta flag?", run: run({ id: "r9", issue: "44" }) });
    const { ctx, posts } = board([card()], undefined, [asleep]);
    const list = (await runTool("list_cards", {}, ctx, new Confirmations())).text;
    expect(list).toContain("1 snoozed: card 9");
    const read = (await runTool("read_card", { card: "9" }, ctx, new Confirmations())).text;
    expect(read).toContain("Snoozed: it comes back on its own later.");
    expect(read).toContain("Card 9, widgets, issue 44");
    const c = new Confirmations();
    const asked = await runTool("answer_card", { card: "9", choice: 2 }, ctx, c);
    await runTool("answer_card", { card: "9", choice: 2, confirm: tokenOf(asked.text) }, ctx, c);
    expect(posts()[0]).toEqual({ method: "POST", path: "/api/p/acme%2Fwidgets/cards/9/answer", body: { option: 1 } });
    expect((await runTool("snooze_card", { card: "9" }, ctx, c)).text).toMatch(/snoozed already/);
    const { ctx: empty } = board([], undefined, [asleep]);
    expect((await runTool("list_cards", {}, empty, c)).text).toBe("Nothing waits for the owner. 1 snoozed: card 9; read_card reads one.");
  });

  it("says a merge the owner queued is no question: counted apart from the snoozed, read as merging once green", async () => {
    const queued = card({ id: 10, kind: "report", snoozed_until: MERGE_QUEUED, question: "PR #108 is ready, reviewed, nothing must change", choices: [], run: run({ id: "r2", issue: "43", pr: 108, status: "done" }) });
    const { ctx } = board([], undefined, [queued]);
    expect((await runTool("list_cards", {}, ctx, new Confirmations())).text).toBe("Nothing waits for the owner. 1 merge queued by the owner, merging once green.");
    expect((await runTool("read_card", { card: "10" }, ctx, new Confirmations())).text).toContain("Queued: the owner clicked merge, it merges once green");
  });

  it("dismisses a card after the yes, through the inbox's own dismiss", async () => {
    const { ctx, posts } = board([card()]);
    const c = new Confirmations();
    const asked = await runTool("dismiss_card", { card: "7" }, ctx, c);
    expect(asked.text).toContain("Dismiss the card from widgets's builder on 42 without answering it?");
    expect(posts()).toEqual([]);
    const done = await runTool("dismiss_card", { card: "7", confirm: tokenOf(asked.text) }, ctx, c);
    expect(done.acted).toBe(true);
    expect(posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/cards/7/dismiss", body: {} }]);
    expect((await runTool("dismiss_card", { card: "70" }, ctx, c)).text).toMatch(/no open card 70/);
  });

  it("reads the note to every agent, or says there is none", async () => {
    const { ctx, calls } = board([], undefined, [], "Do not touch the billing module today.");
    const said = (await runTool("read_notes", { project: "widgets" }, ctx, new Confirmations())).text;
    expect(said).toBe('The note to every agent on widgets: "Do not touch the billing module today."');
    expect(calls.at(-1)).toEqual({ method: "GET", path: "/api/p/acme%2Fwidgets/notes", body: undefined });
    const { ctx: none } = board([]);
    expect((await runTool("read_notes", { project: "acme/gadgets" }, none, new Confirmations())).text).toBe("There is no note to the agents on gadgets.");
  });
});
