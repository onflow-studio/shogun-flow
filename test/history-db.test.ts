import { describe, expect, it } from "vitest";
import { Db } from "../src/core/db.ts";
import type { Run } from "../src/core/types.ts";
import { joinPages, olderAfterRefresh } from "../src/web/History.tsx";

const P = "acme/widgets";
const base: Run = {
  id: "r1", project: P, issue: "1", title: "Issue 1", url: "https://example.com/acme/widgets/issues/1", role: "builder", role_version: "v1", agent: "claude",
  status: "done", stage: null, pr: null, branch: "shogun/1", workdir: "/tmp/x", session: "s1", session_id: null, resumes: 0, resumed_at: null,
  last_message: null, outcome: "ready", started_at: 0, ended_at: 0, last_event_at: 0, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null,
  tokens_in: 0, tokens_out: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null, account: null,
};

/** 3,000 fictional runs: 1,500 issues, a builder and a reviewer each, issue 1 the oldest; issue 1500's reviewer still at work, issue 3 about the login page. */
function seeded(): Db {
  const db = new Db(":memory:");
  for (let i = 1; i <= 1500; i++) {
    const at = 1_000_000 + i * 10_000;
    db.insertRun({ ...base, id: `b${i}`, issue: String(i), title: i === 3 ? "Fix the login page" : `Widget change number ${i}`, started_at: at, ended_at: at + 1000, last_event_at: at + 1000 });
    const live = i === 1500;
    db.insertRun({ ...base, id: `v${i}`, issue: String(i), title: i === 3 ? "Fix the login page" : `Widget change number ${i}`, role: "reviewer", status: live ? "working" : "done", outcome: live ? null : "ok", started_at: at + 2000, ended_at: live ? null : at + 3000, last_event_at: at + 3000 });
  }
  return db;
}

describe("history at scale", () => {
  it("reads the first page fast, finds an old issue by search, and pages back to the first run", () => {
    const db = seeded();
    const t = performance.now();
    const first = db.historyPage(P);
    expect(performance.now() - t).toBeLessThan(250);
    expect(first.more).toBe(true);
    expect(new Set(first.runs.map((r) => r.issue)).size).toBe(50);
    expect(first.runs[0]!.issue).not.toBe("1");
    expect(first.live.map((r) => r.id)).toEqual(["v1500"]);

    expect(db.historyPage(P, { q: "LOGIN" }).runs.map((r) => r.id)).toEqual(["b3", "v3"]);
    expect([...new Set(db.historyPage(P, { q: "#7" }).runs.map((r) => r.issue))]).toEqual(["7"]);
    expect(new Set(db.historyPage(P, { q: "7" }).runs.map((r) => r.issue)).size).toBe(50);
    expect(db.historyPage(P, { q: "nothing like this" })).toEqual({ runs: [], live: [], more: false, next: null });

    const seen = new Set<string>();
    let page = first;
    let pages = 1;
    for (const r of page.runs) seen.add(r.issue);
    while (page.more) {
      page = db.historyPage(P, { before: page.next });
      pages++;
      const issues = new Set(page.runs.map((r) => r.issue));
      for (const issue of issues) expect(seen.has(issue)).toBe(false);
      for (const issue of issues) seen.add(issue);
    }
    expect(pages).toBe(30);
    expect(seen.size).toBe(1500);
    expect(page.runs.map((r) => r.id)).toContain("b1");
  });

  it("joins the pages, leaving out of older pages an issue a newer one holds", () => {
    const r = (id: string, issue: string) => ({ ...base, id, issue, touches: 0 });
    const joined = joinPages({ runs: [r("a", "2")], live: [], more: true, next: "x" }, [{ runs: [r("b", "2"), r("c", "1")], live: [], more: false, next: null }]);
    expect(joined.runs.map((x) => x.id)).toEqual(["a", "c"]);
  });

  it("drops the older pages when a new issue on top moves the first page's end, so none falls between", () => {
    const r = (id: string, issue: string) => ({ ...base, id, issue, touches: 0 });
    const first = { runs: [r("a1", "51"), r("a50", "2")], live: [], more: true, next: "2" };
    const older = [{ runs: [r("a51", "1")], live: [], more: false, next: null }];
    // A new issue (52) finishes: the first page now ends one issue earlier, and issue 2 is on neither page.
    const moved = { runs: [r("n", "52"), r("a1", "51")], live: [], more: true, next: "51" };
    expect(olderAfterRefresh(first, moved, older)).toEqual([]);
    expect(olderAfterRefresh(first, { ...first }, older)).toBe(older);
    expect(olderAfterRefresh(null, moved, [])).toEqual([]);
  });
});

