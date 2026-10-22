import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Run } from "../src/core/types.ts";
import type { MergeItem, MergedPr } from "../src/web/api.ts";
import { LiveRow } from "../src/web/Development.tsx";
import { DONE_PAGE, MergedList, MergedRow } from "../src/web/Done.tsx";
import { ENDINGS as OUTCOMES } from "../src/core/outcome.ts";
import { EndedRow, IssueRow } from "../src/web/History.tsx";
import { historyIssues, outcomeChip } from "../src/web/history.ts";
import { pageStage } from "../src/web/hues.ts";
import { ItemRow } from "../src/web/Inbox.tsx";
import { inboxItem } from "../src/inbox.ts";
import { PrRow } from "../src/web/Merge.tsx";
import { HUES } from "../src/web/ui.tsx";

const css = readFileSync(new URL("../src/web/index.css", import.meta.url), "utf8");
const NOW = Date.UTC(2026, 9, 9, 12);
const noop = () => {};
const run = (over: Partial<Run> = {}): Run => ({
  id: "r1",
  project: "acme/widgets",
  issue: "7",
  title: "Add a health endpoint",
  url: "https://example.com/acme/widgets/issues/7",
  role: "builder",
  role_version: "v1",
  agent: "claude",
  status: "working",
  stage: null,
  pr: null,
  branch: "shogun/7",
  workdir: "/tmp/x",
  session: "s1",
  session_id: null,
  resumes: 0,
  resumed_at: null,
  last_message: null,
  outcome: null,
  started_at: NOW - 60_000,
  ended_at: null,
  last_event_at: NOW,
  cleaned_at: null,
  merged_at: null,
  pr_closed_at: null,
  head: null,
  tokens_in: 0,
  tokens_out: 0,
  tokens_cache_read: 0,
  tokens_cache_write: 0,
  model: null,
  account: null,
  ...over,
});

describe("the page header", () => {
  it("gives each stage page its stage, and no other page one", () => {
    expect(pageStage("planning")).toBe("planning");
    expect(pageStage("development")).toBe("building");
    expect(pageStage("merge")).toBe("ready");
    expect(pageStage("done")).toBe("merged");
    for (const v of ["home", "inbox", "history", "team", "settings"]) expect(pageStage(v)).toBeNull();
  });
});

describe("development", () => {
  const row = (over: Partial<Run>) => renderToStaticMarkup(h(LiveRow, { run: run(over), open: false, compact: false, roleIndex: 2, now: NOW, onError: noop }));

  it("lights a working run in its role's hue, its orb lit", () => {
    const html = row({});
    expect(html).toContain("flow-edge");
    expect(html).toContain(`--hue:${HUES[2]}`);
    expect(html).toContain("orb-lit");
  });

  it("glows a run waiting for the owner in the signal, without the moving edge", () => {
    const html = row({ status: "waiting" });
    expect(html).toContain("glow-signal");
    expect(html).toContain("--hue:var(--color-signal)");
    expect(html).not.toContain("flow-edge");
  });
});

describe("merge", () => {
  const item = (over: Partial<MergeItem> = {}): MergeItem => ({ issue: "7", title: "Add a health endpoint", url: "https://example.com/acme/widgets/issues/7", run: "r1", role: "builder", pr: 12, prUrl: null, review: { verdict: "ok", reason: null }, checks: "green", mergeable: true, held: false, reverts: null, auto: "auto-merge is off", refused: null, doing: null, queued: false, files: 2, at: NOW, ...over });
  const row = (over: Partial<MergeItem> = {}) => renderToStaticMarkup(h(PrRow, { item: item(over), method: "squash", holdLabel: "hold", now: NOW, reviewerIndex: 1, onMerged: noop, onError: noop }));

  it("shows the checks as pills in their colour, a pending one moving", () => {
    expect(row()).toContain("--hue:var(--color-stage-merged)");
    expect(row({ checks: "red" })).toContain("--hue:var(--color-danger)");
    expect(row({ checks: "pending" })).toMatch(/pill flow-border/);
    expect(row()).not.toContain("flow-border");
  });

  it("says the verdict in the reviewer's hue", () => {
    expect(row()).toContain(`color:${HUES[1]}`);
    expect(row({ review: { verdict: "none", reason: null } })).not.toContain(`color:${HUES[1]}`);
  });

  it("marks a revert", () => {
    expect(row({ reverts: 41 })).toContain("revert of #41");
    expect(row()).not.toContain("revert of");
  });

  it("says next to a held or unreviewed pull request that the click merges it anyway", () => {
    expect(row()).not.toContain("data-overrides");
    expect(row({ held: true })).toContain("your click merges it though it&#x27;s held");
    expect(row({ held: true, review: { verdict: "none", reason: null } })).toContain("though it&#x27;s held and it&#x27;s not reviewed");
    expect(row({ review: { verdict: "changes", reason: null } })).toContain("though the reviewer asks for changes");
    expect(row({ review: { verdict: "none", reason: null }, reverts: 41 })).not.toContain("data-overrides");
    expect(row({ held: true, refused: "checks red", checks: "red" })).not.toContain("data-overrides");
  });

  it("lights the merge button only when it can merge", () => {
    expect(row()).toContain("btn-flow");
    expect(row({ refused: "checks red", checks: "red" })).not.toContain("btn-flow");
  });

  it("shows why no checks ran and keeps the owner's merge enabled", () => {
    for (const noChecks of ["no checks in this repository", "no checks ran"]) {
      const html = row({ checks: "none", noChecks });
      expect(html).toContain(noChecks);
      expect(html).toContain("btn-flow");
      expect(html).not.toContain("cannot merge");
    }
  });
});

describe("done", () => {
  const pr = (mergedAgo: number): MergedPr => ({ project: "acme/widgets", issue: "7", title: "Add a health endpoint", url: "https://example.com/acme/widgets/issues/7", pr: 12, merged_at: NOW - mergedAgo, run_id: "r1", touches: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, auto: false, reverts: null, reverted_by: null });

  it("shows the merged pull requests a page at a time, older on request", () => {
    const many = Array.from({ length: DONE_PAGE + 3 }, (_, i) => ({ ...pr(120_000 + i), pr: 100 + i }));
    const first = renderToStaticMarkup(h(MergedList, { prs: many }));
    expect(first.match(/class="row /g)).toHaveLength(DONE_PAGE);
    expect(first).toContain(">older<");
    const few = renderToStaticMarkup(h(MergedList, { prs: many.slice(0, 3) }));
    expect(few.match(/class="row /g)).toHaveLength(3);
    expect(few).not.toContain(">older<");
  });

  it("marks a merged row green, and a merge in the last minute glows", () => {
    const fresh = renderToStaticMarkup(h(MergedRow, { item: pr(10_000), now: NOW }));
    expect(fresh).toContain("background:var(--color-stage-merged)");
    expect(fresh).toContain("afterglow-merged");
    expect(renderToStaticMarkup(h(MergedRow, { item: pr(120_000), now: NOW }))).not.toContain("afterglow-merged");
  });

  it("offers a revert, and says when one is open or the row is a revert itself", () => {
    expect(renderToStaticMarkup(h(MergedRow, { item: pr(120_000), now: NOW, onError: noop }))).toContain(">revert<");
    const reverted = renderToStaticMarkup(h(MergedRow, { item: { ...pr(120_000), reverted_by: 43 }, now: NOW, onError: noop }));
    expect(reverted).toContain("reverted in #43");
    expect(reverted).not.toContain(">revert<");
    const revert = renderToStaticMarkup(h(MergedRow, { item: { ...pr(120_000), reverts: 41 }, now: NOW, onError: noop }));
    expect(revert).toContain("revert of #41");
    expect(revert).not.toContain(">revert<");
  });

  it("says which merges auto-merge made on its own", () => {
    expect(renderToStaticMarkup(h(MergedRow, { item: { ...pr(120_000), auto: true }, now: NOW }))).toContain(">auto-merge<");
    expect(renderToStaticMarkup(h(MergedRow, { item: pr(120_000), now: NOW }))).not.toContain(">auto-merge<");
  });
});

describe("history", () => {
  it("names each outcome in its colour", () => {
    expect(outcomeChip(run({ status: "done", pr: 12, outcome: "review", merged_at: NOW }))).toEqual({ label: "merged", color: "var(--color-stage-merged)" });
    expect(outcomeChip(run({ status: "done", pr: 12, outcome: "review" })).label).toBe("handed over");
    expect(outcomeChip(run({ status: "done", pr: 12, outcome: "ready" })).label).toBe("handed over");
    expect(outcomeChip(run({ status: "done", pr: 12, outcome: "changes" }))).toEqual({ label: "changes asked", color: "var(--color-stage-waiting)" });
    expect(outcomeChip(run({ status: "done", pr: 12, outcome: "ok" })).label).toBe("review ok");
    expect(outcomeChip(run({ status: "failed", outcome: "the build broke" }))).toEqual({ label: "failed", color: "var(--color-danger)" });
    expect(outcomeChip(run({ status: "failed", outcome: "the session is gone, after 2 resumes" })).label).toBe("lost");
    expect(outcomeChip(run({ status: "failed", outcome: "the session ended (exit 1), after 2 resumes" })).label).toBe("lost");
    expect(outcomeChip(run({ status: "stopped", outcome: "stopped by owner" }))).toEqual({ label: "stopped", color: "var(--color-muted)" });
    expect(outcomeChip(run({ status: "stopped", outcome: "stopped by owner", last_message: "BLOCKED: no access to the API" })).label).toBe("blocked");
  });

  it("offers exactly the outcomes rows show, and nothing else", () => {
    expect([...OUTCOMES]).toEqual(["handed over", "merged", "review ok", "changes asked", "to ci-fixer", "blocked", "failed", "stopped", "lost"]);
    const said = [
      run({ status: "done", outcome: "report" }),
      run({ status: "done", outcome: "plan" }),
      run({ status: "done", outcome: "ready", pr: 3, merged_at: NOW }),
      run({ status: "stopped", outcome: "stopped by owner" }),
      run({ status: "failed", outcome: "the session did not start: no tmux" }),
    ].map((r) => outcomeChip(r).label);
    for (const label of said) expect(OUTCOMES).toContain(label);
  });

  it("keeps the role square and the outcome with a run open, so two runs of one issue differ", () => {
    const build = { ...run({ id: "r1", status: "done", pr: 12, outcome: "ready", ended_at: NOW }), touches: 0 };
    const review = { ...run({ id: "r2", role: "reviewer", status: "done", pr: 12, outcome: "changes", ended_at: NOW }), touches: 0 };
    const rows = [build, review].map((r, i) => renderToStaticMarkup(h(EndedRow, { run: r, open: false, compact: true, roleIndex: i, now: NOW })));
    expect(rows[0]).toContain('data-role="builder"');
    expect(rows[1]).toContain('data-role="reviewer"');
    expect(rows[0]).toContain('data-outcome="handed over"');
    expect(rows[1]).toContain('data-outcome="changes asked"');
    expect(rows[1]).toContain('aria-label="run r2, reviewer, changes asked"');
  });

  it("shows a merged issue as one line saying merged", () => {
    const build = { ...run({ id: "r1", status: "done", pr: 12, outcome: "ready", ended_at: NOW - 60_000 }), touches: 0 };
    const review = { ...run({ id: "r2", role: "reviewer", status: "done", pr: 12, outcome: "ok", ended_at: NOW, merged_at: NOW }), touches: 0 };
    const [item] = historyIssues([review, build], [], { role: null, state: null });
    const html = renderToStaticMarkup(h(IssueRow, { item: item!, index: 0, focused: true, now: NOW, onFocus: noop }));
    expect(html).toContain('data-state="merged"');
    expect(html).toContain("pr 12");
    expect(item!.runs).toHaveLength(2);
  });

  it("with a run open, hides the touches and tokens columns and keeps them in the row's tooltip", () => {
    const build = { ...run({ id: "r1", status: "done", pr: 12, outcome: "ready", ended_at: NOW - 60_000, tokens_in: 1000, tokens_out: 500 }), touches: 2 };
    const [item] = historyIssues([build], [], { role: null, state: null });
    const html = renderToStaticMarkup(h(IssueRow, { item: item!, index: 0, focused: false, compact: true, now: NOW, onFocus: noop }));
    expect(html).toContain('2 touches · 1.5k tokens in and out"');
    expect(html.match(/max-md:hidden hidden"/g)).toHaveLength(2);
  });
});

describe("inbox", () => {
  it("shows a row's verb in its colour, the issue's own title and what it is about", () => {
    const card = { id: 1, project: "acme/widgets", run_id: "r1", issue: null, ts: NOW, kind: "ask" as const, question: "Which port?", detail: null, choices: [{ label: "3000" }, { label: "8080" }], recommended: 1, status: "open" as const, answer: null, answered_at: null, triage: null, before: null, run: run() };
    const html = renderToStaticMarkup(h(ItemRow, { item: inboxItem(card), selected: false, fresh: false, named: false, onSelect: noop }));
    expect(html).toContain('data-verb="ANSWER"');
    expect(html).toContain("--hue:var(--color-signal)");
    expect(html).toContain("Add a health endpoint");
    expect(html).toContain("Which port?");
  });
});
