import { describe, expect, it } from "vitest";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { screenLines, withoutPrompt } from "../src/jarvis-tools/runs.ts";
import type { Card, Run } from "../src/core/types.ts";

const run = (over: Partial<Run> = {}): Run =>
  ({
    id: "r2",
    project: "acme/widgets",
    issue: "42",
    title: "Fix the widget",
    role: "builder",
    status: "working",
    stage: null,
    pr: null,
    started_at: 0,
    ended_at: null,
    outcome: null,
    merged_at: null,
    session: "s",
    ...over,
  }) as Run;

const card = (over: Partial<Card> = {}): Card => ({ id: 7, run_id: "r2", issue: null, kind: "ask", question: "Which way?", status: "open", choices: [], ...over }) as Card;

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

/** A board answering from memory, recording every request. */
function board(opts: { runs?: Run[]; cards?: Record<string, Card[]>; screen?: string; post?: (path: string, body: unknown) => unknown } = {}) {
  const sent: Sent[] = [];
  const runs = opts.runs ?? [run()];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      sent.push({ method, path, ...(body !== undefined ? { body } : {}) });
      if (method === "GET" && /\/issues\/[^/]+\/runs$/.test(path)) return { runs: runs.map((r) => ({ ...r, ending: r.ended_at == null ? null : "stopped" })) } as T;
      const m = path.match(/\/runs\/([^/?]+)(\?bare=1)?$/);
      if (method === "GET" && m) {
        const r = runs.find((x) => x.id === m[1]);
        if (!r) throw new Error("no such run");
        return { run: r, events: [], cards: opts.cards?.[r.id] ?? [], screen: opts.screen ?? "", attach: "tmux attach -t secret-session" } as T;
      }
      if (method === "POST") return (opts.post ?? (() => ({ ok: true })))(path, body) as T;
      throw new Error(`unexpected ${method} ${path}`);
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => 1_000,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method === "POST") };
}

const tokenOf = (t: string) => t.match(/confirm "([0-9a-f]+)"/)![1]!;
const questionOf = (t: string) => t.match(/exactly this and wait: "(.*)" If they say yes/s)![1]!;

/** Asks, then confirms with the token; returns both answers. */
async function askAndDo(name: string, args: Record<string, unknown>, ctx: ToolCtx) {
  const c = new Confirmations();
  const asked = await runTool(name, args, ctx, c);
  const done = await runTool(name, { ...args, confirm: tokenOf(asked.text) }, ctx, c);
  return { asked, done };
}

describe("Jarvis's run tools", () => {
  it("are on the tool list", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(["tell_agent", "stop_run", "start_run", "read_screen", "look_now", "set_dispatch"]));
  });

  it("finds the live run on an issue by its end, not by its outcome", async () => {
    // The live one has no outcome; the ended one has none either: only ended_at tells them apart.
    const b = board({ runs: [run({ id: "r1", status: "stopped", ended_at: 500 }), run({ id: "r2" })] });
    const r = await runTool("stop_run", { project: "widgets", issue: "#42" }, b.ctx, new Confirmations());
    expect(questionOf(r.text)).toContain('Stop the builder on widgets issue 42, "Fix the widget"?');
    expect(b.sent.map((s) => s.path)).toEqual(["/api/p/acme%2Fwidgets/issues/42/runs", "/api/p/acme%2Fwidgets/runs/r2"]);
  });

  it("refuses an issue whose runs all ended, and an ended run by id, sending nothing", async () => {
    const b = board({ runs: [run({ id: "r1", status: "done", ended_at: 500, outcome: null })] });
    expect((await runTool("tell_agent", { project: "widgets", issue: "42", text: "go on" }, b.ctx, new Confirmations())).text).toContain("No run is at work on issue 42");
    expect((await runTool("stop_run", { project: "widgets", run: "r1" }, b.ctx, new Confirmations())).text).toContain("has ended");
    expect(b.posts()).toEqual([]);
  });

  it("tells one live agent the owner's words after the yes, framed as the owner's note", async () => {
    const b = board();
    const { asked, done } = await askAndDo("tell_agent", { project: "widgets", issue: "42", text: "use the existing helper" }, b.ctx);
    expect(questionOf(asked.text)).toBe('Tell the builder on widgets issue 42, "Fix the widget": "use the existing helper"? It is typed into that session now.');
    expect(done.acted).toBe(true);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/runs/r2/reply", body: { text: "NOTE FROM THE OWNER: use the existing helper" } }]);
  });

  it("sends nothing before the yes", async () => {
    const b = board();
    for (const [name, args] of [
      ["tell_agent", { project: "widgets", issue: "42", text: "hi" }],
      ["stop_run", { project: "widgets", issue: "42" }],
      ["start_run", { project: "widgets", issue: "43" }],
      ["look_now", { project: "widgets" }],
      ["set_dispatch", { project: "widgets", live: true }],
    ] as const) {
      const r = await runTool(name, args, b.ctx, new Confirmations());
      expect(r.acted).toBe(false);
    }
    expect(b.posts()).toEqual([]);
  });

  it("never types into a session held on a prompt or a permission", async () => {
    for (const b of [board({ runs: [run({ status: "waiting" })] }), board({ cards: { r2: [card({ kind: "permission", question: "allow: Bash: rm -rf x" })] } }), board({ cards: { r2: [card({ kind: "screen" })] } })]) {
      const r = await runTool("tell_agent", { project: "widgets", issue: "42", text: "yes" }, b.ctx, new Confirmations());
      expect(r.text).toContain("answer_card");
      expect(r.text).not.toContain("rm -rf");
      expect(b.posts()).toEqual([]);
    }
  });

  it("checks the prompt again at the yes", async () => {
    const cards: Record<string, Card[]> = {};
    const b = board({ cards });
    const c = new Confirmations();
    const asked = await runTool("tell_agent", { project: "widgets", issue: "42", text: "go" }, b.ctx, c);
    cards.r2 = [card({ kind: "permission" })];
    const r = await runTool("tell_agent", { project: "widgets", issue: "42", text: "go", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(r.acted).toBe(false);
    expect(b.posts()).toEqual([]);
  });

  it("stops a run through the run panel's endpoint and says what happens", async () => {
    const b = board({ runs: [run({ pr: 51 })], cards: { r2: [card()] } });
    const { asked, done } = await askAndDo("stop_run", { project: "widgets", issue: "42" }, b.ctx);
    expect(questionOf(asked.text)).toBe('Stop the builder on widgets issue 42, "Fix the widget"? Its session ends and its branch is kept, pull request 51 stays open; issue 42 is taken off the queue and its open card closes.');
    expect(done.text).toContain("Stopped the builder");
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/runs/r2/stop" }]);
  });

  it("starts a run on an issue with none live", async () => {
    const b = board({ runs: [], post: () => ({ run: run({ id: "r9", issue: "43" }) }) });
    const { asked, done } = await askAndDo("start_run", { project: "widgets", issue: "43" }, b.ctx);
    expect(questionOf(asked.text)).toBe("Start a run on widgets issue 43? An agent starts on it now.");
    expect(done.text).toBe("Started the builder on widgets issue 43.");
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/runs", body: { issue: 43 } }]);
  });

  it("refuses to start beside a live run, and offers the card's retry over a fresh start", async () => {
    const live = board();
    expect((await runTool("start_run", { project: "widgets", issue: "42" }, live.ctx, new Confirmations())).text).toContain("already has a run");
    expect(live.posts()).toEqual([]);

    const failed = board({ runs: [run({ status: "failed", ended_at: 500 })], cards: { r2: [card({ kind: "failed" })] }, post: () => ({ run: run({ id: "r3" }) }) });
    const r = await runTool("start_run", { project: "widgets", issue: "42" }, failed.ctx, new Confirmations());
    expect(r.text).toContain('"retry" through answer_card');
    expect(failed.posts()).toEqual([]);

    const { asked, done } = await askAndDo("start_run", { project: "widgets", issue: "42", fresh: true }, failed.ctx);
    expect(questionOf(asked.text)).toContain("fresh, and the failed run's context is not kept");
    expect(done.acted).toBe(true);
    expect(failed.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/runs", body: { issue: 42 } }]);
  });

  it("reads a screen's last lines, clean, and never the attach command", async () => {
    const screen = ["", "\x1b[32mRunning tests\x1b[0m", ...Array.from({ length: 14 }, (_, i) => `line ${i}`), "╭────╮", "", "  "].join("\n");
    const b = board({ screen });
    const r = await runTool("read_screen", { project: "widgets", issue: "42" }, b.ctx, new Confirmations());
    expect(r.text.startsWith("Its screen shows:")).toBe(true);
    expect(r.text).toContain("line 13");
    expect(r.text).not.toContain("Running tests");
    expect(r.text).not.toContain("\x1b");
    expect(r.text).not.toContain("tmux");
    expect(screenLines(screen)).toHaveLength(12);
    expect(b.posts()).toEqual([]);
  });

  it("reads a screen without the lines that echo the session's prompt, its examples among them", async () => {
    const prompt = "You are the PRODUCT MANAGER.\n\n## How to end\n\nEnd with one line per proposal:\n\n```\nPROPOSE build #10: written up and small, and the goal needs it\nPROPOSE plan #11: the goal needs it, but it says nothing about when it is done\n```\n";
    const screen = ["  How to end", "  End with one line per proposal:", "  PROPOSE build #10: written up and small, and the goal needs it", "  PROPOSE plan #11: the goal needs it, but it says", "  nothing about when it is done", "⏺ Login expired · Please run /login", "  Not logged in · Run /login", "❯ "].join("\n");
    expect(screenLines(withoutPrompt(screen, prompt))).toEqual(["⏺ Login expired · Please run /login", "Not logged in · Run /login", "❯"]);
    expect(withoutPrompt(screen, null)).toBe(screen);
    const b = board({ screen });
    await runTool("read_screen", { project: "widgets", issue: "42" }, b.ctx, new Confirmations());
    expect(b.sent.some((s) => s.method === "GET" && s.path.endsWith("/runs/r2?bare=1"))).toBe(true);
  });

  it("looks now and says what the pass starts, or why nothing", async () => {
    const plan = { mode: "live", start: [{ id: "43", title: "Add a sprocket" }], planning: [], waiting: [], free: 1, held: null, at: 1, error: null };
    const b = board({ post: () => ({ plan, heartbeat: {} }) });
    const { asked, done } = await askAndDo("look_now", { project: "widgets" }, b.ctx);
    expect(questionOf(asked.text)).toContain("Look at widgets's tracker now?");
    expect(done.text).toBe('widgets starts issue 43, "Add a sprocket".');
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/dispatch" }]);

    const idle = board({ post: () => ({ plan: { ...plan, mode: "dry", start: [], waiting: [{ issue: { id: "44" }, reason: "waits for #41" }] } }) });
    expect((await askAndDo("look_now", { project: "widgets" }, idle.ctx)).done.text).toBe("widgets starts nothing: it is a dry run. Waiting: issue 44 waits for 41.");
  });

  it("turns dispatch live or dry through the mode switch, and reads its refusal out", async () => {
    const b = board({ post: (_p, body) => ({ mode: (body as { mode: string }).mode }) });
    const live = await askAndDo("set_dispatch", { project: "widgets", live: true }, b.ctx);
    expect(questionOf(live.asked.text)).toBe("Turn widgets live, so new work starts?");
    expect(live.done.text).toBe("widgets is live: new work starts.");
    const dry = await askAndDo("set_dispatch", { project: "widgets", live: false }, b.ctx);
    expect(questionOf(dry.asked.text)).toBe("Turn widgets to a dry run? Nothing new starts; runs at work go on.");
    expect(b.posts().map((p) => p.body)).toEqual([{ mode: "live" }, { mode: "dry" }]);

    const refused = board({
      post: () => {
        throw new Error("finish setup and press start first");
      },
    });
    const r = await askAndDo("set_dispatch", { project: "widgets", live: true }, refused.ctx);
    expect(r.done.acted).toBe(false);
    expect(r.done.text).toBe("It did not work: widgets was not turned live: finish setup and press start first");
  });

  it("names an unknown project", async () => {
    const b = board();
    expect((await runTool("look_now", { project: "sprockets" }, b.ctx, new Confirmations())).text).toContain('No project "sprockets"');
    expect(b.sent).toEqual([]);
  });
});
