import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import type { RunManager } from "../src/core/runs.ts";
import type { CodeHost, Sessions, Tracker } from "../src/core/types.ts";
import { HomeConfigSchema } from "../src/home.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";
import { insertSpeech } from "../src/web/MicButton.tsx";

function setup() {
  const db = new Db(":memory:");
  const secrets = new SecretStore(join(mkdtempSync(join(tmpdir(), "shogun-transcribe-")), "secrets.json"), {});
  const project: Served = { project: "acme/widgets", repo: "/src/widgets", baseBranch: "main", config: ConfigSchema.parse({}), tracker: {} as Tracker, codeHost: {} as CodeHost, runs: {} as RunManager, roles: () => [], rolesDir: "", phone: { check: () => ({ name: "phone", ok: true, detail: "" }) } as Served["phone"], plan: null };
  let home = HomeConfigSchema.parse({});
  let upstream: Response = Response.json({ text: "hello hola" });
  let sentModel = "";
  const app = makeApi({ token: "test-token", db, sessions: {} as Sessions, projects: () => [project], problems: () => [], mode: () => "dry", setMode: () => {}, machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }), maxAgents: () => 3, home: () => home, saveHome: (next) => { home = HomeConfigSchema.parse(next); }, reserve: async () => {}, secrets, dispatch: async () => {}, reload: async () => {}, changed: () => {}, listeners: new Set(), transcribeFetch: async (_url, init) => { sentModel = String((init?.body as FormData).get("model")); return upstream; } });
  const headers = { host: "127.0.0.1:4700", origin: "http://127.0.0.1:4700", "x-shogun-token": "test-token" };
  const send = (body: BodyInit = "audio", extra: Record<string, string> = {}) => app.request("/api/transcribe", { method: "POST", headers: { ...headers, "content-type": "audio/webm", "x-audio-duration-ms": "1500", ...extra }, body });
  return { db, secrets, send, app, headers, sentModel: () => sentModel, setUpstream: (r: Response) => { upstream = r; }, setModel: (model: string) => { home = HomeConfigSchema.parse({ ...home, transcribe: { model } }); } };
}

describe("board transcription", () => {
  it("hides availability and refuses without the key, then sees one set while running", async () => {
    const t = setup();
    expect((await (await t.app.request("/api/machine", { headers: t.headers })).json() as { transcribe: { available: boolean } }).transcribe.available).toBe(false);
    const refusal = (await (await t.send()).json() as { error: string }).error;
    expect(refusal).toContain("OPENAI_API_KEY");
    expect(refusal).toContain("Settings → Agent");
    t.secrets.set("OPENAI_API_KEY", "sample-key");
    expect((await (await t.app.request("/api/machine", { headers: t.headers })).json() as { transcribe: { available: boolean } }).transcribe.available).toBe(true);
    expect((await t.send()).status).toBe(200);
    expect(t.sentModel()).toBe("gpt-4o-transcribe");
  });

  it("checks type, duration, size and the guard before sending audio upstream", async () => {
    const t = setup(); t.secrets.set("OPENAI_API_KEY", "sample-key");
    expect((await t.send("audio", { "content-type": "text/plain" })).status).toBe(415);
    expect((await t.send("audio", { "x-audio-duration-ms": "120001" })).status).toBe(400);
    expect((await t.send("audio", { "content-length": String(21 * 1024 * 1024) })).status).toBe(413);
    expect((await t.send("")).status).toBe(400);
    expect((await t.app.request("/api/transcribe", { method: "POST", headers: { ...t.headers, "x-shogun-token": "wrong", "content-type": "audio/webm" }, body: "audio" })).status).toBe(403);
  });

  it("uses the configured model, passes upstream errors as plain text, and keeps words out of events", async () => {
    const t = setup(); t.secrets.set("OPENAI_API_KEY", "sample-key"); t.setModel("gpt-4o-transcribe");
    // A failing response is safe to show and is never put in an event.
    t.setUpstream(Response.json({ error: { message: "bad audio" } }, { status: 400 }));
    expect(await (await t.send()).json()).toEqual({ error: "bad audio" });
    t.setUpstream(Response.json({ text: "hello hola" }));
    expect(await (await t.send()).json()).toEqual({ text: "hello hola" });
    const events = t.db.eventsOfType("acme/widgets", "transcribe", 0);
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).toContain("2 s");
    expect(JSON.stringify(events)).not.toMatch(/hello|hola|audio\/webm|sample-key/);
    expect(t.sentModel()).toBe("gpt-4o-transcribe");
  });
});

describe("speech insertion", () => {
  it("adds spaces at the cursor without replacing existing text", () => {
    expect(insertSpeech("beforeafter", 6, "hola")).toEqual({ value: "before hola after", cursor: 12 });
    expect(insertSpeech("Hello, world", 6, "amigo").value).toBe("Hello, amigo world");
    expect(insertSpeech("", 0, "hello").value).toBe("hello");
  });
});
