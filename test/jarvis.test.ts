import { describe, expect, it } from "vitest";
import { agentBody, agentSettings, amount, BRIEF_CARDS, BRIEF_MAX, spokenSpan, historyText, issueText, syncAgent, signedUrl, createAgent, jarvisBrief, jarvisGreeting, jarvisInstructions, salute, type BriefInput } from "../src/jarvis.ts";

const input = (over: Partial<BriefInput> = {}): BriefInput => ({
  now: new Date(2026, 9, 14, 9, 30).getTime(),
  sentence: { kind: "questions", text: "2 questions for you" },
  limit: null,
  machine: { live: 1, cap: 4, tokens: { fresh: 1_200_000, cached: 34_000_000 }, problems: [] },
  projects: [
    {
      project: "acme/widgets",
      team: "gadgets",
      goal: "Ship the gadget line by November",
      line: "Building: Fix the widget.",
      mode: "live",
      started: true,
      autoMerge: true,
      pull: false,
      needs: 2,
      live: [{ role: "builder", issue: "42", title: "Fix the widget", stage: "writing tests", status: "checking", startedAt: new Date(2026, 9, 14, 9, 18).getTime() }],
      mergeLine: 2,
      ready: 1,
      mergedToday: 3,
      parked: 1,
      stopped: [{ title: "#7 Ship it", reason: "waits for #6, which nobody queued", quiet: false }],
      stages: [
        { key: "building", count: 1, detail: "#42" },
        { key: "merged", count: 0, detail: "" },
      ],
      next: { line: "1 would start", items: [{ issue: "43", title: "Add a gadget", plan: true }] },
    },
    { project: "acme/new", team: null, goal: "", line: "Setting up.", mode: "dry", started: false, autoMerge: false, pull: false, needs: 0, live: [], mergeLine: 0, ready: 0, mergedToday: 0, parked: 0, stopped: [], stages: [], next: { line: "", items: [] } },
    { project: "acme/tools", team: null, goal: "", line: "Quiet.", mode: "dry", started: true, autoMerge: false, pull: true, needs: 0, live: [], mergeLine: 0, ready: 0, mergedToday: 0, parked: 0, stopped: [], stages: [], next: { line: "", items: [] } },
  ],
  cards: [{ id: 12, project: "acme/widgets", kind: "ask", issue: "42", question: "Which colour?\nmore detail" }],
  snoozed: 2,
  digest: ["Shipped #40", "l2", "l3", "l4", "l5", "l6 cut"],
  ...over,
});

describe("Jarvis's brief", () => {
  it("says the board, each project, and what waits for the owner", () => {
    const b = jarvisBrief(input());
    expect(b).toContain("The board says: 2 questions for you.");
    expect(b).toContain("## widgets (acme/widgets) · team gadgets · live · auto-merge on · pull off");
    expect(b).toContain("## tools (acme/tools) · dry run · auto-merge off · pull on");
    expect(b).toContain("Dry run: nothing new starts.");
    expect(b).toContain('At work: the builder on #42 "Fix the widget", for 12 minutes, waiting on checks, writing tests.');
    expect(b).toContain("2 pull requests in the merge line; 1 ready to merge; 3 merged today; 1 issue parked.");
    expect(b).toContain("Stopped: #7 Ship it: waits for #6, which nobody queued.");
    expect(b).toContain("Pipeline: building 1 (#42).");
    expect(b).toContain('Next: 1 would start: #43 "Add a gadget" to plan.');
    expect(b).toContain("Being set up; nothing runs yet.");
    expect(b).toContain("card 12, widgets issue 42, ask: Which colour?");
    expect(b).not.toContain("more detail");
    expect(b).toContain("2 cards are snoozed.");
    expect(b).toContain("Shipped #40");
    expect(b).toContain("l5");
    expect(b).not.toContain("l6 cut");
    expect(b).toContain("Goal: Ship the gadget line by November");
  });

  it("says the machine: agents against the cap, today's tokens, the daemon's problems", () => {
    const b = jarvisBrief(input({ machine: { live: 3, cap: 4, tokens: { fresh: 1_200_000, cached: 34_000_000 }, problems: [{ repo: "/home/alex/code/gizmo", error: "not a git repository" }] } }));
    expect(b).toContain("The machine: 3 of 4 agents at work. Tokens today: 1.2 million read and written, 34 million through the cache.");
    expect(b).toContain("The daemon cannot serve /home/alex/code/gizmo: not a git repository.");
    expect(jarvisBrief(input({ machine: { live: 0, cap: 2, tokens: { fresh: 0, cached: 0 }, problems: [] } }))).toContain("Tokens today: none yet.");
    expect(amount(850)).toBe("850");
    expect(amount(12_400)).toBe("12 thousand");
    expect(spokenSpan(90 * 60_000)).toBe("1 hour");
  });

  it("says the merges the owner queued apart from the cards: no question, they merge once green", () => {
    const b = jarvisBrief(input({ cards: [], snoozed: 0, queued: 2 }));
    expect(b).toContain("No card is open.");
    expect(b).toContain("2 merges are queued by the owner: each merges once green, nothing to ask.");
  });

  it("says the usage limit, and stays under its cap", () => {
    expect(jarvisBrief(input({ limit: "Claude's usage limit, resumes ~11:00" }))).toContain("Paused on the agents' usage limit: Claude's usage limit, resumes ~11:00.");
    const many = input({ cards: Array.from({ length: 500 }, (_, i) => ({ id: i, project: "acme/widgets", kind: "ask", issue: String(i), question: "x".repeat(150) })) });
    const b = jarvisBrief(many);
    expect(b.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(b).toContain(`And ${500 - BRIEF_CARDS} more: list_cards reads them.`);
  });

  it("keeps the header and the cards when the projects do not fit", () => {
    const big = input().projects[0]!;
    const projects = Array.from({ length: 200 }, (_, i) => ({ ...big, project: `acme/widgets-${i}`, goal: "g".repeat(300) }));
    const b = jarvisBrief(input({ projects }));
    expect(b.length).toBeLessThanOrEqual(BRIEF_MAX);
    expect(b).toContain("The board says: 2 questions for you.");
    expect(b).toContain("The machine: 1 of 4 agents at work.");
    expect(b).toContain("card 12, widgets issue 42, ask: Which colour?");
    expect(b).toContain("## widgets-0 (acme/widgets-0)");
    expect(b).not.toContain("acme/widgets-199");
    expect(b.trim().endsWith("look with a tool)")).toBe(true);
    // A whole project or none: the cut falls between sections.
    expect(b.slice(0, b.lastIndexOf("\n\n…")).endsWith(".")).toBe(true);
  });

  it("says nothing waits when no card is open", () => {
    expect(jarvisBrief(input({ cards: [], snoozed: 0 }))).toContain("Nothing waits for the owner.");
  });

  it("salutes the owner by name and the hour, then says the board's sentence", () => {
    expect(jarvisGreeting({ kind: "questions", text: "2 questions for you" }, "Alex", 9)).toBe("Good morning, Alex. 2 questions for you. Where do you want to start?");
    expect(jarvisGreeting({ kind: "moving", text: "Moving" }, null, 20)).toBe("Good evening. Everything is moving. What do you want to know?");
    expect(salute(2, "Alex")).toBe("Working late, Alex.");
    expect(salute(14, null)).toBe("Good afternoon.");
    expect(jarvisInstructions("Alex")).toContain("The owner's name is Alex.");
    expect(jarvisInstructions(null)).not.toContain("The owner's name");
  });

  it("tells the agent the board's words, where to look, and to look before saying it does not know", () => {
    const t = jarvisInstructions(null);
    for (const word of ["Merge line", "Lane", "Hold label", "Park", "dry run", "ANSWER", "ALLOW", "DECIDE", "MERGE"]) expect(t).toContain(word);
    for (const tool of ["list_cards", "issue_story", "spend", "why_waiting", "team_roster", "ask_hr", "read_chat", "tell_agent", "read_settings", "find", "board_paths", "board_get", "board_help"]) expect(t).toContain(tool);
    expect(t).toContain("Never guess a number");
    expect(t).not.toContain("Only what the brief says");
    expect(t.length).toBeLessThan(4200);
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
    const e = await signedUrl("sk_secret", "agent_123456789", f).catch((x: Error) => x);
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
