import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import type { HomeConfig } from "../src/home.ts";
import { AGENT_PROMPT, agentSettings, type TalkLine } from "../src/jarvis.ts";
import { EMPTY_MEMORY, isPreference, MEMORY_MAX, MEMORY_PREFS, MEMORY_SETTING, MEMORY_TALKS, memoryText, readMemory, remember, scrub, talkMemory } from "../src/jarvis-memory.ts";
import { Confirmations, runTool, TOOLS, type ToolCtx } from "../src/jarvis-tools/index.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const AT = new Date(2026, 9, 14, 9, 0).getTime();
const talk: TalkLine[] = [
  { who: "you", text: "Call me Alex." },
  { who: "jarvis", text: "Alex it is." },
  { who: "you", text: "What waits on widgets?" },
  { who: "jarvis", text: "One question on issue 42." },
  { who: "you", text: "Don't read issue numbers, say the titles." },
  { who: "jarvis", text: "Understood, titles only." },
];

describe("Jarvis's memory", () => {
  it("keeps the owner's lines and Jarvis's last answer, and the preferences apart", () => {
    const m = remember(EMPTY_MEMORY, "t1", talk, AT);
    expect(m.talks).toEqual([{ id: "t1", at: AT, asked: ["Call me Alex.", "What waits on widgets?", "Don't read issue numbers, say the titles."], last: "Understood, titles only." }]);
    expect(m.prefs).toEqual(["Call me Alex.", "Don't read issue numbers, say the titles."]);
    expect(isPreference("I care most about the LMS this week")).toBe(true);
    expect(isPreference("Merge it")).toBe(false);
    expect(isPreference("Has widgets never merged anything?")).toBe(false);
  });

  it("replaces a resumed talk by its id, keeps the last talks and preferences only", () => {
    let m = remember(EMPTY_MEMORY, "t1", talk.slice(0, 2), AT);
    m = remember(m, "t1", talk, AT + 1);
    expect(m.talks).toHaveLength(1);
    expect(m.prefs).toEqual(["Call me Alex.", "Don't read issue numbers, say the titles."]);
    for (let i = 2; i < 12; i++) m = remember(m, `t${i}`, [{ who: "you", text: `Always mention project ${i} first` }], AT + i);
    expect(m.talks).toHaveLength(MEMORY_TALKS);
    expect(m.talks.at(-1)!.id).toBe("t11");
    expect(m.prefs.length).toBeLessThanOrEqual(MEMORY_PREFS);
    // A talk where the owner said nothing is not kept.
    expect(talkMemory("t9", [{ who: "jarvis", text: "Hello." }], AT)).toBeNull();
  });

  it("never keeps what looks like a token, and stays bounded", () => {
    expect(scrub("my key is sk_live_abcdefghijklmnopqrstuvwxyz0123")).toBe("my key is (hidden)");
    const long = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, at: AT + i, asked: Array.from({ length: 6 }, () => "x".repeat(200)), last: "y".repeat(300) }));
    expect(memoryText({ talks: long, prefs: [] }).length).toBeLessThanOrEqual(MEMORY_MAX);
    expect(readMemory("not json")).toEqual(EMPTY_MEMORY);
    expect(readMemory(null)).toEqual(EMPTY_MEMORY);
  });

  it("is told to each new talk under its own heading", () => {
    const text = memoryText(remember(EMPTY_MEMORY, "t1", talk, AT));
    expect(text).toContain("- Call me Alex.");
    expect(text).toContain('The owner said: "Call me Alex."');
    expect(memoryText(EMPTY_MEMORY)).toMatch(/^Nothing yet/);
    expect(AGENT_PROMPT).toContain("# What you remember from earlier talks\n\n{{memory}}");
    expect(agentSettings().agent.dynamic_variables.dynamic_variable_placeholders).toHaveProperty("memory");
  });

  it("forgets by voice only after the yes", async () => {
    expect(TOOLS.find((t) => t.name === "forget_memory")?.acts).toBe(true);
    const sent: string[] = [];
    const ctx: ToolCtx = {
      async call<T>(method: "GET" | "POST" | "DELETE", path: string): Promise<T> {
        sent.push(`${method} ${path}`);
        return {} as T;
      },
      projects: () => ["acme/widgets"],
      now: () => AT,
    };
    const c = new Confirmations();
    const asked = await runTool("forget_memory", {}, ctx, c);
    expect(asked.text).toContain("Forget everything I remember from our earlier talks");
    expect(sent).toEqual([]);
    const token = asked.text.match(/confirm "([0-9a-f]+)"/)![1];
    const done = await runTool("forget_memory", { confirm: token }, ctx, c);
    expect(done.acted).toBe(true);
    expect(sent).toEqual(["POST /api/jarvis/memory/clear"]);
  });
});

function setup(runs: Partial<RunManager> = {}) {
  const db = new Db(":memory:");
  let home: HomeConfig = { maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: true, agentId: "agent_test_123" }, phone: { on: false, server: "https://ntfy.sh" } };
  const project: Served = {
    project: "acme/widgets",
    repo: "/src/widgets",
    baseBranch: "main",
    config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
    tracker: {} as Tracker,
    codeHost: {} as CodeHost,
    runs: { mergeQueue: async () => [], mergeLineView: () => [], parks: () => [], ...runs } as unknown as RunManager,
    roles: () => [],
    rolesDir: "",
    phone: { check: () => ({ name: "ntfy", ok: true, detail: "" }) } as unknown as never,
    plan: null,
  };
  const eleven = (async (url: string | URL) => new Response(JSON.stringify(String(url).includes("get-signed-url") ? { signed_url: "wss://example.com/talk" } : {}), { status: 200 })) as typeof fetch;
  const app = makeApi({
    token: "test-token",
    db,
    sessions: {} as Sessions,
    projects: () => [project],
    problems: () => [],
    mode: () => "live",
    setMode: () => {},
    machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
    maxAgents: () => 3,
    home: () => home,
    saveHome: (next) => void (home = next),
    reserve: async () => {},
    secrets: new SecretStore("/nonexistent/secrets.json", { ELEVENLABS_API_KEY: "test-key" }),
    dispatch: async () => {},
    reload: async () => {},
    changed: () => {},
    listeners: new Set(),
    elevenFetch: eleven,
  });
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { host: "127.0.0.1:4700", "x-shogun-token": "test-token", "content-type": "application/json" }, body: JSON.stringify(body) });
  return { db, post };
}

describe("the memory through the API", () => {
  it("keeps a finished talk, hands it to the next talk, and forgets it with an event", async () => {
    const { db, post } = setup();
    expect((await post("/api/jarvis/memory", { id: "t1", lines: talk })).status).toBe(200);
    expect(readMemory(db.setting(MEMORY_SETTING)).prefs).toContain("Call me Alex.");
    const session = (await (await post("/api/jarvis/session", {})).json()) as { memory: string };
    expect(session.memory).toContain("Call me Alex.");

    expect((await post("/api/jarvis/memory", { id: "../bad", lines: talk })).status).toBe(400);

    expect((await post("/api/jarvis/memory/clear", {})).status).toBe(200);
    expect(readMemory(db.setting(MEMORY_SETTING))).toEqual(EMPTY_MEMORY);
    expect(db.events(10, "acme/widgets").some((e) => e.type === "jarvis.memory")).toBe(true);
    const after = (await (await post("/api/jarvis/session", {})).json()) as { memory: string };
    expect(after.memory).toMatch(/^Nothing yet/);
  });
});

describe("a tool through the board's own API", () => {
  it("merges after the yes, though the merge takes no body: every write goes as JSON", async () => {
    const merged: number[] = [];
    const item = { issue: "42", title: "Fix the widget", url: "https://example.com/42", run: "r1", role: "builder", pr: 41, prUrl: null, review: { verdict: "ok", reason: null }, checks: "green", mergeable: true, held: false, reverts: null, auto: "", refused: null, doing: null, queued: false, files: 3, at: 0 };
    const { post } = setup({ mergeQueue: async () => [item] as never, mergeByOwner: (async (pr: number) => (merged.push(pr), "merged")) as never });
    const tool = async (args: Record<string, unknown>) => (await (await post("/api/jarvis/tool/merge_pr", { args })).json()) as { text: string; acted: boolean };
    const asked = await tool({ project: "acme/widgets", pr: "41" });
    expect(asked.acted).toBe(false);
    const token = asked.text.match(/confirm "([0-9a-f]+)"/)![1];
    const done = await tool({ project: "acme/widgets", pr: "41", confirm: token });
    expect(done.acted).toBe(true);
    expect(merged).toEqual([41]);
  });
});
