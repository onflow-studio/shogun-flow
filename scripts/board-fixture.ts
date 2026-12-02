// A board to drive without a daemon: the real API (`makeApi`) over an in-memory database filled with
// fictional work in two projects, serving the built board from dist/web. Nothing runs: the tracker,
// the code host, the workspace and the sessions answer empty. `scripts/cycle-board.ts` drives it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Phone } from "../src/adapters/ntfy.ts";
import { ClaudeAgent } from "../src/adapters/claude.ts";
import { ConfigSchema } from "../src/config.ts";
import { Db } from "../src/core/db.ts";
import { loadRoles } from "../src/core/roles.ts";
import { RunManager } from "../src/core/runs.ts";
import { taskChoices, taskText } from "../src/core/tasks.ts";
import type { HrView, PmChat } from "../src/core/hr.ts";
import type { CodeHost, HrMessage, Issue, Run, Sessions, Tracker, Workspace } from "../src/core/types.ts";
import { digestEventText } from "../src/digest.ts";
import { BUILT_IN_ROLES } from "../src/paths.ts";
import { secretStore } from "../src/secrets.ts";
import { makeApi, type Served } from "../src/server/api.ts";

export const TOKEN = "fixture-token";
export const HOST = "127.0.0.1:4700";
/** Three projects, one per sentence Home can say: widgets asks questions, gadgets moves, tools stalled with nothing to do. */
export const PROJECTS = ["acme/widgets", "acme/gadgets", "acme/tools"];

/** Anything asked of it answers empty: a tracker, code host, workspace or sessions with nothing in them. */
function empty<T>(kind: string): T {
  return new Proxy({ kind } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : async () => []) }) as T;
}

const MIN = 60_000;
const ROLES = ["builder", "reviewer", "ci-fixer", "planner"];

/** Issue titles a real backlog would have, so a screenshot reads like work: the live ones first, then a pool the rest cycle through. */
const TITLES: Record<number, string> = {
  50: "Add rate limiting to the API", 51: "Fix pagination on search", 52: "Export the list as CSV", 53: "Dark mode for the settings page", 54: "Retry failed webhooks",
  80: "Import the gadget catalogue", 81: "Rename the gadget fields",
};
const POOL = [
  "Keep the sort order on refresh", "Show who changed a widget", "Paginate the activity feed", "Speed up the dashboard query", "Validate emails on sign-up",
  "Add keyboard shortcuts to the list", "Cache the catalogue", "Log the slow queries", "Upgrade to React 19", "Fix the flaky upload test",
  "Show an empty state on search", "Let admins invite by link", "Resize images on upload", "Move the settings to tabs", "Add a health check endpoint",
  "Debounce the search box", "Archive old widgets", "Translate the onboarding", "Add an audit log", "Lazy-load the charts",
];
/** `salt` sets each project on its own place in the pool, so two projects never show the same titles side by side. */
export const titleOf = (n: number, salt = 0): string => TITLES[n] ?? POOL[(n + salt) % POOL.length]!;

/** The descriptions of the issues the live agents ask about, as the open card shows them. */
const BODIES: Record<string, string> = {
  "50": "What. Clients that send too many requests get a 429 with a Retry-After header, so one client cannot slow the API for everyone.\n\nDone when. A test shows the 101st request in a minute is refused.",
  "51": "What. Search shows 20 results a page and a next link, and the page you were on survives a refresh.\n\nDone when. The search test pages through 45 results.",
  "52": "What. An Export button on the list downloads what the list shows, with its filters, as CSV.\n\nDone when. The export of a filtered list opens in a spreadsheet with the same rows.",
};

/** The questions the live agents ask, one per open card: what an agent really stops on. */
const QUESTIONS = [
  { question: "Which store should the rate limiter use?", choices: [{ label: "Redis, already in the stack" }, { label: "In memory, per instance" }] },
  { question: "The search test fails on CI but passes here. Fix it in this pull request, or file it?", choices: [{ label: "Fix it here" }, { label: "File it as its own issue" }] },
  { question: "Keep the old CSV columns so existing exports still open?", choices: [{ label: "Keep both" }, { label: "New columns only" }] },
];

function run(project: string, n: number, over: Partial<Run>): Run {
  const now = Date.now();
  return {
    id: `${project.split("/")[1]}-${n}-${over.role ?? "builder"}`, project, issue: String(n), title: titleOf(n, PROJECTS.indexOf(project) * 7), url: `https://github.com/${project}/issues/${n}`, role: "builder", role_version: "v1", agent: "claude", status: "done", stage: null, pr: null,
    branch: `shogun/${n}`, workdir: "/tmp/fixture", session: `sf-${n}`, session_id: null, resumes: 0, resumed_at: null, last_message: "READY PR 1", outcome: "ready", started_at: now - 90 * MIN, ended_at: now - 60 * MIN,
    last_event_at: now, cleaned_at: null, merged_at: null, pr_closed_at: null, head: null, tokens_in: 120_000, tokens_out: 9_000, tokens_cache_read: 800_000, tokens_cache_write: 40_000, model: "sonnet", account: null, ...over,
  };
}

/** Fills a project with `done` finished runs (every third handed over and waiting for the owner, unless `all` merged), `live` working ones, `cards` open cards and ten thousand events. */
function seed(db: Db, project: string, live: number, done: number, cards = 0, all = false): void {
  db.setSetting(`${project}:started`, "yes");
  db.setSetting(`${project}:mode`, "live");
  db.setSetting(`${project}:permissions`, "auto");
  const now = Date.now();
  for (let i = 0; i < done; i++) {
    const n = 100 + i;
    const merged = all || i % 3 !== 0;
    const built = now - (i + 1) * 40 * MIN;
    db.insertRun(run(project, n, { pr: 500 + i, started_at: now - (i + 2) * 40 * MIN, ended_at: built, merged_at: merged ? now - i * 40 * MIN : null }));
    if (i % 2 === 0) db.insertRun(run(project, n, { role: "reviewer", pr: 500 + i, outcome: "ok", last_message: "REVIEW OK", started_at: built + 2 * MIN, ended_at: built + 12 * MIN }));
    // The project that follows its deploys (`all`): the newest merge is deploying, the rest went live 12 minutes after the merge (a failed one would stall the project's sentence, which the fixture keeps moving).
    if (all && merged) {
      const mergedAt = now - i * 40 * MIN;
      const state = i === 0 ? "deploying" : "live";
      db.setShipped({ project, pr: 500 + i, merged_at: mergedAt, state, live_at: state === "live" ? mergedAt + 12 * MIN : null, deploy_run: 9000 + i, deploy_url: `https://github.com/${project}/actions/runs/${9000 + i}` }, now);
    }
  }
  for (let i = 0; i < live; i++) {
    const n = 50 + i;
    // The first waits on a card (when there are cards), the third watches its checks: the floor shows each in its own way.
    const status = i === 0 && cards ? "waiting" : i === 2 ? "checking" : "working";
    // On the pool's accounts: two on main (one of them moved there from spare on its limit), one on codex-one, the rest on the owner's own login.
    const on = i === 0 || i === 1 ? { account: "main", tier: i ? "medium" : "high" } : i === 2 ? { account: "codex-one", agent: "codex", tier: "low" } : { account: null };
    const r = run(project, n, { role: ROLES[i % ROLES.length], status, outcome: null, ended_at: null, started_at: now - (i + 1) * 7 * MIN, last_message: null, pr: status === "checking" ? 600 + i : null, ...(on as Partial<Run>) });
    db.insertRun(r);
    // Its feed, oldest first: what a person reads on the floor and on Team.
    const t = (m: number) => now - m * MIN;
    if (i === 1) db.addEvent(project, r.id, "shogun", "run.rehome", "claude on spare hit its limit (Claude's usage limit, resumes ~15:00): goes on as claude on account main (ok, score 58: 5h 38% now, ~78% in 2 h, resets 15:00 · 7d 62%, 12 ahead of pace · 1 live) over codex-one (codex) ok 61", t(5));
    db.addEvent(project, r.id, r.role, "tool", "Read: src/widgets/list.ts", t(6));
    db.addEvent(project, r.id, r.role, "tool", "Grep: list", t(5));
    db.addEvent(project, r.id, r.role, "tool", "Edit: src/widgets/list.ts", t(4));
    db.addEvent(project, r.id, r.role, "tool", "Bash: pnpm test", t(3));
    if (i % 3 === 1) db.addEvent(project, r.id, r.role, "note", `The list keeps its order on a refresh now; checking the widget tests next.`, t(2));
    if (status === "checking") db.addEvent(project, r.id, r.role, "pr", `pull request #${600 + i} opened`, t(1));
    if (status === "waiting") db.addEvent(project, r.id, r.role, "card", `ask: ${QUESTIONS[0]!.question}`, t(1));
  }
  for (let i = 0; i < cards; i++) db.openCard({ project, run_id: run(project, 50 + i, { role: ROLES[i % ROLES.length] }).id, kind: "ask", question: QUESTIONS[i % QUESTIONS.length]!.question, choices: QUESTIONS[i % QUESTIONS.length]!.choices as never, recommended: 0 });
  const types = ["run.started", "tool.used", "tool.used", "tool.used", "pr.opened", "pr.green", "merge.done", "card.opened", "card.answered", "tracker"];
  // Ten thousand events over the last day, busier in the afternoon: the pulse line has a shape.
  const DAY = 24 * 60 * MIN;
  for (let i = 0; i < 10_000 && done; i++) {
    const r = run(project, 100 + (i % done), {});
    const hour = Math.floor(((i * 7919) % 1000) / 1000 * 24);
    const weight = 0.3 + 0.7 * Math.sin((hour / 24) * Math.PI) ** 2;
    if (((i * 104729) % 1000) / 1000 > weight) continue;
    db.addEvent(project, r.id, i % 5 ? "builder" : "daemon", types[i % types.length]!, `sample event ${i} on src/widgets/list-${i % 40}.ts`, now - DAY + hour * 60 * MIN + ((i * 31) % 60) * MIN);
  }
}

/** Issues queued and waiting for a place, for the plan the fixture's dispatcher would hold. */
function waiting(project: string, from: number, count: number, reason: string): Array<{ issue: Issue; reason: string }> {
  return Array.from({ length: count }, (_, i) => ({ issue: { id: String(from + i), title: titleOf(from + i), body: "", url: `https://github.com/${project}/issues/${from + i}`, labels: ["ready"] }, reason }));
}

/** Two days of the machine's samples, one every 10 minutes, with a working-hours bulge, so Status's graphs show lines. */
function sampleTwoDays(db: Db): void {
  const now = Date.now();
  for (let t = now - 2 * 86_400_000; t <= now; t += 10 * MIN) {
    const hour = new Date(t).getHours();
    const day = hour >= 9 && hour <= 18 ? 1 : 0.2;
    const wave = (Math.sin(t / 3_600_000) + 1) / 2;
    db.sample({ ts: t, agents: Math.round(4 * day * wave), merges: Math.round(3 * day * (1 - wave)), opened: Math.round(2 * day * wave), answered: Math.round(2 * day * (1 - wave) * 0.8), load: 0.3 + 1.2 * day * wave, memory: 0.6 - 0.3 * day * wave, headroom: { main: 1 - 0.6 * wave, spare: 0.9 } });
    // Each account's windows as its agent reported them then: main climbs through each five-hour window, spare hit its limit this afternoon, codex-one idles.
    const five = ((t / 3_600_000) % 5) / 5;
    db.usageSample("main", t, Math.min(1, 0.1 + 0.8 * five * day), 0.62 - 0.1 * (now - t) / 86_400_000);
    db.usageSample("spare", t, t > now - 3 * 3_600_000 ? 1 : Math.min(1, 0.3 + 0.7 * five), 0.4);
    db.usageSample("codex-one", t, 0.05 + 0.1 * wave, 0.45);
  }
}

/** Now's shapes on widgets: a parent held for its two parts (queued for a place), one waiting on another issue, and a task for the owner. */
function nowExtras(project: string): Array<{ issue: Issue; reason: string }> {
  const issue = (n: number, title: string, more: Partial<Issue> = {}): Issue => ({ id: String(n), title, body: "", url: `https://github.com/${project}/issues/${n}`, labels: ["ready"], ...more });
  return [
    { issue: issue(94, "[Export] Export the list in three formats", { openChildren: ["95", "96"] }), reason: "waits for its sub-issues (#95, #96)" },
    { issue: issue(95, "Export the list as JSON"), reason: "the cap of 4 is reached" },
    { issue: issue(96, "Export the list as a spreadsheet"), reason: "the cap of 4 is reached" },
    { issue: issue(97, "Rotate the staging keys", { labels: ["ready", "human task"] }), reason: "labelled human task" },
    { issue: issue(98, "Link the export from the list", { blockedBy: ["95"] }), reason: "waits for #95" },
  ];
}

/** The product manager's chat on widgets' Plan page, in memory: a short conversation, and a canned answer to whatever is said. */
function pmChat(project: string): PmChat {
  let id = 0;
  const line = (who: HrMessage["who"], text: string, ago: number, choices: HrMessage["choices"] = [], status: HrMessage["status"] = null): HrMessage => ({ id: ++id, project, ts: Date.now() - ago * MIN, who, text, choices, status });
  const messages: HrMessage[] = [
    line("owner", "What should the agents pick up after the export?", 50),
    line("pm", "The filters. They are the other half of the list redesign, and two of them are small enough to build now. The search issues can wait for next month's goal.", 49),
    line("owner", "Should we keep the PDF export at all?", 20),
    line("ask", "It is the largest issue in the backlog and nobody asked for it this month. Which way?", 19, [{ label: "Plan it first (recommended)" }, { label: "Set it aside" }], "open"),
  ];
  const view = async (): Promise<HrView> => ({ status: "waiting", messages: [...messages], attach: null, quietSince: Date.now() - 19 * MIN });
  return {
    view,
    say: async (text: string) => {
      messages.push(line("owner", text, 0));
      messages.push(line("pm", "Build it now: it is one pull request, the done-when is clear, and the list redesign needs it this week.", 0));
    },
    answer: async (message: number) => {
      const m = messages.find((x) => x.id === message);
      if (m) m.status = "answered";
    },
    end: async () => {},
  } as unknown as PmChat;
}

export function fixtureApi(webDir?: string) {
  const db = new Db(":memory:");
  // widgets: five agents at work, three questions open and pull requests waiting; gadgets: everything merged, the last a moment ago; tools: never ran anything.
  seed(db, PROJECTS[0]!, 5, 200, 3);
  // The product manager suggested two moves on widgets: chips on Planning, suggestions on What's next.
  db.setSetting(`${PROJECTS[0]}:goal`, "Ship the widget list redesign this month: ranking, filters and the export, nothing else.");
  // The product manager's briefing, shown as the Plan page's opener.
  db.setSetting(`${PROJECTS[0]}:pm.briefing`, JSON.stringify({ text: "The list redesign is the only thing that matters this week — the export and filters serve it, everything else can wait. Clear the two reviewed pull requests first, then sort the new intake: the paginate and cache issues are quick builds, but name the empty state needs a done-when, so plan it.", ts: Date.now() - 25 * MIN }));
  // gadgets has no goal: the product manager suggests one, offered on its Plan page and Planning.
  db.setSetting(`${PROJECTS[1]}:pm.goal`, JSON.stringify({ text: "Ship the gadget catalogue's search by the end of the month: results in under a second, filters by kind and price.", ts: Date.now() - 40 * MIN }));
  for (const [issue, move, rank, why] of [["99", "next", 1, "retrying a failed upload is the goal's first outcome"], ["100", "later", null, "explaining the filter serves next month's goal, not this one"]] as const) {
    const what = move === "next" ? `move #${issue} to next, at ${rank}` : `move #${issue} to later`;
    const card = db.openCard({ project: PROJECTS[0]!, run_id: null, issue, kind: "suggestion", question: `#${issue} ${titleOf(Number(issue))}\nThe product manager proposes to ${what}.`, detail: why, choices: [{ label: "accept", description: "make the move the product manager proposes" }, { label: "reject", description: "leave the issue as it is" }], recommended: 0, replace: false });
    db.setSetting(`${PROJECTS[0]}:hr.proposal:${card.id}`, JSON.stringify({ kind: "issue", move, issue, rank, of: null, titles: [], why, what }));
  }
  // The owner clicked merge on widgets' #500 while its checks ran: its card is no question, folded under the inbox's queued.
  const handed = run(PROJECTS[0]!, 100, {});
  db.openCard({ project: PROJECTS[0]!, run_id: handed.id, kind: "report", question: `PR #500 https://github.com/${PROJECTS[0]}/pull/500 is ready, reviewed, nothing must change` });
  db.setSetting(`${PROJECTS[0]}:merge.owner:500`, "");
  db.queueReports([handed.id], true);
  // The Inbox's other kinds on widgets: a permission, a pull request held from auto-merge, and a task for the owner on no run.
  const ago = (card: { id: number }, min: number) => (db as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db.prepare("UPDATE cards SET ts = ? WHERE id = ?").run(Date.now() - min * MIN, card.id);
  ago(db.openCard({ project: PROJECTS[0]!, run_id: run(PROJECTS[0]!, 51, { role: "reviewer" }).id, kind: "permission", question: "allow: pnpm db:migrate --env staging", detail: "Bash command\n\n  pnpm db:migrate --env staging\n  Apply the pending migrations to staging\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No", choices: [{ label: "Yes" }, { label: "No" }] }), 35);
  const held = run(PROJECTS[0]!, 103, {});
  ago(db.openCard({ project: PROJECTS[0]!, run_id: held.id, kind: "report", question: `PR #503 https://github.com/${PROJECTS[0]}/pull/503 is ready, reviewed, nothing must change; not merged on its own: it changes the agents' own setup: CLAUDE.md`, detail: `https://github.com/${PROJECTS[0]}/pull/503\n\nThe list keeps its order on a refresh now. I also added a line to \`CLAUDE.md\` about the sort key, so the next builder finds it.\n\n- \`src/widgets/list.ts\`: the sort is stable\n- \`test/list.test.ts\`: a refresh keeps the order\n\n\`\`\`\npnpm test -- list\n\`\`\`\n\nIt follows on from #90.` }), 180);
  // #120 is labelled human task: the owner's own, on no run, with its description in sections.
  const task: Issue = { id: "120", title: "Rotate the staging keys after the move", body: "Owner-only (access). The keys live in the vault only the owner opens. Goal. New keys in staging and the old ones revoked, with the staging deploy still green. Done when. The staging deploy passes on the new keys.", url: `https://github.com/${PROJECTS[0]}/issues/120`, labels: ["human task", "area: infra"] };
  ago(db.openCard({ project: PROJECTS[0]!, run_id: null, issue: task.id, kind: "task", ...taskText(task), choices: taskChoices(task, { complete: true, unlabel: true }) }), 26 * 60);
  seed(db, PROJECTS[1]!, 0, 25, 0, true);
  // Done's filter of the dropped and failed: on gadgets, one issue whose builder failed and one the owner stopped this morning.
  db.insertRun(run(PROJECTS[1]!, 80, { status: "failed", outcome: null, last_message: null, started_at: Date.now() - 300 * MIN, ended_at: Date.now() - 280 * MIN }));
  db.insertRun(run(PROJECTS[1]!, 81, { status: "stopped", outcome: null, last_message: null, started_at: Date.now() - 200 * MIN, ended_at: Date.now() - 190 * MIN }));
  seed(db, PROJECTS[2]!, 0, 0);
  // This morning's digest, folded under Home's sentence: a merge, a deploy, a stall, the open questions, the accounts.
  db.addEvent(PROJECTS[0]!, null, "digest", "digest", digestEventText({ lines: [{ text: "Shipped: 2 merges: widgets #503, #506 · gadgets #100; 1 deploy live" }, { text: "Stuck: tools, no issues ready" }, { text: "3 decisions waiting on you", href: "#/inbox" }, ...QUESTIONS.map((q, i) => ({ text: `widgets: ${q.question}`, href: `#/inbox/${i + 1}` })), { text: "Headroom: main 62% left, spare out until 13:00" }] }), new Date().setHours(8, 30, 0, 0));
  // Three accounts, two Claude and one Codex: main well into its window and ahead of its week, spare at its limit until the
  // afternoon, codex-one fresh with half its week gone; so the Machine page's bars, pace and verdicts differ.
  db.setSetting("account:main:usage", JSON.stringify({ fiveHour: { used: 0.38, resetsAt: Date.now() + 2 * 3_600_000 }, sevenDay: { used: 0.62, resetsAt: Date.now() + 3.5 * 86_400_000 }, has5h: true, exhaustedAt: null, heardAt: Date.now() - 60_000, source: "statusline" }));
  db.setSetting("account:spare:usage", JSON.stringify({ fiveHour: { used: 1, resetsAt: Date.now() + 3 * 3_600_000 }, sevenDay: { used: 0.4, resetsAt: Date.now() + 3.5 * 86_400_000 }, has5h: true, exhaustedAt: Date.now() - 20 * 60_000, heardAt: Date.now() - 20 * 60_000, source: "limit" }));
  db.setSetting("account:codex-one:usage", JSON.stringify({ fiveHour: { used: 0.12, resetsAt: Date.now() + 4 * 3_600_000 }, sevenDay: { used: 0.45, resetsAt: Date.now() + 3.5 * 86_400_000 }, has5h: true, exhaustedAt: null, heardAt: Date.now() - 5 * 60_000, source: "agent" }));
  const store = secretStore({}, mkdtempSync(join(tmpdir(), "shogun-fixture-")));
  // The run page wants a screen as text: the fixture records none, so it says so.
  const sessions = Object.assign(empty<Sessions>("tmux"), { capture: async () => "the fixture records no screen", attachCommand: () => "tmux attach" });
  const served: Served[] = PROJECTS.map((project) => {
    // gadgets follows its deploys: its Done page says when each merge went live.
    const config = ConfigSchema.parse(project === PROJECTS[1] ? { codeHost: { deployWorkflow: "deploy.yml" } } : {});
    const tracker = empty<Tracker & CodeHost>("github");
    // widgets has a backlog: the four issues its plan holds (three queued to build, one behind a live issue, and one to plan) and six open ones, three of them on the next list, so Planning and What's next draw their columns.
    if (project === PROJECTS[0]) {
      const titles: Record<number, string> = { 90: "Paginate the widget list", 91: "Sort by last change", 92: "Export the list as XLSX", 93: "Rework the filters", 96: "Tidy the widget list", 97: "Name the empty state", 98: "Cache the catalogue", 99: "Retry a failed upload", 100: "Explain the filter chips", 101: "Log the slow queries" };
      const open = Object.keys(titles).map(Number).map((n) => ({ id: String(n), title: titles[n]!, body: n % 2 ? "## Done when\n\n- the tests pass" : "", url: `https://github.com/${project}/issues/${n}`, labels: n < 93 ? ["ready"] : n === 93 ? ["shogun:plan"] : n > 98 ? ["next"] : [], ...(n === 90 ? { blockedBy: ["51"] } : {}) }));
      // Next's backlog: more open issues with an area prefix, one large, one a parent, one parked until next week.
      const more: Array<[number, string, Partial<Issue>]> = [[102, "[Export] Add a PDF export", { body: `## Done when\n\n${"- [ ] a step\n".repeat(14)}` }], [103, "[Filters] Save a filter as a view", { openChildren: ["104"] }], [104, "[Filters] Name a saved view", {}], [105, "[Search] Search inside widget notes", {}], [106, "[Billing] Show the plan on the account page", {}], [107, "[Search] Highlight the words found", {}], [108, "[Billing] Wait for the payments SDK 4", { labels: ["shogun:waiting"] }]];
      for (const [n, title, over] of more) open.push({ id: String(n), title, body: "", url: `https://github.com/${project}/issues/${n}`, labels: [], ...over });
      db.setSetting(`${project}:park:108`, JSON.stringify({ probe: { kind: "date", until: Date.now() + 6 * 86_400_000 }, since: Date.now() - 86_400_000 }));
      Object.assign(tracker, { open: async () => open, next: async () => open.filter((i) => i.labels.includes("next")), ready: async () => [], toPlan: async () => [] });
      // The Inbox's issue cards: any issue by its id, and #120, the owner's task, with one of shogun-flow's labels the board hides.
      const own = { ...task, labels: [...task.labels, "shogun:working"] };
      Object.assign(tracker, { issue: async (id: string) => (id === "120" ? own : (open.find((i) => i.id === id) ?? { id, title: titleOf(Number(id)), body: BODIES[id] ?? "What. A small change the issue says in one line.\n\nDone when. The tests pass.", url: `https://github.com/${project}/issues/${id}`, labels: ["ready"] })) });
    }
    if (project === PROJECTS[1]) {
      const open = [["40", "[Docs] Document the gadget API"], ["41", "[Setup] Check the config on start"], ["42", "Rename the gadget export"]].map(([id, title]) => ({ id: id!, title: title!, body: "", url: `https://github.com/${project}/issues/${id}`, labels: [] as string[] }));
      Object.assign(tracker, { open: async () => open, next: async () => [], ready: async () => [], toPlan: async () => [] });
    }
    const roles = () => loadRoles(BUILT_IN_ROLES, join(tmpdir(), "shogun-fixture-no-roles"));
    // The first project has one worktree left behind by a run of last week, which the Machine page lists.
    const workspace = Object.assign(empty<Workspace>("worktree"), project === PROJECTS[0] ? { list: async () => [{ name: "issue-77", dir: `/tmp/${project.replace("/", "-")}/.shogun/worktrees/issue-77` }], remove: async (name: string) => `removed .shogun/worktrees/${name}` } : {});
    const runs = new RunManager({
      db, project, baseBranch: "main", dataDir: mkdtempSync(join(tmpdir(), "shogun-fixture-")), tracker, codeHost: tracker, workspace, agent: new ClaudeAgent(), sessions, notifiers: [], roles,
      settings: () => ({ permissions: "auto", model: null, off: [], merge: { auto: false, method: "squash" } }), mayStart: () => false, hookCommand: (e) => `hook ${e}`, guardCommand: "guard", env: () => ({}), changed: () => {},
    });
    return { project, repo: `/tmp/${project.replace("/", "-")}`, baseBranch: "main", config, tracker, codeHost: tracker, runs, roles, rolesDir: "", ...(project === PROJECTS[0] ? { pm: pmChat(project) } : {}), phone: new Phone(() => config.notify.ntfy, store, (async () => new Response("")) as typeof fetch), plan: { mode: "live", start: [], planning: project === PROJECTS[0] ? ["93"] : [], waiting: project === PROJECTS[0] ? [...waiting(project, 90, 1, "waits for #51"), ...waiting(project, 91, 2, "the cap of 4 is reached"), ...waiting(project, 93, 1, "queued to plan"), ...nowExtras(project)] : [], free: 0, held: null, at: Date.now(), error: null } };
  });
  sampleTwoDays(db);
  return makeApi({
    token: TOKEN, db, sessions, projects: () => served, problems: () => [], mode: () => "live", setMode: () => {},
    machine: () => ({ loadPerCore: 0.4, freeMemory: 0.5, limits: { maxLoadPerCore: 2, minFreeMemory: 0.1 } }), maxAgents: () => 4,
    // Two teams, so the board shows its grouping: widgets and gadgets under "acme", tools under "labs".
    home: () => ({ maxAgents: 4, port: 4700, projects: served.map((p) => p.repo), hues: {}, teams: { [served[0]!.repo]: "acme", [served[1]!.repo]: "acme", [served[2]!.repo]: "labs" }, accounts: [{ name: "main", agent: "claude", configDir: "/home/sample/.shogun/accounts/main", pinned: true, weight: 2 }, { name: "spare", agent: "claude", configDir: "/home/sample/.shogun/accounts/spare" }, { name: "codex-one", agent: "codex", home: "/home/sample/.codex-one" }], remote: { on: false, hosts: [], header: "x-forwarded-user", allow: [] }, digest: { on: true, at: "08:30, 18:30" }, jarvis: { on: false }, phone: { on: false, server: "https://ntfy.sh" } }), saveHome: () => {},
    homeDir: "/home/sample/.shogun", userHome: "/home/sample",
    reserve: async () => {}, secrets: store, dispatch: async () => {}, reload: async () => {}, changed: () => {}, listeners: new Set(),
    service: async () => ({ installed: false, running: false }) as never, ...(webDir ? { webDir } : {}),
    loops: () => [
      { name: "dispatch", everyMs: 5000, lastTick: Date.now() - 2000, lastDone: Date.now() - 1900, running: false, restarts: 0 },
      { name: "monitor", everyMs: 15_000, lastTick: Date.now() - 9000, lastDone: Date.now() - 8000, running: false, restarts: 1 },
      { name: "gauge", everyMs: 10_000, lastTick: Date.now() - 4000, lastDone: Date.now() - 4000, running: false, restarts: 0 },
    ],
  });
}
