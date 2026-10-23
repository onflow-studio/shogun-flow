import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { ntfyMessage, ntfySetup, NtfyNotifier, phoneConfig, phoneSetUp, reachesPhone } from "../src/adapters/ntfy.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { STUCK_PHONE_MS } from "../src/core/dispatcher.ts";
import { HomeConfigSchema } from "../src/home.ts";
import { parseRole } from "../src/core/roles.ts";
import { RunManager } from "../src/core/runs.ts";
import { SecretStore } from "../src/secrets.ts";
import type { Card, CardKind, CodeHost, Issue, Run, Sessions, Tracker, Workspace } from "../src/core/types.ts";

const TOPIC = "sample-topic-3f9a";
const run = { id: "r1", project: "acme/widgets", issue: "7", title: "Add a health endpoint" } as Run;
const card = (kind: CardKind, extra: Partial<Card> = {}): Card => ({ id: 1, project: "acme/widgets", run_id: "r1", issue: null, ts: 0, kind, question: "Which path?", detail: "$ cat .env\nTOKEN=abc\n+ a diff line", choices: [], recommended: null, status: "open", answer: null, answered_at: null, triage: null, before: null, ...extra });

/** A fake HTTP call that records what was posted. */
function fakeHttp(status = 200) {
  const posts: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    posts.push({ url: String(url), init: init!, body: JSON.parse(String(init!.body)) as Record<string, unknown> });
    return new Response("", { status });
  }) as typeof fetch;
  return { posts, send };
}

describe("the ntfy notifier", () => {
  it("sends the cards that block a run, never an idle one nor the report of a finished pull request", async () => {
    const http = fakeHttp();
    const notifier = new NtfyNotifier("https://ntfy.sh", TOPIC, http.send);
    const kinds: CardKind[] = ["ask", "permission", "screen", "idle", "blocked", "failed", "report"];
    for (const kind of kinds) await notifier.cardOpened(card(kind), run);
    expect(http.posts.map((p) => p.body.priority)).toEqual([3, 3, 3, 4, 4]);
    expect(ntfyMessage(TOPIC, card("report"), run)).toBeNull();
    expect(ntfyMessage(TOPIC, card("idle"), run)).toBeNull();
  });

  it("never sends the owner's own task, whatever its age: no agent waits on it", async () => {
    const http = fakeHttp();
    const task = card("task", { run_id: null, issue: "120", question: "#120 Rotate the keys\nis yours: an issue labelled human task, which no agent takes." });
    for (const now of [0, STUCK_PHONE_MS * 30]) expect(reachesPhone(task, now)).toBe(false);
    expect(reachesPhone({ ...task, triage: "question" })).toBe(false);
    await new NtfyNotifier("https://ntfy.sh", TOPIC, http.send).cardOpened(task, null);
    expect(http.posts).toEqual([]);
  });

  it("with triage: a card it made a question of and a permission reach the phone; one it handled, noted or still reads does not", () => {
    expect(ntfyMessage(TOPIC, card("blocked", { triage: "question", question: "#7: built, but main is red. Fix main first, or merge anyway?", choices: [{ label: "fix main first" }, { label: "merge anyway" }] }), run)).toMatchObject({ priority: 4, message: "#7: built, but main is red. Fix main first, or merge anyway?\n\na) fix main first\nb) merge anyway" });
    expect(ntfyMessage(TOPIC, card("ask", { triage: "question" }), run)).not.toBeNull();
    expect(ntfyMessage(TOPIC, card("permission"), run)).not.toBeNull();
    expect(ntfyMessage(TOPIC, card("ask", { status: "pending" }), run)).toBeNull();
    expect(ntfyMessage(TOPIC, card("ask", { triage: "handled", status: "answered" }), run)).toBeNull();
    expect(ntfyMessage(TOPIC, card("blocked", { triage: "note", status: "dismissed" }), run)).toBeNull();
    // A report rewritten by triage is still a report: not sent.
    expect(ntfyMessage(TOPIC, card("report", { triage: "question" }), run)).toBeNull();
    // Triage failed or never ran: the card goes through as before.
    expect(ntfyMessage(TOPIC, card("blocked", { triage: "failed" }), run)).toMatchObject({ priority: 4 });
    expect(ntfyMessage(TOPIC, card("ask"), run)).toMatchObject({ priority: 3 });
  });

  it("posts the question, the issue's title and the lettered choices, and nothing of the card's detail", async () => {
    const http = fakeHttp();
    await new NtfyNotifier("https://ntfy.example.com/", TOPIC, http.send).cardOpened(card("ask", { choices: [{ label: "/health (Recommended)", description: "the usual one" }, { label: "/healthz" }], recommended: 0 }), run);
    const [post] = http.posts;
    expect(post!.url).toBe("https://ntfy.example.com");
    expect(post!.init).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
    expect(post!.body).toEqual({ topic: TOPIC, title: "#7 Add a health endpoint", message: "Which path?\n\na) /health (Recommended)\nb) /healthz", priority: 3 });
    expect(String(post!.init.body)).not.toMatch(/TOKEN|diff/);
  });

  it("sends a card without choices as its question alone, with a high priority when the run is blocked", () => {
    expect(ntfyMessage(TOPIC, card("blocked", { question: "the tests need a database" }), run)).toEqual({ topic: TOPIC, title: "#7 Add a health endpoint", message: "the tests need a database", priority: 4 });
  });

  it("sends a permission card as its tool's name, never the command it asks about", () => {
    const permission = card("permission", { question: "allow: Bash: curl -H 'Authorization: Bearer s3cr3t' https://api.example.com", choices: [{ label: "Yes" }, { label: "No" }] });
    expect(ntfyMessage(TOPIC, permission, run)!.message).toBe("a permission is waiting: Bash\n\na) Yes\nb) No");
    expect(ntfyMessage(TOPIC, card("permission", { question: "allow: " }), run)!.message).toBe("a permission is waiting");
  });

  it("fails on an answer that is not ok, without naming the topic", async () => {
    const send = new NtfyNotifier("https://ntfy.sh", TOPIC, fakeHttp(429).send).cardOpened(card("ask"), run);
    await expect(send).rejects.toThrow("https://ntfy.sh answered 429");
    await expect(send).rejects.not.toThrow(TOPIC);
  });

  it("stays off without the topic and says how to turn it on", () => {
    const config = ConfigSchema.parse({}).notify.ntfy;
    expect(config).toEqual({ enabled: true });
    for (const env of [{}, { SHOGUN_NTFY_TOPIC: "  " }]) {
      const off = ntfySetup(config, new SecretStore("/nonexistent/secrets.json", env));
      expect(off.notifier).toBeNull();
      expect(off.check).toMatchObject({ ok: true, detail: expect.stringContaining("export SHOGUN_NTFY_TOPIC") });
    }
  });

  it("is on with the topic, off when the project or the machine says so, and never prints the topic", async () => {
    const http = fakeHttp();
    const machine = HomeConfigSchema.parse({ phone: { server: "https://ntfy.example.com" } }).phone;
    const on = ntfySetup(phoneConfig(machine, ConfigSchema.parse({}).notify.ntfy.enabled), new SecretStore("/nonexistent/secrets.json", { SHOGUN_NTFY_TOPIC: TOPIC }), http.send);
    expect(on.check).toEqual({ name: "phone (ntfy)", ok: true, detail: "on, through https://ntfy.example.com" });
    await on.notifier!.cardOpened(card("ask"), run);
    expect(http.posts[0]).toMatchObject({ url: "https://ntfy.example.com", body: { topic: TOPIC } });

    const off = ntfySetup(ConfigSchema.parse({ notify: { ntfy: { enabled: false } } }).notify.ntfy, new SecretStore("/nonexistent/secrets.json", { SHOGUN_NTFY_TOPIC: TOPIC }));
    expect(off.notifier).toBeNull();
    expect(off.check.detail).toBe("off: this project's cards are turned off in its settings");
    expect(off.check.detail).not.toContain(TOPIC);

    const machineOff = ntfySetup(phoneConfig({ ...machine, on: false }), new SecretStore("/nonexistent/secrets.json", { SHOGUN_NTFY_TOPIC: TOPIC }));
    expect(machineOff.notifier).toBeNull();
    expect(machineOff.check.detail).toBe("off: the phone is turned off for every project, on the machine's settings");
    expect(HomeConfigSchema.safeParse({ phone: { server: "not a url" } }).success).toBe(false);
    expect(HomeConfigSchema.parse({}).phone).toEqual({ on: true, server: "https://ntfy.sh" });
  });

  it("is set up once a topic is set, on the board or in the environment", () => {
    expect(phoneSetUp(new SecretStore("/nonexistent/secrets.json", {}))).toBe(false);
    expect(phoneSetUp(new SecretStore("/nonexistent/secrets.json", { SHOGUN_NTFY_TOPIC: " " }))).toBe(false);
    expect(phoneSetUp(new SecretStore("/nonexistent/secrets.json", { SHOGUN_NTFY_TOPIC: TOPIC }))).toBe(true);
  });
});

describe("a run with a notifier", () => {
  const ISSUE: Issue = { id: "7", title: "Add a health endpoint", body: "", url: "https://github.com/acme/widgets/issues/7", labels: ["ready"] };

  function manager(send: typeof fetch) {
    const db = new Db(":memory:");
    const tracker = { kind: "fake", claim: async () => {}, release: async () => {}, handOver: async () => {}, pr: async () => null, prForBranch: async () => null } as unknown as Tracker;
    const workspace: Workspace = { kind: "fake", prepare: async () => tmpdir(), head: async () => null, release: async () => "removed" };
    const sessions = { start: async () => {}, list: async () => new Map(), capture: async () => "", sendText: async () => {}, sendKeys: async () => {}, kill: async () => {}, attachCommand: () => "" } as Sessions;
    const runs = new RunManager({
      db,
      project: "acme/widgets",
      baseBranch: "main",
      dataDir: mkdtempSync(join(tmpdir(), "shogun-test-")),
      tracker,
      codeHost: tracker as unknown as CodeHost,
      workspace,
      agent: new ClaudeAgent(),
      sessions,
      notifiers: [new NtfyNotifier("https://ntfy.sh", TOPIC, send)],
      roles: () => [parseRole("builder.md", "---\nname: builder\n---\nWork on #{{number}}", "built-in")],
      settings: () => ({ permissions: "auto", model: null, off: ["reviewer"], merge: { auto: false, method: "squash" } }),
      mayStart: () => true,
      hookCommand: (e) => `hook ${e}`,
      guardCommand: "guard",
      env: () => ({}),
      changed: () => {},
    });
    return { db, runs };
  }

  it("sends the card of a blocked run", async () => {
    const http = fakeHttp();
    const { runs } = manager(http.send);
    const started = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(started.id, "Stop", { last_assistant_message: "BLOCKED: the tests need a database" });
    await vi.waitFor(() => expect(http.posts).toHaveLength(1));
    expect(http.posts[0]!.body).toEqual({ topic: TOPIC, title: "#7 Add a health endpoint", message: "the tests need a database", priority: 4 });
  });

  it("writes an event when the send fails, and the run goes on", async () => {
    const { db, runs } = manager((async () => Promise.reject(new Error("fetch failed"))) as typeof fetch);
    const started = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(started.id, "Stop", { last_assistant_message: "BLOCKED: the tests need a database" });
    expect(db.openCards()).toMatchObject([{ kind: "blocked" }]);
    await vi.waitFor(() => expect(db.runEvents(started.id).filter((e) => e.type === "notify.warn")).toMatchObject([{ actor: "ntfy", summary: "the blocked card was not sent: fetch failed" }]));
    expect(db.getRun(started.id)!.status).toBe("idle");
  });

  it("says what the send failed on when it is not an Error", async () => {
    const { db, runs } = manager((async () => Promise.reject("offline")) as typeof fetch);
    const started = await runs.start(ISSUE, "dispatcher");
    await runs.onHook(started.id, "Stop", { last_assistant_message: "BLOCKED: the tests need a database" });
    await vi.waitFor(() => expect(db.runEvents(started.id).filter((e) => e.type === "notify.warn")).toMatchObject([{ summary: "the blocked card was not sent: offline" }]));
  });

  it("sends a stuck issue's card, on no run, only once it is a day old, titled by the issue on its first line", () => {
    const stuck = card("stuck", { run_id: null, issue: "204", ts: 1000, question: "#204 Fix the widget\nwaits for #331, which isn't queued. Queue #331 too, plan it first, or skip the wait?", choices: [{ label: "queue #331 too" }, { label: "plan it first" }, { label: "skip the wait" }] });
    expect(ntfyMessage(TOPIC, stuck, null, 1000 + STUCK_PHONE_MS - 1)).toBeNull();
    expect(ntfyMessage(TOPIC, stuck, null, 1000 + STUCK_PHONE_MS)).toEqual({
      topic: TOPIC,
      title: "#204 Fix the widget",
      message: "waits for #331, which isn't queued. Queue #331 too, plan it first, or skip the wait?\n\na) queue #331 too\nb) plan it first\nc) skip the wait",
      priority: 3,
    });
  });
});
