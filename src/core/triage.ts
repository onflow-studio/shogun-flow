// Triage: the role on cards (`on: card`) reads every card before the owner does, in a headless
// one-shot session with the run's sandbox and guard, and answers with one JSON line. The run
// manager applies the verdict: `handled` answers the session on the owner's behalf, `question`
// rewrites the card as one plain question, `note` closes it as a line on the board, `waits` closes
// it and parks the issue on the project's own work it waits for. The pure parts here (what is
// read, what the verdict must look like, how a card is rewritten) are tested on their own;
// `triageSession` runs the session.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exec } from "../adapters/exec.ts";
import { GRANT } from "./grants.ts";
import { hostOfChoice } from "./hosts.ts";
import { issueRef } from "./outcome.ts";
import { workRef } from "./park.ts";
import type { Role } from "./roles.ts";
import { LIVE, type Agent, type Card, type CardKind, type Choice, type EventRow, type Permissions, type PrState, type Run, type TriageVerdict, type Usage } from "./types.ts";

/** Triage answers in this long, or the card goes through as written. */
export const TRIAGE_TIMEOUT_MS = 60_000;
/** A question's line is one plain sentence at most this long. */
export const LINE_MAX = 160;
/** A report's two lines (what changed, what is on the owner) are read on the board, not the phone: they may be longer. */
export const REPORT_LINE_MAX = 240;
/**
 * When the report summaries' rules last changed: a report card opened before it is read once more after a start, so the
 * owner's open cards read as new ones do. `tag` marks that read on its `triage.again` event.
 */
export const REPORT_RULES = { since: Date.parse("2026-12-01T00:00:00Z"), tag: "summary rules of 2026-12-01" };
/** A choice is a short label. */
const CHOICE_MAX = 40;
/** Two or three choices on a question triage wrote. */
const CHOICES = { min: 2, max: 3 };
/** The turns a triage session gets: the answer, and a few `gh` reads before it. */
export const TRIAGE_TURNS = 8;

/**
 * The cards triage reads. Never an `idle` one (the daemon resumes or stops the session itself), a
 * `permission` (the owner's alone) or a `screen` (its choices are the screen's), nor HR's proposals.
 */
export const TRIAGED: CardKind[] = ["ask", "blocked", "report", "failed", "plan"];
/** Cards whose choices the run manager acts on by index: triage may only rewrite their text. */
const REWRITE_ONLY: CardKind[] = ["report", "failed", "plan"];

export interface Verdict {
  verdict: Exclude<TriageVerdict, "failed">;
  line: string;
  /** What the session is told, for `handled`. */
  answer: string | null;
  /** The owner's choices, for `question` on a card the agent gave none. */
  choices: string[];
  why: string;
  /** The past answer it followed, for `handled`: the card's id from `{{answers}}`; null when it decided as an engineer would. */
  precedent?: number | null;
  /** The situation in a few words, on `handled` and `question`: what a rule is made of. */
  pattern?: string;
  /** What it waits for, on `waits`: an issue or pull request of the project, or the base (`#41`, `ENG-12`, `PR #41`, `base`). */
  on?: string;
}

/** A pattern is a few words. */
export const PATTERN_MAX = 120;

/** The verdict in the session's last line of JSON; null when there is none that parses. */
export function parseVerdict(text: string): Verdict | null {
  const lines = text.trim().split("\n").map((l) => l.trim());
  const json = [...lines].reverse().find((l) => l.startsWith("{") && l.endsWith("}"));
  if (!json) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (v.verdict !== "handled" && v.verdict !== "question" && v.verdict !== "note" && v.verdict !== "waits") return null;
  const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  const precedent = typeof v.precedent === "number" ? v.precedent : /^\d+$/.test(str(v.precedent).replace(/^card\s*/, "")) ? Number(str(v.precedent).replace(/^card\s*/, "")) : null;
  return {
    verdict: v.verdict,
    line: str(v.line),
    answer: str(v.answer) || null,
    choices: Array.isArray(v.choices) ? v.choices.map(str).filter(Boolean) : [],
    why: str(v.why),
    precedent: Number.isInteger(precedent) && precedent! > 0 ? precedent : null,
    pattern: oneLine(str(v.pattern)).slice(0, PATTERN_MAX),
    ...(str(v.on) ? { on: str(v.on) } : {}),
  };
}

/** One line of plain text: whitespace folded. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Whether the card's choices are its own (the agent's, or ones the run manager acts on), which triage keeps. */
export function keepsChoices(card: Pick<Card, "kind" | "choices">): boolean {
  return card.choices.length > 0 || REWRITE_ONLY.includes(card.kind);
}

/**
 * Why a verdict cannot be applied to this card, or null when it can: a `question` is one sentence
 * under `LINE_MAX` (two lines for a report) with two or three short choices where the card had none;
 * `handled` needs an answer and a session to give it to; `waits` names the work it waits for; a
 * report, a failed run or a plan can only be rewritten.
 */
/**
 * A verdict as the card takes it: on a card that can only be rewritten (a report, a failed run, a
 * plan, a stuck issue), `note` is the rewrite itself, its line in place of the agent's text, so
 * the owner reads triage's plain words and not the agent's report. Any other verdict is as given.
 */
export function fitted(v: Verdict, card: Pick<Card, "kind">): Verdict {
  const verdict = v.verdict === "note" && REWRITE_ONLY.includes(card.kind) ? { ...v, verdict: "question" as const, choices: [], answer: null } : v;
  if (verdict.verdict !== "question" && verdict.verdict !== "note") return verdict;
  const max = card.kind === "report" ? REPORT_LINE_MAX : LINE_MAX;
  return { ...verdict, line: verdict.line.split("\n").map((line) => {
    const plain = oneLine(line);
    if (plain.length <= max) return plain;
    const prefix = plain.slice(0, max - 1);
    const boundary = prefix.lastIndexOf(" ");
    return `${(boundary > 0 ? prefix.slice(0, boundary) : prefix).trimEnd()}…`;
  }).join("\n") };
}

export function checkVerdict(v: Verdict, card: Pick<Card, "kind" | "choices">, live: boolean, named: string[] = []): string | null {
  if (!v.line) return "no line";
  if (v.verdict === "question") {
    const lines = v.line.split("\n").map(oneLine).filter(Boolean);
    if (card.kind === "report" ? lines.length > 2 : lines.length > 1) return `the line has ${lines.length} lines`;
    const max = card.kind === "report" ? REPORT_LINE_MAX : LINE_MAX;
    const long = lines.find((l) => l.length > max);
    if (long) return `the line is ${long.length} characters, over ${max}`;
    if (!keepsChoices(card)) {
      if (v.choices.length < CHOICES.min || v.choices.length > CHOICES.max) return `${v.choices.length} choices, not ${CHOICES.min} or ${CHOICES.max}`;
      const wide = v.choices.find((c) => c.length > CHOICE_MAX);
      if (wide) return `the choice "${wide.slice(0, CHOICE_MAX)}…" is over ${CHOICE_MAX} characters`;
    }
    return null;
  }
  // A card asking for a secret only the owner has: triage may rewrite its line, never answer it.
  if (card.choices.some((c) => c.label === GRANT)) return "a secret is the owner's to give";
  if (REWRITE_ONLY.includes(card.kind)) return `a ${card.kind} card can only be rewritten, not ${v.verdict}`;
  if (v.verdict === "waits" && !workRef(v.on ?? "")) return "waits without the work it waits for";
  if (named.length) return `${v.verdict}, but the issue names ${named[0]} as its source: the owner decides`;
  const host = hostOfChoice(v.answer ?? "");
  if (v.verdict === "handled" && host && (host.includes(".") || host === "localhost")) return "triage cannot allow a host for the project";
  if (v.verdict === "handled" && !v.answer) return "handled without an answer";
  if (v.verdict === "handled" && !live) return "handled, but the run has ended: nobody is there to answer";
  return null;
}

/** The card as triage's `question` verdict rewrites it: the line as its text, the agent's choices where the card had none. */
export function rewritten(card: Pick<Card, "kind" | "choices">, v: Verdict): { question: string; choices: Choice[] } {
  const lines = v.line.split("\n").map(oneLine).filter(Boolean);
  return { question: lines.join("\n"), choices: keepsChoices(card) ? card.choices : v.choices.map((label) => ({ label })) };
}

// ---- what the prompt gets ----

/** The card as the agent wrote it, for `{{card}}`. */
export function cardText(card: Pick<Card, "kind" | "question" | "detail" | "choices">, run: Pick<Run, "status" | "role">): string {
  const live = LIVE.includes(run.status);
  const waits = card.kind === "ask" || card.kind === "blocked" ? (live ? `the ${run.role}'s session is paused on it: a handled answer goes to the session` : `the ${run.role}'s run has ended: nobody is there to answer, so handled is not possible`) : card.kind === "report" ? "a report: it can only be rewritten" : "it can only be rewritten: its choices are the owner's";
  const lines = [`kind: ${card.kind} (${waits})`, "", card.question];
  if (card.choices.length) lines.push("", "choices (the owner's, kept as they are):", ...card.choices.map((c, i) => `${String.fromCharCode(97 + i)}) ${c.label}${c.description ? `: ${c.description}` : ""}`));
  if (card.detail?.trim()) lines.push("", "detail:", card.detail.trim().slice(0, 6000));
  return lines.join("\n");
}

/** The run's feed, oldest first, for `{{feed}}`. */
export function feedText(events: EventRow[], max = 60): string {
  const shown = events.slice(0, max).reverse();
  if (!shown.length) return "(nothing yet)";
  return shown.map((e) => `${new Date(e.ts).toISOString().slice(11, 16)} ${e.actor} ${e.type}: ${oneLine(e.summary).slice(0, 200)}`).join("\n");
}

/** The run's last message, for `{{message}}`. */
export function messageText(run: Pick<Run, "last_message">, max = 4000): string {
  const text = run.last_message?.trim();
  return text ? (text.length > max ? `…${text.slice(-max)}` : text) : "(none)";
}

/** The pull request's state and checks, for `{{checks}}`; the base's checks are the session's to read with gh. */
export function checksText(pr: PrState | null, base: string, prNumber: number | null): string {
  if (!prNumber) return "(no pull request)";
  if (!pr) return `pull request #${prNumber}: not read (the code host did not answer)`;
  const merge = pr.state !== "open" ? pr.state : pr.mergeable === false ? "conflicts with its base" : pr.mergeable === null ? "mergeability unknown yet" : "no conflicts";
  return [`pull request #${pr.number} (${pr.url}): ${pr.state}, head ${pr.head}, checks ${pr.checks}, ${merge}${pr.held ? ", held by the owner's label" : ""}`, `the base branch is ${base}; its own checks: not read, run gh to see them (see below)`].join("\n");
}

/** The owner's past answers to cards of the kind, for `{{answers}}`, each named by its card (`card 12`: a `precedent`). */
export function answersText(rows: Array<{ id?: number; question: string; answer: string; ts: number }>): string {
  if (!rows.length) return "(none yet)";
  return rows.map((r) => `- ${r.id !== undefined ? `card ${r.id}, ` : ""}${new Date(r.ts).toISOString().slice(0, 10)}: asked "${oneLine(r.question).slice(0, 160)}" → answered "${oneLine(r.answer).slice(0, 160)}"`).join("\n");
}

/** How the inbox labels the agent's own text on a card triage rewrote, with the issue in front of it. */
export function titled(run: Pick<Run, "issue">, line: string): string {
  const ref = issueRef(run.issue);
  return line.startsWith(ref) ? line : `${ref}: ${line}`;
}

// ---- the session ----

export type TriageSessionResult = { text: string; usage?: (Usage & { model: string | null }) | null } | { error: string };

export interface TriageSessionOptions {
  agent: Agent;
  run: Pick<Run, "id" | "workdir">;
  role: Role;
  /** The role's prompt, filled. */
  prompt: string;
  permissions: Permissions;
  model: string | null;
  env: Record<string, string>;
  guardCommand: string;
  envFile?: { path: string; command: string } | null;
  /** Every run's folder, closed to the session as to a run's. */
  closedDirs: string[];
  hosts?: string[];
  /** Where the session's folder is made; `/tmp` without it. */
  tmp?: string;
  timeoutMs?: number;
  /** The turns the session gets; `TRIAGE_TURNS` without it. */
  maxTurns?: number;
  /** The project's local stack, open to this session on ports of its own: only the verifier's (`src/core/verifier.ts`). */
  localStack?: { ports: string };
  /** Whose session it is, in its names and its folder: `triage` unless said (`cto`, `verify`). */
  label?: string;
  /** Runs a command; `exec` by default. */
  run_?: typeof exec;
}

/** The text of the stream's result line, or null when there is none: the session's last message. */
export function resultText(stdout: string): string | null {
  for (const l of stdout.split("\n").reverse()) {
    if (!l.trim().startsWith("{")) continue;
    try {
      const v = JSON.parse(l) as { type?: string; result?: unknown };
      if (v.type === "result" && typeof v.result === "string") return v.result;
    } catch {
      // not a line of the stream
    }
  }
  return null;
}

/** The tokens of a headless session, from its stream's result line; null when it has none. */
export function resultUsage(stdout: string): (Usage & { model: string | null }) | null {
  for (const l of stdout.split("\n").reverse()) {
    if (!l.trim().startsWith("{")) continue;
    try {
      const v = JSON.parse(l) as { type?: string; usage?: Record<string, unknown>; modelUsage?: Record<string, unknown> };
      if (v.type !== "result" || !v.usage) continue;
      const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
      return { input: n(v.usage.input_tokens), output: n(v.usage.output_tokens), cacheRead: n(v.usage.cache_read_input_tokens), cacheWrite: n(v.usage.cache_creation_input_tokens), model: Object.keys(v.modelUsage ?? {})[0] ?? null };
    } catch {
      // not a line of the stream
    }
  }
  return null;
}

/**
 * The headless session that reads a card: in the run's worktree when it still exists (it reads
 * only), else in an empty git folder of its own; its folder in `tmp`, removed after. Comes back with
 * the session's last message, or why it could not answer.
 */
export async function triageSession(o: TriageSessionOptions): Promise<TriageSessionResult> {
  if (!o.agent.oneShotLaunch) return { error: `the ${o.agent.kind} agent cannot run a headless session` };
  const run = o.run_ ?? exec;
  const timeoutMs = o.timeoutMs ?? TRIAGE_TIMEOUT_MS;
  const label = o.label ?? "triage";
  const base = mkdtempSync(join(o.tmp ?? "/tmp", `shogun-${label}-`));
  try {
    const runDir = join(base, "run");
    mkdirSync(runDir, { mode: 0o700 });
    let workdir = o.run.workdir;
    if (!existsSync(join(workdir, ".git"))) {
      workdir = join(base, "repo");
      mkdirSync(workdir);
      await run("git", ["init", "-q", "-b", "shogun-triage"], workdir);
      await run("git", ["-c", "user.name=shogun-flow", "-c", "user.email=triage@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "--no-verify", "-m", "triage"], workdir);
    }
    const promptFile = join(runDir, "prompt.md");
    writeFileSync(promptFile, o.prompt, { mode: 0o600 });
    const launch = o.agent.oneShotLaunch(
      {
        runId: `${label}-${o.run.id}`,
        name: `${label} of ${o.run.id}`,
        runDir,
        workdir,
        promptFile,
        permissions: o.permissions,
        model: o.model,
        env: { ...o.env, SHOGUN_RUN_DIR: runDir, SHOGUN_WORKTREE: workdir, SHOGUN_READ_ONLY: "1" },
        hookCommand: () => "true",
        guardCommand: o.guardCommand,
        ...(o.envFile ? { envFile: o.envFile } : {}),
        readOnly: true,
        closedDirs: o.closedDirs,
        ...(o.hosts?.length ? { hosts: o.hosts } : {}),
        ...(o.localStack ? { localStack: o.localStack } : {}),
      },
      { maxTurns: o.maxTurns ?? TRIAGE_TURNS, comment: `${label} of ${o.run.id}` },
    );
    for (const [name, text] of Object.entries(launch.files)) writeFileSync(join(runDir, name), text, { mode: 0o600 });
    const script = join(runDir, "launch.sh");
    writeFileSync(script, launch.script);
    chmodSync(script, 0o700);
    const started = Date.now();
    const r = await run("bash", [script], workdir, timeoutMs);
    const text = resultText(r.stdout);
    if (text !== null) return { text, usage: resultUsage(r.stdout) };
    if (Date.now() - started >= timeoutMs) return { error: `no answer in ${Math.round(timeoutMs / 1000)} s` };
    const last = `${r.stderr}\n${r.stdout}`
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("{"))
      .at(-1);
    return { error: last ? `the session ended without an answer: ${last.slice(0, 200)}` : "the session ended without an answer" };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
