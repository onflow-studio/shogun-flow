import { describe, expect, it } from "vitest";
import { planDispatch } from "../src/core/dispatcher.ts";
import { laneHeld, lanesOf, lanesText, lanesTouched, laneText, laneWait, matchPath, type Lane } from "../src/core/lanes.ts";
import type { Issue } from "../src/core/types.ts";

const LANES: Lane[] = [
  { name: "db", paths: ["packages/db/migrations/*"] },
  { name: "changelog", paths: ["CHANGELOG.md"] },
  { name: "web", paths: ["apps/web/**/*.tsx"] },
];
const issue = (id: number, body = ""): Issue => ({ id: String(id), title: `Issue ${id}`, body, url: `https://github.com/acme/widgets/issues/${id}`, labels: ["ready"] });

describe("serial lanes", () => {
  it("matches paths: * within a segment, ** across, a bare name anywhere", () => {
    expect(matchPath("packages/db/migrations/*", "packages/db/migrations/0042_add_tokens.sql")).toBe(true);
    expect(matchPath("packages/db/migrations/*", "packages/db/migrations/meta/journal.json")).toBe(false);
    expect(matchPath("apps/web/**/*.tsx", "apps/web/components/deep/Button.tsx")).toBe(true);
    expect(matchPath("apps/web/**/*.tsx", "apps/web/lib/util.ts")).toBe(false);
    expect(matchPath("CHANGELOG.md", "docs/CHANGELOG.md")).toBe(true);
    expect(matchPath("CHANGELOG.md", "CHANGELOG.md.bak")).toBe(false);
    expect(matchPath("./src/*.ts", "src/a.ts")).toBe(true);
  });

  it("names the lanes a pull request's files touch, none while the files are unknown", () => {
    expect(lanesTouched(["src/a.ts", "packages/db/migrations/1.sql", "CHANGELOG.md"], LANES)).toEqual(["db", "changelog"]);
    expect(lanesTouched(["src/a.ts"], LANES)).toEqual([]);
    expect(lanesTouched(null, LANES)).toEqual([]);
  });

  it("reads the lanes a plan names, whatever the case, several on one line, unknown ones ignored", () => {
    expect(lanesOf(issue(1, "## Plan\n\nlane: db\n\nSteps…"), LANES)).toEqual(["db"]);
    expect(lanesOf(issue(1, "- Lane: DB, changelog\n- lane: `web`\n- lane: ops"), LANES)).toEqual(["db", "changelog", "web"]);
    expect(lanesOf(issue(1, "no lane here; lane:db inline"), LANES)).toEqual([]);
    expect(lanesOf(issue(1, "lane: db"), [])).toEqual([]);
  });

  it("holds a lane by its lowest open pull request, else by a builder on an issue in it", () => {
    const prs = [
      { pr: 43, issue: "9", files: ["packages/db/migrations/2.sql"] },
      { pr: 41, issue: "7", files: ["packages/db/migrations/1.sql", "CHANGELOG.md"] },
      { pr: 42, issue: "8", files: null },
    ];
    expect(laneHeld(prs, LANES, [{ issue: "12", lanes: ["web"] }])).toEqual([
      { name: "db", pr: 41, issue: "7" },
      { name: "changelog", pr: 41, issue: "7" },
      { name: "web", pr: null, issue: "12" },
    ]);
    expect(laneHeld([], LANES)).toEqual([]);
  });

  it("says why an issue waits, and tells a builder what it holds or waits behind", () => {
    const holds = [{ name: "db", pr: 41, issue: "7" }];
    expect(laneWait(issue(8, "lane: db"), LANES, holds)).toBe("waits for the db lane (#41)");
    expect(laneWait(issue(7, "lane: db"), LANES, holds)).toBeNull();
    expect(laneWait(issue(8, "lane: web"), LANES, holds)).toBeNull();
    expect(laneWait(issue(8, "lane: db"), LANES, [{ name: "db", pr: null, issue: "7" }])).toBe("waits for the db lane (#7)");
    expect(laneText(issue(8, "lane: db"), LANES, holds)).toBe("This issue is in the db lane, held by pull request #41: your pull request merges after it.");
    expect(laneText(issue(7, "lane: db"), LANES, holds)).toBe("This issue is in the db lane: its pull requests merge one at a time, and yours holds it until it merges.");
    expect(laneText(issue(8), LANES, holds)).toBe("");
    expect(lanesText(LANES)).toBe("db: packages/db/migrations/*\nchangelog: CHANGELOG.md\nweb: apps/web/**/*.tsx");
    expect(lanesText([])).toBe("(none)");
  });

  it("the dispatcher starts the issues of a lane one at a time, and holds one behind an open pull request in it", () => {
    const lanes = { lanes: LANES, held: [{ name: "changelog", pr: 41, issue: "7" }] };
    const plan = planDispatch({ mode: "live", cap: 5, ready: [issue(1, "lane: db"), issue(2, "lane: db"), issue(3, "lane: changelog"), issue(4)], live: [], lanes });
    expect(plan.start.map((i) => i.id)).toEqual(["1", "4"]);
    expect(plan.waiting.map((w) => [w.issue.id, w.reason])).toEqual([
      ["2", "waits for the db lane (#1)"],
      ["3", "waits for the changelog lane (#41)"],
    ]);
    // A plan is written in any order: the lane holds only the build.
    expect(planDispatch({ mode: "live", cap: 5, ready: [], toPlan: [issue(5, "lane: db")], live: [], lanes: { lanes: LANES, held: [{ name: "db", pr: 41, issue: "7" }] } }).start.map((i) => i.id)).toEqual(["5"]);
  });
});
