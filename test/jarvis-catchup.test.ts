import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import type { HomeConfig } from "../src/home.ts";
import { CATCHUP_WINDOW_MS, catchUpBrief, catchUpSpoken, jarvisCatchUp, LAST_TALK, type CatchUpInput } from "../src/jarvis-catchup.ts";
import { jarvisBrief, jarvisGreeting } from "../src/jarvis.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

const NOW = new Date(2026, 9, 14, 9, 0).getTime();
const HOUR = 3_600_000;
const ev = (project: string, type: string, summary: string, ago = HOUR) => ({ project, type, summary, ts: NOW - ago });
const input = (over: Partial<CatchUpInput> = {}): CatchUpInput => ({ since: NOW - 10 * HOUR, now: NOW, events: [], cards: [], ...over });

describe("Jarvis's catch-up", () => {
  it("says nothing on the first talk ever, or when nothing happened", () => {
    expect(jarvisCatchUp(input({ since: null, events: [ev("acme/widgets", "pr.merged", "pull request #41 merged")] }))).toBeNull();
    expect(jarvisCatchUp(input({ events: [ev("acme/widgets", "status", "running → idle")] }))).toBeNull();
    // Before the last talk: not news.
    expect(jarvisCatchUp(input({ events: [ev("acme/widgets", "pr.merged", "pull request #41 merged", 11 * HOUR)] }))).toBeNull();
  });

  it("puts what waits on the owner first, then what broke, then what shipped", () => {
    const c = jarvisCatchUp(
      input({
        events: [
          ev("acme/widgets", "pr.merged", "pull request #41 merged (squash): reviewed, green, no conflicts"),
          ev("acme/widgets", "pr.merged", "pull request #43 merged"),
          ev("acme/gadgets", "pr.merged", "pull request #7 merged"),
          ev("acme/widgets", "deploy.live", "pull request #41 is live: deploy 9 finished 4 min after the merge"),
          ev("acme/gadgets", "deploy.failed", "deploy 12 failed carrying #7: https://example.com/run/12"),
          ev("acme/widgets", "pr.red", "checks on pull request #44 turned red", 3 * HOUR),
          ev("acme/widgets", "pr.red", "checks on pull request #45 turned red", 3 * HOUR),
          ev("acme/widgets", "pr.green", "checks on pull request #45 are green", 2 * HOUR),
          ev("acme/widgets", "issues.park", "#12 parked: waits for pkg 1.2.3 on the registry"),
          ev("acme/gadgets", "issues.unpark", "ENG-9 queued to build again: the date came"),
        ],
        cards: [
          { project: "acme/widgets", kind: "ask", ts: NOW - HOUR },
          { project: "acme/gadgets", kind: "plan", ts: NOW - HOUR },
          { project: "acme/widgets", kind: "blocked", ts: NOW - HOUR },
          // Open since before the last talk: the owner heard of it then.
          { project: "acme/widgets", kind: "ask", ts: NOW - 20 * HOUR },
        ],
      }),
    )!;
    expect(c.lines).toEqual([
      "Two new questions wait for you, on widgets and gadgets.",
      "A deploy failed on gadgets.",
      "Pull request 44 on widgets turned red.",
      "One run got stuck, on widgets.",
      "Pull requests 41 and 43 on widgets, and pull request 7 on gadgets merged, and one deploy went live.",
      "Issue 12 on widgets was parked.",
      "ENG-9 on gadgets came back to the queue.",
    ]);
    expect(catchUpSpoken(c)).toBe("Since we last talked, two new questions wait for you, on widgets and gadgets. A deploy failed on gadgets. Pull request 44 on widgets turned red.");
    expect(catchUpBrief(c)).toMatch(/^## Since the owner's last talk \(.+\)\nTwo new questions/);
  });

  it("looks back a week at most, and shortens long lists", () => {
    const c = jarvisCatchUp(input({ since: NOW - 30 * 24 * HOUR, events: ["1", "2", "3", "4", "5"].map((n) => ev("acme/widgets", "pr.merged", `pull request #${n} merged`)) }))!;
    expect(c.since).toBe(NOW - CATCHUP_WINDOW_MS);
    expect(c.lines).toEqual(["Pull requests 1, 2 and three more on widgets merged."]);
  });

  it("opens the greeting with the salute, at most three sentences, then a question; the brief carries it all", () => {
    const c = jarvisCatchUp(input({ events: [ev("acme/widgets", "pr.merged", "pull request #41 merged")] }))!;
    expect(jarvisGreeting({ kind: "moving", text: "Moving" }, "Alex", 9, c)).toBe("Good morning, Alex. Since we last talked, pull request 41 on widgets merged. Where do you want to start?");
    expect(jarvisGreeting({ kind: "moving", text: "Moving" }, "Alex", 9, null)).toBe("Good morning, Alex. Everything is moving. What do you want to know?");
    const brief = jarvisBrief({ now: NOW, sentence: { kind: "moving", text: "Moving" }, limit: null, machine: { live: 0, cap: 2, tokens: { fresh: 0, cached: 0 }, problems: [] }, projects: [], cards: [], snoozed: 0, digest: null, catchUp: c });
    expect(brief).toContain("## Since the owner's last talk");
    expect(brief).toContain("Pull request 41 on widgets merged.");
  });
});

/** The API over one project, Jarvis on, ElevenLabs answered from memory. */
function setup() {
  const db = new Db(":memory:");
  const music: boolean[] = [];
  let home: HomeConfig = { maxAgents: 3, port: 4700, projects: [], hues: {}, teams: {}, accounts: [], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: false, at: "08:30, 18:30" }, jarvis: { on: true, agentId: "agent_test_123" }, phone: { on: false, server: "https://ntfy.sh" } };
  const project: Served = {
    project: "acme/widgets",
    repo: "/src/widgets",
    baseBranch: "main",
    config: ConfigSchema.parse({ agent: { permissions: "auto" } }),
    tracker: {} as Tracker,
    codeHost: {} as CodeHost,
    runs: { mergeQueue: async () => [], mergeLineView: () => [], parks: () => [] } as unknown as RunManager,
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
    music: async (hold) => (music.push(hold), true),
  });
  const headers = { host: "127.0.0.1:4700", "x-shogun-token": "test-token" };
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = (path: string) => app.request(path, { headers });
  return { db, post, get, music, app, setHome: (h: Partial<HomeConfig["jarvis"]>) => void (home = { ...home, jarvis: { ...home.jarvis, ...h } }) };
}

describe("the music held for a talk", () => {
  it("holds it and lets it go for a talk from this machine, never from afar or once off", async () => {
    const { post, music, app, setHome } = setup();
    expect(await (await post("/api/jarvis/music", { hold: true })).json()).toEqual({ held: true });
    await post("/api/jarvis/music", { hold: false });
    expect(music).toEqual([true, false]);
    // A talk starting or ending says nothing to the music: the page asks around the microphone.
    await post("/api/jarvis/session", {});
    await post("/api/jarvis/ended", {});
    expect(music).toEqual([true, false]);
    await app.request("/api/jarvis/music", { method: "POST", headers: { host: "mac.example.com", "x-shogun-token": "test-token", "content-type": "application/json" }, body: JSON.stringify({ hold: true }) });
    setHome({ music: false });
    expect(await (await post("/api/jarvis/music", { hold: true })).json()).toEqual({ held: false });
    expect(music).toEqual([true, false]);
  });
});

describe("the catch-up through the API", () => {
  it("records when a talk was live and opens the next new talk with what changed since", async () => {
    const { db, post, get } = setup();
    const first = (await (await post("/api/jarvis/session", {})).json()) as { greeting: string; brief: string };
    expect(first.greeting).not.toContain("Since we last talked");
    expect(Number(db.setting(LAST_TALK))).toBeGreaterThan(0);

    // The page says when the talk ended.
    db.setSetting(LAST_TALK, "1");
    expect((await post("/api/jarvis/ended", {})).status).toBe(200);
    expect(Number(db.setting(LAST_TALK))).toBeGreaterThan(1);
    // Say it ended an hour ago, and a pull request merged since.
    db.setSetting(LAST_TALK, String(Date.now() - HOUR));
    db.addEvent("acme/widgets", null, "shogun", "pr.merged", "pull request #41 merged (squash): reviewed, green, no conflicts");

    // A resumed talk says no catch-up.
    const resumed = (await (await post("/api/jarvis/session", { resume: true })).json()) as { greeting: string };
    expect(resumed.greeting).not.toContain("Since we last talked");

    db.setSetting(LAST_TALK, String(Date.now() - HOUR));
    const next = (await (await post("/api/jarvis/session", {})).json()) as { greeting: string; brief: string };
    expect(next.greeting).toContain("Since we last talked, pull request 41 on widgets merged.");
    expect(next.brief).toContain("## Since the owner's last talk");
    // The brief asked for while the talk goes on keeps it, and marks the talk live.
    db.setSetting(LAST_TALK, "1");
    const again = (await (await get("/api/jarvis/brief")).json()) as { brief: string };
    expect(again.brief).toContain("Pull request 41 on widgets merged.");
    expect(Number(db.setting(LAST_TALK))).toBeGreaterThan(1);
  });
});
