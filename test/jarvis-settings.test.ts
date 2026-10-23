import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { OWNERS_SETTINGS } from "../src/core/hr.ts";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { CHANGEABLE, patchOf, refusal } from "../src/jarvis-tools/settings.ts";

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

const config = ConfigSchema.parse({ agent: { permissions: "auto", envFile: "~/.shogun/env/widgets", hosts: ["registry.example.com"] }, dispatch: { maxAgents: 2 } });

/** A board answering from memory, recording every request. */
function board(post: (body: unknown) => unknown = () => ({ changed: ["dispatch.maxAgents"], warning: null })) {
  const sent: Sent[] = [];
  const ctx: ToolCtx = {
    async call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
      sent.push({ method, path, body });
      if (method === "GET" && path.endsWith("/config")) return { config, shared: { permissions: "auto", autoMerge: false }, unprotectedAcknowledged: false, home: { maxAgents: 4 }, envFile: { path: "~/.shogun/env/widgets", file: "/x", names: ["NPM_TOKEN", "API_BASE"], ignored: ["SHOGUN_X"], logins: [], error: null } } as T;
      if (method === "GET" && path.endsWith("/state")) return { mode: "live", started: true, settings: { pull: true, pullTarget: 4 } } as T;
      if (method === "GET" && path.endsWith("/uncommitted")) return { uncommitted: { keys: ["dispatch.maxAgents"], roles: ["gardener.md"] } } as T;
      if (method === "POST" && path.endsWith("/config")) return post(body) as T;
      throw new Error(`unexpected ${method} ${path}`);
    },
    projects: () => ["acme/widgets", "acme/gadgets"],
    now: () => 1_000,
  };
  return { ctx, sent, posts: () => sent.filter((s) => s.method !== "GET") };
}

const tokenOf = (t: string) => t.match(/confirm "([0-9a-f]+)"/)![1]!;
const questionOf = (t: string) => t.match(/exactly this and wait: "(.*)" If they say yes/)![1]!;

describe("Jarvis's settings tools", () => {
  it("are on the tool list", () => {
    expect(TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(["read_settings", "change_setting"]));
  });

  it("reads the settings as this machine has them, the environment file by names only", async () => {
    const b = board();
    const r = await runTool("read_settings", { project: "widgets" }, b.ctx, new Confirmations());
    expect(r.text).toContain("prompts off");
    expect(r.text).toContain("live");
    expect(r.text).toContain("2 agents at once in this project (the machine's cap is 4)");
    expect(r.text).toContain("the pull on, keeping 4 queued");
    expect(r.text).toContain("auto-merge off");
    expect(r.text).toContain("sets NPM_TOKEN, API_BASE");
    expect(r.text).toContain("Not committed: settings dispatch.maxAgents; roles gardener.md");
    // A host the agent may reach is counted, never named.
    expect(r.text).not.toContain("registry.example.com");
    expect(b.posts()).toEqual([]);
    const labels = await runTool("read_settings", { project: "widgets", topic: "labels" }, b.ctx, new Confirmations());
    expect(labels.text).toContain("ready ready");
    expect(labels.text).toContain("hold shogun:hold");
  });

  it("changes a setting on the list only after the yes, with a one-key patch and nothing else", async () => {
    const b = board();
    const c = new Confirmations();
    const asked = await runTool("change_setting", { project: "widgets", key: "dispatch.maxAgents", value: "5" }, b.ctx, c);
    expect(questionOf(asked.text)).toBe("In widgets, change the project's own cap from 2 agents to 5 agents? The machine's cap is 4, so no more than that run at once.");
    expect(b.posts()).toEqual([]);
    const done = await runTool("change_setting", { project: "widgets", key: "dispatch.maxAgents", value: "5", confirm: tokenOf(asked.text) }, b.ctx, c);
    expect(done.acted).toBe(true);
    expect(b.posts()).toEqual([{ method: "POST", path: "/api/p/acme%2Fwidgets/config", body: { patch: { dispatch: { maxAgents: 5 } } } }]);
    expect(JSON.stringify(b.posts())).not.toContain("unprotected");
  });

  it("reads on, off and default as their values", async () => {
    const b = board(() => ({ changed: ["x"], warning: null }));
    const c = new Confirmations();
    for (const [key, value, sent] of [
      ["notify.ntfy.enabled", "off", { notify: { ntfy: { enabled: false } } }],
      ["dispatch.pull", "default", null],
      ["agent.model", "claude-sonnet-4-5", { agent: { model: "claude-sonnet-4-5" } }],
    ] as const) {
      const asked = await runTool("change_setting", { project: "widgets", key, value }, b.ctx, c);
      if (sent === null) {
        // The pull is unset already: nothing to ask.
        expect(asked.text).toContain("already");
        continue;
      }
      await runTool("change_setting", { project: "widgets", key, value, confirm: tokenOf(asked.text) }, b.ctx, c);
      expect(b.posts().at(-1)!.body).toEqual({ patch: sent });
    }
  });

  it("refuses the owner's settings, what serves the project again, labels and anything else, before asking", async () => {
    const b = board();
    for (const key of [...OWNERS_SETTINGS, "tracker.kind", "tracker.team", "agent.kind", "workspace.baseBranch", "tracker.readyLabel", "agent.envFile", "dispatch.lanes", "remote.on"]) {
      const r = await runTool("change_setting", { project: "widgets", key, value: "true" }, b.ctx, new Confirmations());
      expect(r.acted).toBe(false);
      expect(r.text).toMatch(/^It did not work: /);
      expect(r.text).not.toContain("confirm");
    }
    expect(refusal("merge.auto")).toMatch(/only the owner's.*Settings, under merge.*never by voice/);
    expect(refusal("agent.permissions")).toMatch(/only the owner's/);
    expect(refusal("tracker.kind")).toMatch(/serves the project again/);
    expect(refusal("tracker.planLabel")).toMatch(/Labels and states/);
    expect(b.sent).toEqual([]);
  });

  it("checks the value before asking", async () => {
    const b = board();
    for (const [key, value] of [
      ["dispatch.maxAgents", "50"],
      ["dispatch.intervalSec", "5"],
      ["dispatch.keepRunsDays", "a week"],
      ["tracker.comment", "maybe"],
      ["agent.model", "rm -rf /"],
    ]) {
      const r = await runTool("change_setting", { project: "widgets", key, value }, b.ctx, new Confirmations());
      expect(r.text).toMatch(/^It did not work: /);
    }
    expect(b.sent).toEqual([]);
  });

  it("allows exactly its list, and makes nested patches", () => {
    expect(Object.keys(CHANGEABLE).sort()).toEqual(["agent.model", "codeHost.deployStatus", "codeHost.deployWorkflow", "dispatch.intervalSec", "dispatch.keepRunsDays", "dispatch.maxAgents", "dispatch.pull", "notify.ntfy.enabled", "tracker.comment"]);
    expect(patchOf("notify.ntfy.enabled", true)).toEqual({ notify: { ntfy: { enabled: true } } });
  });
});
