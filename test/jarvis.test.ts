import { describe, expect, it } from "vitest";
import { agentBody, agentSettings, BRIEF_MAX, historyText, issueText, syncAgent, conversationToken, createAgent, jarvisBrief, jarvisGreeting, jarvisInstructions, salute, type BriefInput } from "../src/jarvis.ts";

const input = (over: Partial<BriefInput> = {}): BriefInput => ({
  now: new Date(2026, 9, 14, 9, 30).getTime(),
  sentence: { kind: "questions", text: "2 questions for you" },
  limit: null,
  projects: [
    {
      project: "acme/widgets",
      goal: "Ship the gadget line by November",
      line: "Building: Fix the widget.",
      mode: "live",
      started: true,
      needs: 2,
      live: [{ role: "builder", issue: "42", title: "Fix the widget", stage: "writing tests" }],
      stopped: [{ title: "#7 Ship it", reason: "waits for #6, which nobody queued", quiet: false }],
      stages: [
        { key: "building", count: 1, detail: "#42" },
        { key: "merged", count: 0, detail: "" },
      ],
      next: { line: "1 would start", items: [{ issue: "43", title: "Add a gadget", plan: true }] },
    },
    { project: "acme/new", goal: "", line: "Setting up.", mode: "dry", started: false, needs: 0, live: [], stopped: [], stages: [], next: { line: "", items: [] } },
  ],
  cards: [{ project: "acme/widgets", kind: "ask", issue: "42", question: "Which colour?\nmore detail" }],
  digest: ["Shipped #40"],
  ...over,
});

describe("Jarvis's brief", () => {
  it("says the board, each project, and what waits for the owner", () => {
    const b = jarvisBrief(input());
    expect(b).toContain("The board says: 2 questions for you.");
    expect(b).toContain("## widgets (acme/widgets)");
    expect(b).toContain('At work: the builder on #42 "Fix the widget", writing tests.');
    expect(b).toContain("Stopped: #7 Ship it: waits for #6, which nobody queued.");
    expect(b).toContain("Pipeline: building 1 (#42).");
    expect(b).toContain('Next: 1 would start: #43 "Add a gadget" to plan.');
    expect(b).toContain("Being set up; nothing runs yet.");
    expect(b).toContain("widgets #42, ask: Which colour?");
    expect(b).not.toContain("more detail");
    expect(b).toContain("Shipped #40");
    expect(b).toContain("Goal: Ship the gadget line by November");
  });

  it("says the usage limit, and stays under its cap", () => {
    expect(jarvisBrief(input({ limit: "Claude's usage limit, resumes ~11:00" }))).toContain("Paused on the agents' usage limit: Claude's usage limit, resumes ~11:00.");
    const many = input({ cards: Array.from({ length: 500 }, (_, i) => ({ project: "acme/widgets", kind: "ask", issue: String(i), question: "x".repeat(150) })) });
    expect(jarvisBrief(many).length).toBeLessThanOrEqual(BRIEF_MAX);
  });

  it("salutes the owner by name and the hour, then says the board's sentence", () => {
    expect(jarvisGreeting({ kind: "questions", text: "2 questions for you" }, "Alex", 9)).toBe("Good morning, Alex. 2 questions for you. Where do you want to start?");
    expect(jarvisGreeting({ kind: "moving", text: "Moving" }, null, 20)).toBe("Good evening. Everything is moving. What do you want to know?");
    expect(salute(2, "Alex")).toBe("Working late, Alex.");
    expect(salute(14, null)).toBe("Good afternoon.");
    expect(jarvisInstructions("Alex")).toContain("The owner's name is Alex.");
    expect(jarvisInstructions(null)).not.toContain("The owner's name");
  });
});

describe("ElevenLabs", () => {
  it("makes an agent whose prompt is the placeholders a talk fills", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ agent_id: "agent_123456789" }));
    }) as typeof fetch;
    expect(await createAgent("sk_test", f)).toBe("agent_123456789");
    expect(calls[0]![0]).toBe("https://api.elevenlabs.io/v1/convai/agents/create");
    expect((calls[0]![1]!.headers as Record<string, string>)["xi-api-key"]).toBe("sk_test");
    expect(JSON.stringify(agentBody())).toContain("{{brief}}");
  });

  it("says why it refused, never the key", async () => {
    const f = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    const e = await conversationToken("sk_secret", "agent_123456789", f).catch((x: Error) => x);
    expect((e as Error).message).toMatch(/refused the key/);
    expect((e as Error).message).not.toContain("sk_secret");
  });
});

describe("a resumed talk", () => {
  it("is told the latest lines, oldest first, and not to greet again", () => {
    const lines = Array.from({ length: 50 }, (_, i) => ({ who: (i % 2 ? "jarvis" : "you") as "you" | "jarvis", text: `line ${i}` }));
    const h = historyText(lines);
    expect(h).toMatch(/do not greet again/);
    expect(h).not.toContain("line 9\n");
    expect(h).toContain("Owner: line 10");
    expect(h.trim().endsWith("You: line 49")).toBe(true);
    expect(historyText([])).toMatch(/new conversation/);
  });

  it("is what the agent's prompt and settings make room for", () => {
    const s = agentSettings();
    expect(s.agent.prompt.prompt).toContain("{{history}}");
    expect(s.turn.turn_timeout).toBe(-1);
  });
});

describe("read_issue", () => {
  it("reads an issue out: what it is, where it stands, what it waits for, its description cut", () => {
    const t = issueText({ id: "ENG-12", title: "Per-option settings", body: "x".repeat(2000), url: "https://example.com/12", labels: ["ready"], openChildren: ["ENG-13"], state: "Todo" }, 100);
    expect(t).toContain("ENG-12: Per-option settings");
    expect(t).toContain("State: Todo.");
    expect(t).toContain("Open sub-issues: ENG-13.");
    expect(t.endsWith("x…")).toBe(true);
  });

  it("is sent to the agent only when the tools changed", async () => {
    const sent: unknown[] = [];
    const f = (async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response("{}");
    }) as typeof fetch;
    await syncAgent("sk_test", "agent_123456789", true, f);
    await syncAgent("sk_test", "agent_123456789", false, f);
    const tools = (n: number) => (sent[n] as { conversation_config: { agent: { prompt: { tools?: Array<{ name: string }> } } } }).conversation_config.agent.prompt.tools;
    expect(tools(0)?.map((t) => t.name)).toContain("read_issue");
    expect(tools(1)).toBeUndefined();
  });
});
