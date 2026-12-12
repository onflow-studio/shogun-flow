import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ctoCheck } from "../src/checks.ts";
import { decidable, hardLine } from "../src/core/cto.ts";
import { Db } from "../src/core/db.ts";
import { parseRole } from "../src/core/roles.ts";
import type { Card, CtoRecord, Sessions } from "../src/core/types.ts";
import { decisionLines, decisionsDue, digestEventText, digestLines } from "../src/digest.ts";
import { ctoOf, type HomeConfig, HomeConfigSchema } from "../src/home.ts";
import { SecretStore } from "../src/secrets.ts";
import { makeApi } from "../src/server/api.ts";
import { matchesDecision, overruledWords } from "../src/web/Decided.tsx";
import { CTO_SENTENCE } from "../src/web/Machine.tsx";

describe("the machine's switch", () => {
  it("is off by default, and its daily list on once it is", () => {
    const home = HomeConfigSchema.parse({});
    expect(home.cto).toBeUndefined();
    expect(ctoOf(home)).toEqual({ on: false, digest: true });
    expect(ctoOf(HomeConfigSchema.parse({ cto: { on: true } }))).toEqual({ on: true, digest: true });
    expect(ctoOf(HomeConfigSchema.parse({ cto: { on: true, digest: false } }))).toEqual({ on: true, digest: false });
  });

  it("says in one sentence what it decides and what it never does", () => {
    for (const never of ["a secret", "production", "money", "deleting data", "a merge", "what agents may do", "scope"]) expect(CTO_SENTENCE).toContain(never);
  });
});

describe("the gate, on what a builder names", () => {
  it("never reads a card whose detail names a secret the builder needs, with or without a grant to offer", () => {
    const card = { kind: "blocked" as const, question: "the checkout tests need the Stripe key", choices: [], detail: "NEEDS SECRET: STRIPE_API_KEY\nBLOCKED: the checkout tests need the Stripe key" };
    expect(decidable(card, { choices: [], live: true, ask: [] })).toMatchObject({ crosses: "secret" });
    expect(decidable({ ...card, detail: "BLOCKED: lint is red on main" }, { choices: [], live: true, ask: [] })).toBeNull();
  });

  it("knows a variable named like a secret", () => {
    for (const t of ["set STRIPE_API_KEY first", "NPM_TOKEN is missing", "needs AWS_SECRET_ACCESS_KEY", "DATABASE_PASSWORD is empty"]) expect(hardLine(t), t).toBe("secret");
    for (const t of ["SHOGUN_PORTS is set", "the KEY column", "NODE_ENV is test"]) expect(hardLine(t), t).toBeNull();
  });
});

describe("the day's list of decisions", () => {
  const name = (p: string) => p.slice(p.indexOf("/") + 1);

  it("says how many were made for the owner, then one line each with its address", () => {
    const lines = decisionLines(
      [
        { id: 31, project: "acme/widgets", line: "lint is red on main too; told the builder to bring main in" },
        { id: 29, project: "acme/gadgets", line: "the plan for the health endpoint is complete; building it" },
      ],
      name,
    );
    expect(lines).toEqual([
      { text: "2 decisions made for you", href: "#/inbox" },
      { text: "widgets: lint is red on main too; told the builder to bring main in", href: "#/inbox/31" },
      { text: "gadgets: the plan for the health endpoint is complete; building it", href: "#/inbox/29" },
    ]);
    // The board reads each address back from the event.
    expect(digestLines(digestEventText({ lines }))).toEqual(lines);
    expect(decisionLines([{ id: 1, project: "acme/widgets", line: "retried it" }], name)[0]!.text).toBe("1 decision made for you");
    expect(decisionLines([], name)).toEqual([]);
  });

  it("keeps to the digest's length: the rest fold into the last line", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ id: i + 1, project: "acme/widgets", line: `decision ${i + 1}` }));
    const lines = decisionLines(many, name);
    expect(lines).toHaveLength(10);
    expect(lines[0]!.text).toBe("14 decisions made for you");
    expect(lines[9]).toEqual({ text: "widgets: decision 9 and 5 more", href: "#/inbox" });
  });

  it("is due once a day, at the last of the digest's times, only while the CTO and its list are on", () => {
    const at = (h: number, m: number) => new Date(2026, 11, 10, h, m);
    const on = { on: true, digest: true };
    expect(decisionsDue(on, "08:30, 18:30", at(9, 0), null)).toBeNull();
    const slot = decisionsDue(on, "08:30, 18:30", at(18, 31), null);
    expect(slot).not.toBeNull();
    expect(decisionsDue(on, "08:30, 18:30", at(19, 0), slot)).toBeNull();
    expect(decisionsDue({ on: false, digest: true }, "08:30, 18:30", at(18, 31), null)).toBeNull();
    expect(decisionsDue({ on: true, digest: false }, "08:30, 18:30", at(18, 31), null)).toBeNull();
    // Times nobody can read fall back to the default ones.
    expect(decisionsDue(on, "whenever", at(18, 31), null)).not.toBeNull();
  });
});

describe("doctor's line", () => {
  const cto = parseRole("cto.md", "---\nname: cto\non: escalation\nmodel: claude-fable-5-2\n---\nx", "built-in");
  const headless = (agent: string | null) => agent !== "codex";

  it("says off and how to turn it on", () => {
    expect(ctoCheck(false, [cto], [], headless)).toMatchObject({ ok: true, detail: expect.stringContaining("cto.on in ~/.shogun/config.json") });
  });

  it("says on, with the role and what it never decides", () => {
    const check = ctoCheck(true, [cto], [], headless);
    expect(check).toMatchObject({ name: "cto", ok: true });
    expect(check.warn).toBeUndefined();
    expect(check.detail).toContain("cto role (claude-fable-5-2)");
    expect(check.detail).toContain("never a secret");
  });

  it("says when the project opted out, has no such role, or runs it on an agent that cannot read headless", () => {
    expect(ctoCheck(true, [cto], ["cto"], headless).detail).toContain("turned the cto role off");
    expect(ctoCheck(true, [], [], headless)).toMatchObject({ warn: true });
    expect(ctoCheck(true, [{ ...cto, agent: "codex" }], [], headless)).toMatchObject({ warn: true, fix: "run the role on claude" });
  });
});

describe("the board's words", () => {
  it("say plainly when an overrule came too late", () => {
    expect(overruledWords({ answer: "stop the run", at: 1, sent: true, late: null })).toBe("You overruled it: “stop the run”. The session was told.");
    expect(overruledWords({ answer: "stop the run", at: 1, sent: false, late: "pull request #41 is already merged: nothing can be changed here any more. Your answer is kept, and triage and the CTO follow it next time." })).toBe(
      "You overruled it: “stop the run”. Too late to change this one: pull request #41 is already merged: nothing can be changed here any more. Your answer is kept, and triage and the CTO follow it next time.",
    );
  });

  it("search a decision by what was asked, decided and why", () => {
    const d = { line: "told the builder to bring main in", question: "CI is red on lint", answer: "bring main in", why: "it fails on main too", project: "acme/widgets", issue: "7" };
    expect(matchesDecision(d, "")).toBe(true);
    expect(matchesDecision(d, "LINT")).toBe(true);
    expect(matchesDecision(d, "widgets")).toBe(true);
    expect(matchesDecision(d, "deploy")).toBe(false);
  });
});

describe("the API", () => {
  const record: CtoRecord = { verdict: "decided", by: "cto", at: 50, line: "told the builder to bring main in", why: "it fails on main too", checked: ["gh pr checks 41"], confidence: "high", answer: "bring main in" };

  function api() {
    const db = new Db(join(mkdtempSync(join(tmpdir(), "sf-cto-api-")), "shogun.db"));
    const card = db.openCard({ project: "acme/widgets", run_id: null, kind: "blocked", question: "CI is red on lint", choices: [{ label: "bring main in" }, { label: "stop the run" }], status: "pending" });
    db.ctoCard(card.id, record, { open: true });
    db.closeCard(card.id, "answered", "bring main in");
    const other = db.openCard({ project: "acme/widgets", run_id: null, kind: "ask", question: "which helper?" });
    let home: HomeConfig = HomeConfigSchema.parse({ projects: [] });
    const overruled: Array<{ id: number; a: unknown }> = [];
    const runs = {
      decisions: () => db.decisions(["acme/widgets"]).map((c: Card) => ({ ...c, run: null })),
      overrule: async (id: number, a: { option?: number; text?: string }) => {
        if (id !== card.id) throw new Error("this card was not decided by the CTO");
        overruled.push({ id, a });
        db.overruleCard(id, a.text ?? "stop the run", { ...record, overruled: { answer: a.text ?? "stop the run", at: 60, sent: false, late: "the builder's run has ended: nothing is running to change." } });
        return { sent: false, late: "the builder's run has ended: nothing is running to change." };
      },
    };
    const app = makeApi({
      token: "test-token",
      db,
      sessions: {} as Sessions,
      projects: () => [{ project: "acme/widgets", repo: "/tmp/widgets", tracker: {}, codeHost: {}, runs }] as never,
      problems: () => [],
      mode: () => "dry",
      setMode: () => {},
      machine: () => ({ loadPerCore: 0, freeMemory: 1, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }),
      maxAgents: () => 3,
      home: () => home,
      saveHome: (next: HomeConfig) => void (home = next),
      reserve: async () => {},
      secrets: new SecretStore("/nonexistent/secrets.json", {}),
      dispatch: async () => {},
      reload: async () => {},
      changed: () => {},
      listeners: new Set(),
    } as never);
    const headers = { host: "127.0.0.1:4700", "x-shogun-token": "test-token", "content-type": "application/json" };
    const get = (path: string) => app.request(path, { headers });
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
    return { db, card, other, get, post, overruled, home: () => home };
  }

  it("lists what was decided for the owner, with why and what was checked", async () => {
    const { get, card } = api();
    const r = (await (await get("/api/decisions")).json()) as { on: boolean; decisions: Array<Record<string, unknown>> };
    expect(r.on).toBe(false);
    expect(r.decisions).toMatchObject([{ id: card.id, project: "acme/widgets", kind: "blocked", line: "told the builder to bring main in", answer: "bring main in", why: "it fails on main too", checked: ["gh pr checks 41"], choices: ["bring main in", "stop the run"], overruled: null }]);
    expect(((await (await get("/api/decisions?project=acme/gadgets")).json()) as { decisions: unknown[] }).decisions).toEqual([]);
  });

  it("overrules one with the owner's answer and says when it was too late", async () => {
    const { post, card, other, overruled } = api();
    const r = await post(`/api/p/acme%2Fwidgets/cards/${card.id}/overrule`, { text: "stop the run" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ sent: false, late: "the builder's run has ended: nothing is running to change.", decision: { id: card.id, overruled: { answer: "stop the run", sent: false } } });
    expect(overruled).toEqual([{ id: card.id, a: { text: "stop the run" } }]);
    const refused = await post(`/api/p/acme%2Fwidgets/cards/${other.id}/overrule`, { text: "x" });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).toContain("not decided by the CTO");
    expect((await post(`/api/p/acme%2Fwidgets/cards/9999/overrule`, { text: "x" })).status).toBe(404);
  });

  it("the Machine page turns it on for every project, with an event", async () => {
    const { post, get, db, home } = api();
    const r = await post("/api/machine", { cto: { on: true } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { cto: unknown }).cto).toEqual({ on: true, digest: true });
    expect(ctoOf(home())).toEqual({ on: true, digest: true });
    expect(db.events(10).find((e) => e.type === "machine")?.summary).toBe("the CTO on: it decides the routine cards for you for every project");
    expect(((await (await get("/api/decisions")).json()) as { on: boolean }).on).toBe(true);
    await post("/api/machine", { cto: { digest: false } });
    expect(ctoOf(home())).toEqual({ on: true, digest: false });
  });
});
