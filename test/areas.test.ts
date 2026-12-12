import { describe, expect, it } from "vitest";
import { touchedFiles } from "../src/adapters/touched.ts";
import { apartFor, noteApart, TouchedCache } from "../src/apart.ts";
import { ConfigSchema } from "../src/config.ts";
import { type Apart, APART_MAX_MINUTES, apartWords, areasKey, areasOfFiles, areasOfIssue, crowdedBy, pathArea, sameArea, sinceKey, waitedOut } from "../src/core/areas.ts";
import { Db } from "../src/core/db.ts";
import { planDispatch, shareCap } from "../src/core/dispatcher.ts";
import type { Lane } from "../src/core/lanes.ts";
import type { Issue } from "../src/core/types.ts";

const P = "acme/widgets";
const LANES: Lane[] = [{ name: "db", paths: ["packages/db/migrations/*"] }];
const NOW = Date.UTC(2026, 9, 8, 12);
const MIN = 60_000;
const issue = (id: number, body = "", labels: string[] = ["ready"]): Issue => ({ id: String(id), title: `Issue ${id}`, body, url: `https://github.com/acme/widgets/issues/${id}`, labels });
const apart = (over: Partial<Apart> = {}): Apart => ({ busy: [], areas: {}, since: {}, now: NOW, maxWaitMs: APART_MAX_MINUTES * MIN, ...over });
const plan = (ready: Issue[], a: Apart, over: Partial<Parameters<typeof planDispatch>[0]> = {}) => planDispatch({ mode: "live", cap: 3, ready, live: a.busy.map((b) => b.issue), apart: a, ...over });

describe("an area", () => {
  it("of a file is its first two folders, and nobody's at the repository's root", () => {
    expect(pathArea("apps/web/src/pages/a.tsx")).toBe("apps/web");
    expect(pathArea("src/main.ts")).toBe("src");
    expect(pathArea("./src/core/runs.ts")).toBe("src/core");
    expect(pathArea("pnpm-lock.yaml")).toBeNull();
  });

  it("of a worktree's changed files is their folders and the lanes they touch", () => {
    expect(areasOfFiles(["apps/web/a.tsx", "apps/web/b.tsx", "packages/db/migrations/1.sql", "README.md"], LANES)).toEqual(["lane:db", "apps/web", "packages/db"]);
    expect(areasOfFiles(null, LANES)).toEqual([]);
  });

  it("of an issue is the lanes its plan names, its area labels and the folders of the paths it names in backticks", () => {
    expect(areasOfIssue(issue(1, "Change `apps/web/src/pages/a.tsx` and the folder `packages/ai`.\nlane: db\nSee owner/repo and src/core too.", ["ready", "area:Billing", "Area/checkout"]), LANES)).toEqual(["lane:db", "area:billing", "area:checkout", "apps/web", "packages/ai"]);
    expect(areasOfIssue(issue(2, "nothing named"), LANES)).toEqual([]);
  });

  it("is the same place when equal or one folder is inside the other; a lane or a label only matches itself", () => {
    expect(sameArea("apps/web", "apps/web")).toBe(true);
    expect(sameArea("src", "src/core")).toBe(true);
    expect(sameArea("src/core", "src/web")).toBe(false);
    expect(sameArea("apps/web", "apps/website")).toBe(false);
    expect(sameArea("lane:db", "lane:db")).toBe(true);
    expect(sameArea("area:db", "lane:db")).toBe(false);
  });

  it("is crowded by the first live builder in it, never by the issue's own run", () => {
    const busy = [{ issue: "41", areas: ["apps/web"] }, { issue: "42", areas: ["lane:db"] }];
    expect(crowdedBy("50", ["packages/ai", "apps/web"], busy)).toEqual({ issue: "41", area: "apps/web" });
    expect(crowdedBy("41", ["apps/web"], busy)).toBeNull();
    expect(crowdedBy("50", ["packages/ai"], busy)).toBeNull();
    expect(apartWords({ issue: "41", area: "apps/web" })).toBe("waits while #41 builds in apps/web: other work goes first");
    expect(apartWords({ issue: "ENG-12", area: "lane:db" })).toBe("waits while ENG-12 builds in the db lane: other work goes first");
  });
});

describe("builders kept apart at dispatch", () => {
  const busy = [{ issue: "41", areas: ["apps/web"] }];
  const areas = { "50": ["apps/web"], "51": ["packages/ai"], "52": [], "53": ["apps/web/src"] };

  it("starts the issue no builder is near first, and says why the other waits", () => {
    // One place free: #50 is the older, but a builder is in its area and #51 is ready.
    const p = plan([issue(50), issue(51)], apart({ busy, areas }), { cap: 2 });
    expect(p.start.map((i) => i.id)).toEqual(["51"]);
    expect(p.waiting.find((w) => w.issue.id === "50")).toMatchObject({ reason: "waits while #41 builds in apps/web: other work goes first", wait: { to: "build", now: { kind: "area", by: "41" } } });
  });

  it("never holds the only ready work, nor an issue while a place is left after the others", () => {
    expect(plan([issue(50)], apart({ busy, areas }), { cap: 2 }).start.map((i) => i.id)).toEqual(["50"]);
    // Two places free: the clear one first, then the crowded one takes what is left.
    const p = plan([issue(50), issue(51)], apart({ busy, areas }));
    expect(p.start.map((i) => i.id)).toEqual(["51", "50"]);
    expect(p.waiting.filter((w) => w.issue.id !== "41")).toEqual([]);
  });

  it("says the cap when nothing went ahead of it", () => {
    // Only crowded issues are ready: the older one starts, the other waits for a place, as it always did.
    const p = plan([issue(50), issue(53)], apart({ busy, areas }), { cap: 2 });
    expect(p.start.map((i) => i.id)).toEqual(["50"]);
    expect(p.waiting.find((w) => w.issue.id === "53")!.wait!.now).toEqual({ kind: "cap", cap: 2 });
  });

  it("counts the builds started on the same pass, and never holds a plan", () => {
    // No builder is live: #50 starts, and #51, in its area, lets #52 go first.
    const p = plan([issue(50), issue(51), issue(52)], apart({ areas: { "50": ["apps/web"], "51": ["apps/web/src"], "52": [] } }), { cap: 2 });
    expect(p.start.map((i) => i.id)).toEqual(["50", "52"]);
    expect(p.waiting.find((w) => w.issue.id === "51")!.wait!.now).toMatchObject({ kind: "area", by: "50" });
    const planned = planDispatch({ mode: "live", cap: 2, ready: [], toPlan: [issue(50)], live: ["41"], apart: apart({ busy, areas }) });
    expect(planned.start.map((i) => i.id)).toEqual(["50"]);
  });

  it("stops passing an issue over once it waited the most it may", () => {
    const waited = apart({ busy, areas, since: { "50": NOW - 121 * MIN } });
    expect(waitedOut("50", waited)).toBe(true);
    expect(waitedOut("50", apart({ since: { "50": NOW - 30 * MIN } }))).toBe(false);
    expect(waitedOut("51", waited)).toBe(false);
    expect(plan([issue(50), issue(51)], waited, { cap: 2 }).start.map((i) => i.id)).toEqual(["50"]);
  });

  it("leaves the other holds as they were, and nothing changes without it", () => {
    const blocked = { ...issue(50), blockedBy: ["7"] };
    expect(plan([blocked, issue(51)], apart({ busy, areas }), { cap: 2 }).waiting.find((w) => w.issue.id === "50")!.wait!.now).toEqual({ kind: "blockers", ids: ["7"] });
    expect(planDispatch({ mode: "live", cap: 2, ready: [issue(50), issue(51)], live: ["41"] }).start.map((i) => i.id)).toEqual(["50"]);
    // The machine's cap cuts the crowded one first: it is last in the project's own order.
    const own = plan([issue(50), issue(51)], apart({ busy, areas }));
    expect(shareCap(2, [{ project: P, live: 1, plan: own }]).get(P)!.start.map((i) => i.id)).toEqual(["51"]);
  });
});

describe("the daemon's side", () => {
  it("is on by default, two hours at most, and a project turns it off", () => {
    expect(ConfigSchema.parse({}).dispatch.apart).toEqual({ on: true, maxWaitMinutes: 120 });
    expect(ConfigSchema.parse({ dispatch: { apart: { on: false } } }).dispatch.apart.on).toBe(false);
  });

  it("reads the worktree's changed files with git alone: committed, uncommitted and new; null when git answers nothing", async () => {
    const calls: string[][] = [];
    const files = await touchedFiles("/w", "main", async (args) => {
      calls.push(args);
      return args[0] === "ls-files" ? { ok: true, stdout: "apps/web/new.tsx\n" } : args.includes("HEAD") && args.length === 3 ? { ok: true, stdout: "src/a.ts\n" } : { ok: true, stdout: "src/a.ts\nsrc/b.ts\n" };
    });
    expect(files).toEqual(["src/a.ts", "src/b.ts", "apps/web/new.tsx"]);
    expect(calls[0]).toEqual(["diff", "--name-only", "origin/main...HEAD"]);
    expect(await touchedFiles("/w", "main", async () => ({ ok: false, stdout: "" }))).toBeNull();
  });

  it("knows a live builder by its issue's areas kept at its start and by what its worktree changed, read once a minute", async () => {
    const db = new Db(":memory:");
    let reads = 0;
    const cache = new TouchedCache(async () => (reads++, ["apps/web/a.tsx"]));
    db.setSetting(areasKey(P, "41"), JSON.stringify(["area:billing"]));
    db.setSetting(areasKey(P, "9"), JSON.stringify(["src"]));
    db.setSetting(sinceKey(P, "50"), String(NOW - 5 * MIN));
    db.setSetting(sinceKey(P, "8"), String(NOW - 5 * MIN));
    const input = { db, project: P, config: { on: true, maxWaitMinutes: 120 }, lanes: LANES, baseBranch: "main", ready: [issue(50, "`apps/web/x.ts`")], builders: [{ id: "r1", issue: "41", workdir: "/w" }], held: ["41"], cache, now: NOW };
    const a = (await apartFor(input))!;
    expect(a.busy).toEqual([{ issue: "41", areas: ["area:billing", "apps/web"] }]);
    expect(a.areas).toEqual({ "50": ["apps/web"] });
    expect(a.since).toEqual({ "50": NOW - 5 * MIN });
    // What was kept for issues that left the queue, or have no run any more, is forgotten.
    expect(db.setting(sinceKey(P, "8"))).toBeNull();
    expect(db.setting(areasKey(P, "9"))).toBeNull();
    await apartFor({ ...input, now: NOW + 30_000 });
    expect(reads).toBe(1);
    await apartFor({ ...input, now: NOW + 61_000 });
    expect(reads).toBe(2);
    expect(await apartFor({ ...input, config: { on: false, maxWaitMinutes: 120 } })).toBeUndefined();
    expect(db.setting(sinceKey(P, "50"))).toBeNull();
    db.close();
  });

  it("notes an issue passed over once, with an event, and keeps the areas of what a live pass starts", () => {
    const db = new Db(":memory:");
    const a = apart({ busy: [{ issue: "41", areas: ["apps/web"] }], areas: { "50": ["apps/web"], "51": ["packages/ai"] } });
    const p = plan([issue(50), issue(51)], a, { cap: 2 });
    noteApart(db, P, p, a, NOW);
    noteApart(db, P, p, a, NOW + MIN);
    expect(db.setting(sinceKey(P, "50"))).toBe(String(NOW));
    expect(db.setting(areasKey(P, "51"))).toBe('["packages/ai"]');
    expect(db.events(10, P).filter((e) => e.type === "dispatch.apart").map((e) => e.summary)).toEqual(["#50 waits while #41 builds in apps/web: other work goes first, for 120 min at most"]);
    // A dry run keeps nothing.
    const dry = new Db(":memory:");
    noteApart(dry, P, { ...p, mode: "dry" }, a, NOW);
    expect(dry.setting(sinceKey(P, "50"))).toBeNull();
    db.close();
    dry.close();
  });
});
