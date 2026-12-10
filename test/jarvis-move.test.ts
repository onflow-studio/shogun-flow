import { describe, expect, it } from "vitest";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

const STUCK = {
  id: 7,
  project: "acme/widgets",
  kind: "stuck",
  issue: null,
  run_id: null,
  question: "Waiting on #41, which isn't queued\n#42 and #43 wait for it. Queue it too, plan it first, or skip the wait?",
  detail: "#41 Add the gadget\nhttps://github.com/acme/widgets/issues/41\nholds up:\n- #42 Fix the widget\n- #43 Paint the widget",
  choices: [{ label: "queue #41 too" }, { label: "plan it first" }, { label: "skip the wait" }, { label: "wait …" }],
};

/** A board answering from memory: reads answer at once, every write is recorded. */
function board(opts: { cards?: unknown[]; parks?: { issue: string }[] } = {}) {
  const sent: Sent[] = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      if (method === "GET" && path.startsWith("/api/jarvis/issue")) return { text: "#42: Fix the widget\nOpen." } as T;
      if (method === "GET" && path === "/api/inbox") return { cards: opts.cards ?? [], snoozed: [] } as T;
      if (method === "GET" && path.endsWith("/parks")) return { parks: opts.parks ?? [] } as T;
      sent.push({ method, path, body });
      return {} as T;
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => new Date(2026, 9, 14).getTime(),
  };
  return { sent, ctx };
}

/** The first call, then the yes: what was asked, and what was sent before and after it. */
async function confirmAndRun(name: string, args: Record<string, unknown>, b = board()) {
  const c = new Confirmations();
  const asked = await runTool(name, args, b.ctx, c);
  const before = [...b.sent];
  const token = asked.text.match(/confirm "([0-9a-f]+)"/)?.[1];
  const done = token ? await runTool(name, { ...args, confirm: token }, b.ctx, c) : null;
  return { asked, before, done, sent: b.sent };
}

describe("Jarvis moves work", () => {
  it("lists every move tool as acting", () => {
    for (const name of ["queue_issue", "park_issue", "unpark_issue", "skip_wait", "queue_blockers", "pull_next"]) expect(TOOLS.find((t) => t.name === name)?.acts).toBe(true);
  });

  it("queues an issue to build only after the yes, with its title read back", async () => {
    const r = await confirmAndRun("queue_issue", { project: "widgets", issue: "#42", as: "build" });
    expect(r.asked.text).toContain('"Queue widgets #42 "Fix the widget" to build?"');
    expect(r.before).toEqual([]);
    expect(r.done?.acted).toBe(true);
    expect(r.sent).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/issues/mark", body: { ready: ["42"] } }]);
  });

  it("queues to plan and takes off both queues through the same endpoint", async () => {
    expect((await confirmAndRun("queue_issue", { project: "acme/widgets", issue: "42", as: "plan" })).sent[0]!.body).toEqual({ plan: ["42"] });
    const off = await confirmAndRun("queue_issue", { project: "acme/widgets", issue: "42", as: "off" });
    expect(off.asked.text).toContain("Take widgets #42");
    expect(off.sent[0]!.body).toEqual({ off: ["42"] });
  });

  it("refuses an unknown project or a bad move before asking", async () => {
    const b = board();
    const r = await runTool("queue_issue", { project: "nope", issue: "42", as: "build" }, b.ctx, new Confirmations());
    expect(r.text).toMatch(/No project "nope".*acme\/widgets/);
    expect((await runTool("queue_issue", { project: "widgets", issue: "42", as: "ship" }, b.ctx, new Confirmations())).text).toMatch(/build, plan, off/);
    expect(b.sent).toEqual([]);
  });

  it("parks an issue on the owner's words, as the inbox's wait does", async () => {
    const r = await confirmAndRun("park_issue", { project: "widgets", issue: "42", until: "until 2026-10-20" });
    expect(r.asked.text).toContain('Park widgets #42 "Fix the widget" until 20 Oct?');
    expect(r.before).toEqual([]);
    expect(r.sent).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/park/42", body: { wait: "wait until 2026-10-20" } }]);
    expect((await confirmAndRun("park_issue", { project: "widgets", issue: "42", until: "for pkg@1.2.3" })).asked.text).toContain("pkg 1.2.3 on the registry");
    expect((await confirmAndRun("park_issue", { project: "widgets", issue: "42", until: "3 days" })).sent[0]!.body).toEqual({ wait: "wait 3 days" });
  });

  it("refuses words that are no wait, with the forms it takes, and sends nothing", async () => {
    const r = await confirmAndRun("park_issue", { project: "widgets", issue: "42", until: "a while" });
    expect(r.asked.text).toMatch(/cannot read "a while" as a wait.*until 2026-10-20.*pkg@1\.2\.3/);
    expect(r.done).toBeNull();
    expect(r.sent).toEqual([]);
  });

  it("unparks only a parked issue", async () => {
    const no = await confirmAndRun("unpark_issue", { project: "widgets", issue: "42" });
    expect(no.asked.text).toMatch(/not parked/);
    expect(no.sent).toEqual([]);
    const yes = await confirmAndRun("unpark_issue", { project: "widgets", issue: "42" }, board({ parks: [{ issue: "42" }] }));
    expect(yes.sent).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/park/42/unpark", body: {} }]);
  });

  it("skips a stuck issue's wait or queues its blockers through the stuck card's own choices", async () => {
    const skip = await confirmAndRun("skip_wait", { project: "widgets", issue: "42" }, board({ cards: [STUCK] }));
    expect(skip.asked.text).toContain("without waiting for #41?");
    expect(skip.before).toEqual([]);
    expect(skip.sent).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/cards/7/answer", body: { option: 2, issue: "42" } }]);
    expect((await confirmAndRun("queue_blockers", { project: "widgets", issue: "42", as: "build" }, board({ cards: [STUCK] }))).sent[0]!.body).toEqual({ option: 0, issue: "42" });
    expect((await confirmAndRun("queue_blockers", { project: "widgets", issue: "42", as: "plan" }, board({ cards: [STUCK] }))).sent[0]!.body).toEqual({ option: 1, issue: "42" });
  });

  it("refuses when the issue is not stuck, or its blockers cannot be planned", async () => {
    expect((await confirmAndRun("skip_wait", { project: "widgets", issue: "42" })).asked.text).toMatch(/not waiting on blockers/);
    expect((await confirmAndRun("skip_wait", { project: "widgets", issue: "44" }, board({ cards: [STUCK] }))).asked.text).toMatch(/not waiting on blockers/);
    const noPlan = { ...STUCK, choices: STUCK.choices.filter((c) => !c.label.startsWith("plan")) };
    const r = await confirmAndRun("queue_blockers", { project: "widgets", issue: "42", as: "plan" }, board({ cards: [noPlan] }));
    expect(r.asked.text).toMatch(/cannot be planned/);
    expect(r.sent).toEqual([]);
  });

  it("turns the backlog pull on and off", async () => {
    const on = await confirmAndRun("pull_next", { project: "gadgets", on: true });
    expect(on.asked.text).toContain("Turn the backlog pull on for gadgets");
    expect(on.before).toEqual([]);
    expect(on.sent).toEqual([{ method: "POST", path: "/api/p/acme%2Fgadgets/pull", body: { on: true } }]);
    expect((await confirmAndRun("pull_next", { project: "gadgets", on: false })).sent[0]!.body).toEqual({ on: false });
  });
});
