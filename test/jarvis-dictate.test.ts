import { describe, expect, it } from "vitest";
import { issueFlags } from "../src/audit.ts";
import { fileIssue, firstSentence } from "../src/jarvis-tools/dictate.ts";
import { Confirmations, runTool, toolDefs, type ToolCtx } from "../src/jarvis-tools/index.ts";

const BODY = "The exam timer keeps counting while the student is in another tab. It should only count the time they can see the exam.\nDone when: the timer stops when the tab is hidden and goes on when it is shown again.";
const ARGS = { project: "widgets", title: "Pause the exam timer when the tab is hidden", body: BODY };

/** A board that files issue 12 in acme/widgets, keeping every call; `refuseMark` makes queuing fail. */
function board(opts: { refuseMark?: string } = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      calls.push({ method, path, body });
      if (path.endsWith("/issues/new")) return { issue: { id: "12", title: (body as { title: string }).title, url: "https://github.com/acme/widgets/issues/12" }, written: true } as T;
      if (path.endsWith("/issues/mark") && opts.refuseMark) throw new Error(opts.refuseMark);
      return {} as T;
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => 1_000,
  };
  return { ctx, calls };
}

const tokenOf = (text: string) => text.match(/confirm "([0-9a-f]+)"/)![1]!;

describe("dictating a new issue to Jarvis", () => {
  it("reads the project, the title, the queue and one sentence back, and files nothing before the yes", async () => {
    const { ctx, calls } = board();
    const asked = await runTool("file_issue", { ...ARGS, queue: "plan" }, ctx, new Confirmations());
    expect(asked.acted).toBe(false);
    expect(asked.text).toContain('"File "Pause the exam timer when the tab is hidden" in widgets, to plan first? In short: The exam timer keeps counting while the student is in another tab."');
    expect(calls).toEqual([]);
  });

  it("files the issue and queues it to plan after the yes, with the same words", async () => {
    const { ctx, calls } = board();
    const c = new Confirmations();
    const args = { ...ARGS, project: "acme/widgets", queue: "plan" };
    const token = tokenOf((await runTool("file_issue", args, ctx, c)).text);
    const done = await runTool("file_issue", { ...args, confirm: token }, ctx, c);
    expect(done).toMatchObject({ acted: true, text: "Filed issue 12 in widgets, queued to plan first." });
    expect(calls).toEqual([
      { method: "POST", path: "/api/p/acme%2Fwidgets/issues/new", body: { title: ARGS.title, body: BODY } },
      { method: "POST", path: "/api/p/acme%2Fwidgets/issues/mark", body: { plan: ["12"] } },
    ]);
  });

  it("queues to build, or to nothing by default", async () => {
    const build = board();
    const c = new Confirmations();
    const b = { ...ARGS, queue: "build" };
    await runTool("file_issue", { ...b, confirm: tokenOf((await runTool("file_issue", b, build.ctx, c)).text) }, build.ctx, c);
    expect(build.calls[1]).toMatchObject({ path: "/api/p/acme%2Fwidgets/issues/mark", body: { ready: ["12"] } });

    const none = board();
    const done = await runTool("file_issue", { ...ARGS, confirm: tokenOf((await runTool("file_issue", ARGS, none.ctx, c)).text) }, none.ctx, c);
    expect(done.text).toBe("Filed issue 12 in widgets. It is on no queue yet.");
    expect(none.calls.map((x) => x.path)).toEqual(["/api/p/acme%2Fwidgets/issues/new"]);
  });

  it("says the issue was filed when queuing it fails", async () => {
    const { ctx } = board({ refuseMark: "issues from linear cannot be planned yet" });
    const c = new Confirmations();
    const args = { ...ARGS, queue: "plan" };
    const done = await runTool("file_issue", { ...args, confirm: tokenOf((await runTool("file_issue", args, ctx, c)).text) }, ctx, c);
    expect(done.text).toBe("Filed issue 12 in widgets, but it could not be queued: issues from linear cannot be planned yet.");
  });

  it("files nothing for an unknown project, or without a title", async () => {
    const { ctx, calls } = board();
    expect((await runTool("file_issue", { ...ARGS, project: "nowhere" }, ctx, new Confirmations())).text).toMatch(/No project "nowhere" on this board/);
    expect((await runTool("file_issue", { ...ARGS, title: "  " }, ctx, new Confirmations())).text).toMatch(/needs a title/);
    expect(calls).toEqual([]);
  });

  it("refuses a yes given for other words", async () => {
    const { ctx, calls } = board();
    const c = new Confirmations();
    const token = tokenOf((await runTool("file_issue", ARGS, ctx, c)).text);
    expect((await runTool("file_issue", { ...ARGS, title: "Something else", confirm: token }, ctx, c)).acted).toBe(false);
    expect(calls).toEqual([]);
  });

  it("tells the voice to end the body with a done-when the audit reads as written up", () => {
    const [def] = toolDefs([fileIssue]);
    expect(def!.description).toMatch(/Done when:/);
    expect(def!.parameters.properties).toHaveProperty("confirm");
    expect(issueFlags({ id: "12", title: ARGS.title, body: BODY, url: "", labels: [] })).not.toContain("no-done-when");
  });

  it("takes the first sentence of the what, never the done-when", () => {
    expect(firstSentence("Done when: it works.\nThe timer drifts. Badly.")).toBe("The timer drifts.");
    expect(firstSentence("## Why\nNo full stop here")).toBe("No full stop here");
    expect(firstSentence("")).toBe("");
  });
});
