import { describe, expect, it } from "vitest";
import type { HrView } from "../src/core/hr.ts";
import type { HrMessage } from "../src/core/types.ts";
import { looksSecret } from "../src/jarvis-tools/chats.ts";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";

let nextId = 1;
const msg = (who: HrMessage["who"], text: string, over: Partial<HrMessage> = {}): HrMessage => ({ id: nextId++, project: "acme/widgets", ts: 0, who, text, choices: [], status: null, ...over });

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

function board(chat: Partial<HrView> = {}, post?: () => unknown) {
  const sent: Sent[] = [];
  const view: HrView = { status: "idle", messages: [], attach: null, quietSince: null, ...chat };
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      sent.push({ method, path, ...(body !== undefined ? { body } : {}) });
      if (method === "GET") return view as T;
      return (post ?? (() => view))() as T;
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => 1_000,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method === "POST") };
}

const tokenOf = (t: string) => t.match(/confirm "([0-9a-f]+)"/)![1]!;
const questionOf = (t: string) => t.match(/exactly this and wait: "(.*)" If they say yes/s)![1]!;

describe("Jarvis's chat tools", () => {
  it("are on the tool list", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(["ask_hr", "ask_pm", "read_chat", "answer_chat", "end_chat"]));
  });

  it("asks HR only after the yes, through the chat's endpoint", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("ask_hr", { project: "widgets", text: "add a security reviewer" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe(`Ask HR on widgets: "add a security reviewer"?`);
    expect(b.posts()).toEqual([]);
    const done = await runTool("ask_hr", { project: "widgets", text: "add a security reviewer", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.acted).toBe(true);
    expect(done.text).toBe("Sent. HR is working; I will tell you when it answers, or ask me.");
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/hr", body: { text: "add a security reviewer" } }]);
  });

  it("asks the product manager through its own endpoint", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("ask_pm", { project: "gadgets", text: "what should come next" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe(`Ask the product manager on gadgets: "what should come next"?`);
    await runTool("ask_pm", { project: "gadgets", text: "what should come next", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fgadgets/pm", body: { text: "what should come next" } }]);
  });

  it("never forwards a secret", async () => {
    const b = board();
    const r = await runTool("ask_hr", { project: "widgets", text: "set LINEAR_API_KEY=lin_api_sample123" }, b.ctx, new Confirmations());
    expect(r.text).toContain("never sent to a session by voice");
    expect(b.posts()).toEqual([]);
    expect(looksSecret("the token is ghp_sample1234567890")).toBe(true);
    expect(looksSecret("add a security reviewer for the api")).toBe(false);
  });

  it("reads what came back since the owner's last message, and an open question with its choices", async () => {
    const b = board({
      status: "waiting",
      messages: [msg("owner", "hello"), msg("hr", "hi"), msg("owner", "add a security reviewer"), msg("hr", "I can add it at after-build."), msg("ask", "Which paths should it read?", { status: "open", choices: [{ label: "all of src" }, { label: "only the api" }] })],
    });
    const r = await runTool("read_chat", { project: "widgets", kind: "hr" }, b.ctx, new Confirmations());
    expect(r.text).toBe("HR on widgets waits for you. You said: add a security reviewer HR: I can add it at after-build. HR asks: Which paths should it read? Its choices: 1, all of src; 2, only the api.");
    expect(b.sent).toEqual([{ method: "GET", path: "/api/p/acme%2Fwidgets/hr" }]);
  });

  it("says it is still thinking while working", async () => {
    const b = board({ status: "working", messages: [msg("owner", "what next?")] });
    const r = await runTool("read_chat", { project: "widgets", kind: "pm" }, b.ctx, new Confirmations());
    expect(r.text).toBe("The product manager on widgets is still thinking. You said: what next? No answer yet: still thinking.");
  });

  it("answers an open question by number or words after the yes", async () => {
    const open = msg("ask", "Which paths should it read?", { status: "open", choices: [{ label: "all of src" }, { label: "only the api" }] });
    const b = board({ status: "waiting", messages: [open] });
    const c = new Confirmations();
    const asked = await runTool("answer_chat", { project: "widgets", kind: "hr", choice: "2" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe('HR on widgets asks: Which paths should it read? Answer "only the api"?');
    expect(b.posts()).toEqual([]);
    await runTool("answer_chat", { project: "widgets", kind: "hr", choice: "2", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/hr/answer", body: { message: open.id, option: 1 } }]);
    const words = await runTool("answer_chat", { project: "widgets", kind: "hr", choice: "all of src" }, b.ctx, c);
    expect(questionOf(words.text)).toContain('"all of src"');
    expect((await runTool("answer_chat", { project: "widgets", kind: "hr", choice: "7" }, b.ctx, c)).text).toContain("is not one of its choices");
  });

  it("refuses to answer when nothing is open", async () => {
    const b = board({ status: "idle", messages: [msg("hr", "done")] });
    const r = await runTool("answer_chat", { project: "widgets", kind: "hr", choice: "1" }, b.ctx, new Confirmations());
    expect(r.text).toContain("HR on widgets has no open question");
    expect(b.posts()).toEqual([]);
  });

  it("ends a live session after the yes, and refuses when none runs", async () => {
    const b = board({ status: "idle" });
    const c = new Confirmations();
    const asked = await runTool("end_chat", { project: "widgets", kind: "hr" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("End HR's session on widgets? The chat stays, and the changes HR made stay.");
    expect(b.posts()).toEqual([]);
    await runTool("end_chat", { project: "widgets", kind: "hr", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/hr/end" }]);
    expect((await runTool("end_chat", { project: "widgets", kind: "pm" }, board({ status: "ended" }).ctx, c)).text).toContain("has no session running");
  });

  it("passes the board's refusal on", async () => {
    const b = board({}, () => {
      throw new Error("no HR in this project");
    });
    const c = new Confirmations();
    const asked = await runTool("ask_hr", { project: "widgets", text: "hello" }, b.ctx, c);
    const r = await runTool("ask_hr", { project: "widgets", text: "hello", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(r).toMatchObject({ acted: false, text: "It did not work: no HR in this project" });
  });
});
