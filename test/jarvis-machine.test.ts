import { describe, expect, it } from "vitest";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { logWords } from "../src/jarvis-tools/machine.ts";

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

const NOW = 10 * 3_600_000;

const machine = (over: Record<string, unknown> = {}) => ({
  home: { maxAgents: 3, port: 4700 },
  phone: { set: true, on: true, server: "https://ntfy.example.com", check: { ok: true } },
  digest: { on: false, at: "08:30, 18:30" },
  jarvis: { on: true, interrupt: true, agentId: "agent_x", name: "Alex" },
  accounts: [{ name: "work1", agent: "claude", configDir: "/home/alex/.claude-work1" }],
  loops: [
    { name: "dispatch", everyMs: 15_000, lastTick: NOW - 20_000, lastDone: NOW - 19_000, running: false, restarts: 0 },
    { name: "monitor", everyMs: 30_000, lastTick: NOW - 600_000, lastDone: NOW - 700_000, running: true, restarts: 2 },
  ],
  worktrees: [{ project: "acme/widgets", name: "issue-12", run: "r1", issue: "12", endedAt: NOW - 2 * 86_400_000 }],
  remote: { on: true, hosts: ["board.example-net.ts.net"], header: "x-forwarded-user", allow: ["alex@example.com"] },
  ...over,
});

/** A board answering from memory, recording every request. */
function board(opts: { machine?: Record<string, unknown>; secrets?: unknown[]; log?: string[]; checks?: unknown[]; setup?: unknown } = {}) {
  const sent: Sent[] = [];
  let m = machine(opts.machine);
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      sent.push({ method, path, body });
      if (path === "/api/machine" && method === "GET") return m as T;
      if (path === "/api/machine" && method === "POST") {
        const b = body as { maxAgents?: number; phone?: { on: boolean }; digest?: { on: boolean; at?: string } };
        m = { ...m, home: { ...m.home, ...(b.maxAgents ? { maxAgents: b.maxAgents } : {}) }, ...(b.phone ? { phone: { ...m.phone, ...b.phone } } : {}), ...(b.digest ? { digest: { ...m.digest, ...b.digest } } : {}) };
        return m as T;
      }
      if (path === "/api/projects") return { build: "abc123", maxAgents: 3, live: 2, projects: [{ project: "acme/widgets", mode: "live", runs: 2, cards: 1 }], problems: [{ repo: "/home/alex/code/gadgets", error: "shogun.config.json is not valid" }] } as T;
      if (path === "/api/service") return { service: { kept: true, line: "kept running by launchd" } } as T;
      if (path === "/api/overview") return { startedAt: NOW - 3 * 3_600_000 } as T;
      if (path === "/api/secrets") return { secrets: opts.secrets ?? [] } as T;
      if (path.startsWith("/api/machine/log")) return { lines: opts.log ?? [] } as T;
      if (path.endsWith("/checks")) return { checks: opts.checks ?? [] } as T;
      if (path.endsWith("/setup")) return (opts.setup ?? { started: true, blockers: [], probe: null }) as T;
      if (method === "POST" && path === "/api/machine/phone/test") return { ok: true } as T;
      if (method === "DELETE") return { removed: "issue-12", note: "removed .shogun/worktrees/issue-12" } as T;
      throw new Error(`unexpected ${method} ${path}`);
    },
    projects: () => ["acme/widgets"],
    now: () => NOW,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method !== "GET") };
}

const tokenOf = (t: string) => t.match(/confirm "([0-9a-f]+)"/)![1]!;
const questionOf = (t: string) => t.match(/exactly this and wait: "(.*)" If they say yes/)![1]!;

describe("Jarvis's machine tools", () => {
  it("are on the tool list, and pin_account is not", () => {
    const names = TOOLS.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["machine_status", "check_project", "set_machine_cap", "set_phone", "test_phone", "set_digest", "read_log", "list_secrets", "remove_worktree"]));
    expect(names).not.toContain("pin_account");
  });

  it("says the machine's state: a stuck loop, restarts, problems, and never remote access or accounts", async () => {
    const b = board();
    const r = await runTool("machine_status", {}, b.ctx, new Confirmations());
    expect(r.text).toContain("up 3 hours");
    expect(r.text).toContain("Stuck: the monitor loop");
    expect(r.text).toContain("monitor 2 times");
    expect(r.text).toContain("last looked at the trackers just now");
    expect(r.text).toContain("Failed to load: gadgets, shogun.config.json is not valid");
    expect(r.text).toContain("1 worktree left behind");
    expect(r.text).toContain("kept running as a service");
    expect(r.text).toContain("phone is on; the digest off; Jarvis speaks up");
    for (const never of ["example-net", "alex@example.com", "work1", "Alex", "ntfy.example.com", "/home/alex"]) expect(r.text).not.toContain(never);
  });

  it("checks a project: only what fails or warns, the probe and the blockers", async () => {
    const b = board({
      checks: [
        { name: "git", ok: true, detail: "git 2.44" },
        { name: "tmux", ok: false, detail: "not found", fix: "brew install tmux" },
        { name: "branch protection", ok: true, warn: true, detail: "main is not protected" },
      ],
      setup: { started: false, blockers: [{ section: "checks", detail: "tmux is missing" }], probe: { proven: false, failed: true, running: false, detail: "gh's login is readable" } },
    });
    const r = await runTool("check_project", { project: "widgets" }, b.ctx, new Confirmations());
    expect(r.text).toContain("Failing: tmux, not found; to fix: brew install tmux");
    expect(r.text).toContain("Warning: branch protection, main is not protected");
    expect(r.text).not.toContain("git 2.44");
    expect(r.text).toContain("The sandbox probe failed: gh's login is readable");
    expect(r.text).toContain("Before it can start: tmux is missing");
  });

  it("sets the machine's cap, said as every project's, only after the yes", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("set_machine_cap", { max: 6 }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("Change the machine's cap, over every project together, from 3 to 6 agents at once? Each project's own cap stays as it is.");
    expect(b.posts()).toEqual([]);
    const done = await runTool("set_machine_cap", { max: 6, confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.acted).toBe(true);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/machine", body: { maxAgents: 6 } }]);
    expect((await runTool("set_machine_cap", { max: 99 }, b.ctx, new Confirmations())).text).toContain("from 1 to 50");
  });

  it("switches the phone and the digest, and tests the phone, through the Machine page's endpoints only", async () => {
    const b = board();
    const c = new Confirmations();
    const off = await runTool("set_phone", { on: false }, b.ctx, c);
    await runTool("set_phone", { on: false, confirm: tokenOf(off.text) }, b.ctx, c);
    const digest = await runTool("set_digest", { on: true, at: "07:30" }, b.ctx, c);
    expect(questionOf(digest.text)).toContain("at 07:30");
    await runTool("set_digest", { on: true, at: "07:30", confirm: tokenOf(digest.text) }, b.ctx, c);
    const test = await runTool("test_phone", {}, b.ctx, c);
    await runTool("test_phone", { confirm: tokenOf(test.text) }, b.ctx, c);
    expect(b.posts()).toEqual([
      { method: "POST", path: "/api/machine", body: { phone: { on: false } } },
      { method: "POST", path: "/api/machine", body: { digest: { on: true, at: "07:30" } } },
      { method: "POST", path: "/api/machine/phone/test", body: undefined },
    ]);
    expect((await runTool("set_digest", { on: true, at: "half past seven" }, b.ctx, new Confirmations())).text).toContain("not times of day");
  });

  it("refuses to turn on a phone that is not set up", async () => {
    const b = board({ machine: { phone: { set: false, on: false, server: "", check: {} } } });
    const r = await runTool("set_phone", { on: true }, b.ctx, new Confirmations());
    expect(r.text).toContain("not set up");
    expect(b.posts()).toEqual([]);
  });

  it("reads the log without stack frames", async () => {
    const b = board({
      log: [
        "2026-10-15T09:00:00.000Z dispatch: acme/widgets starts #12",
        "2026-10-15T09:01:00.000Z error: monitor: gh failed",
        "    at run (/home/alex/x.js:1:1)",
        "    at next (/home/alex/y.js:2:2)",
      ],
    });
    const r = await runTool("read_log", { lines: 5 }, b.ctx, new Confirmations());
    expect(b.sent.at(-1)!.path).toBe("/api/machine/log?n=5");
    expect(r.text).toContain("acme/widgets starts 12");
    expect(r.text).toContain("an error: monitor: gh failed");
    expect(r.text).not.toContain(" at run");
    expect(logWords(["    at x (y)"])).toEqual([]);
    expect((await runTool("read_log", { lines: 50 }, b.ctx, new Confirmations())).text).toContain("from 1 to 20");
  });

  it("lists the secrets by name, set or not, never a value's last characters or where it comes from", async () => {
    const b = board({
      secrets: [
        { name: "LINEAR_API_KEY", what: "Linear's key", source: "board", last4: "9z8y", error: null },
        { name: "SHOGUN_NTFY_TOPIC", what: "the topic", source: "env", last4: null, error: null },
        { name: "OPENAI_API_KEY", what: "OpenAI's key", source: null, last4: null, error: null },
      ],
    });
    const r = await runTool("list_secrets", {}, b.ctx, new Confirmations());
    expect(r.text).toContain("LINEAR_API_KEY, Linear's key: set.");
    expect(r.text).toContain("OPENAI_API_KEY, OpenAI's key: not set.");
    expect(r.text).not.toMatch(/9z8y|board|env\b/);
  });

  it("removes a worktree left behind after the yes, and refuses one that is not", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("remove_worktree", { project: "widgets", name: "issue-12" }, b.ctx, c);
    expect(questionOf(asked.text)).toContain("left by the run on issue 12 that ended 2 days ago");
    expect(b.posts()).toEqual([]);
    await runTool("remove_worktree", { project: "widgets", name: "issue-12", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(b.posts()).toEqual([{ method: "DELETE", path: "/api/p/acme%2Fwidgets/worktrees/issue-12", body: undefined }]);
    const no = await runTool("remove_worktree", { project: "widgets", name: "issue-99" }, b.ctx, new Confirmations());
    expect(no.text).toContain("No worktree issue-99 is left behind in widgets. Left behind: issue-12.");
  });
});
