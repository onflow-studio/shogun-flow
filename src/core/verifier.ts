// The verifier: the role on follow-ups (`on: follow-up`). A merge leaves the owner a card listing
// the checks its builders could not make (`leftForOwner` in `outcome.ts`). Before that card reaches
// them, a headless session runs those checks on this machine, in a checkout of the base branch that
// is never a run's, and classifies each: `done` with the command and the lines that prove it,
// `failed` with what it saw, or `yours` with why only a person can do it. What a verdict may claim
// is settled here, in code, whatever the session says (`checkVerify`): a `done` without evidence, or
// on a check that names production, a secret, money or deleting data, is the owner's. Pure; the
// project's line of sessions and the card's life are `Verifier`'s, in `verifying.ts`.
import { hardLine } from "./cto.ts";
import { FOLLOW_UP_HEAD } from "./outcome.ts";
import { rangePorts, slotRange, STACK_SLOTS } from "./ports.ts";
import type { VerifiedCheck, VerifyRecord } from "./types.ts";

/** How long a verifier session gets: an install, a build and the checks themselves. */
export const VERIFY_TIMEOUT_MS = 25 * 60_000;
/** The turns a verifier session gets. */
export const VERIFY_TURNS = 80;
/** How long a card waits for a free place before its checks run over the cap: it never waits on builders for ever. */
export const VERIFY_PLACE_WAIT_MS = 20 * 60_000;
/** A card that waited this long for the verifier goes to the owner as written. */
export const VERIFY_WAIT_MAX_MS = 2 * 3_600_000;

/** What a record's text is cut at: evidence is a few lines, not a log. */
const MAX = { command: 300, lines: 6, line: 240, saw: 400, why: 200, missing: 200, question: 600 };

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/** The checks a follow-up card lists: the `- …` lines under `FOLLOW_UP_HEAD`, as `followUpDetail` writes them. */
export function checksIn(detail: string | null | undefined): string[] {
  const text = detail ?? "";
  if (!text.startsWith(FOLLOW_UP_HEAD)) return [];
  return text
    .slice(FOLLOW_UP_HEAD.length)
    .split("\n")
    .map((l) => l.match(/^- (.+)$/)?.[1]?.trim() ?? "")
    .filter(Boolean);
}

// ---- the verdict ----

/** One check as the session classified it, by its number in the prompt's list (from 1). */
export interface ClaimedCheck {
  n: number;
  status: VerifiedCheck["status"];
  command: string;
  lines: string[];
  saw: string;
  why: string;
  /** For `yours`: exactly what the session lacked to run the check. */
  missing: string;
}

export interface VerifyVerdict {
  checks: ClaimedCheck[];
}

/** The verdict in the session's last line of JSON; null when there is none that parses. */
export function parseVerifyVerdict(text: string): VerifyVerdict | null {
  const lines = text.trim().split("\n").map((l) => l.trim());
  const json = [...lines].reverse().find((l) => l.startsWith("{") && l.endsWith("}"));
  if (!json) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!Array.isArray(v.checks)) return null;
  const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  const checks: ClaimedCheck[] = [];
  for (const raw of v.checks as unknown[]) {
    if (!raw || typeof raw !== "object") return null;
    const c = raw as Record<string, unknown>;
    const status = str(c.status).toLowerCase();
    if (status !== "done" && status !== "failed" && status !== "yours") return null;
    const n = typeof c.n === "number" ? c.n : Number(str(c.n) || NaN);
    if (!Number.isInteger(n)) return null;
    const out = Array.isArray(c.lines) ? c.lines.map(str) : str(c.lines).split("\n");
    checks.push({
      n,
      status,
      command: cut(oneLine(str(c.command)), MAX.command),
      lines: out.map((l) => cut(l.replace(/\s+$/, ""), MAX.line)).filter((l) => l.trim()).slice(0, MAX.lines),
      saw: cut(oneLine(str(c.saw)), MAX.saw),
      why: cut(oneLine(str(c.why)), MAX.why),
      missing: cut(oneLine(str(c.missing)), MAX.missing),
    });
  }
  return { checks };
}

/** A command that proves nothing: it only prints, or ends well whatever happened. */
const PROVES_NOTHING = /^(?:true|:|echo\b[^|;&]*|printf\b[^|;&]*)$|\|\|\s*(?:true|:)\s*$/;
/** Evidence that says it did not look. */
const DID_NOT = /\b(?:could ?n[o'’]t|cannot|can[’']?t|unable to|did ?n[o'’]t|was ?n[o'’]t) (?:run|start|build|reach|open|check|verify|execute|install)\b|\bnot (?:run|checked|verified|executed)\b|\b(?:assum(?:e|ed|ing)|presumably|should (?:pass|work))\b|\boperation not permitted\b|\b(?:refused|blocked|denied) by the (?:sandbox|guard)\b/i;

const HARD_WORDS: Record<string, string> = { secret: "a secret or a credential", production: "production or a live system", money: "spending money", data: "deleting data" };

/**
 * What the verdict comes to for this card's checks, or why it cannot be applied at all. Refused
 * outright: no check reported, a number that is not on the list, a check reported twice. Each
 * claim is then held to what it may say, and anything short of it is the owner's (`yours`), never
 * `done`: a check the session said nothing of; a `done` without a command and a line of its
 * output, with a command that proves nothing (`echo`, `… || true`), or with evidence saying it did
 * not run; a `done` on a check that names production, a secret, money or deleting data (`hardLine`:
 * the session's sandbox reaches none of them, so it cannot have checked it there); a `failed`
 * without what it saw. A `yours` without a reason gets one; it keeps what was missing as the session
 * named it, and the part of the check it could make (a read of the code or of GitHub) when that
 * comes with a command that proves something and its output.
 */
export function checkVerify(v: VerifyVerdict, checks: string[]): { checks: VerifiedCheck[] } | { refused: string } {
  if (!checks.length) return { refused: "the card lists no check" };
  if (!v.checks.length) return { refused: "the verdict reports no check" };
  const seen = new Map<number, ClaimedCheck>();
  for (const c of v.checks) {
    if (c.n < 1 || c.n > checks.length) return { refused: `the verdict names check ${c.n}, and the card lists ${checks.length}` };
    if (seen.has(c.n)) return { refused: `the verdict reports check ${c.n} twice` };
    seen.set(c.n, c);
  }
  const yours = (check: string, why: string): VerifiedCheck => ({ check, status: "yours", why });
  return {
    checks: checks.map((check, i) => {
      const c = seen.get(i + 1);
      if (!c) return yours(check, "the verifier said nothing of it");
      const ran = { ...(c.command ? { command: c.command } : {}), ...(c.lines.length ? { lines: c.lines } : {}) };
      if (c.status === "yours") {
        // The part it could make stands only with a command that proves something and its output: words alone are dropped.
        const part = c.command && c.lines.length && !PROVES_NOTHING.test(c.command) ? { ...(c.saw ? { saw: c.saw } : {}), ...ran } : {};
        return { ...yours(check, c.why || c.missing || "the verifier gave no reason"), ...(c.missing && c.why && c.missing !== c.why ? { missing: c.missing } : {}), ...part };
      }
      if (c.status === "failed") {
        if (!c.saw && !c.lines.length) return yours(check, "the verifier said it failed and showed nothing: check it yourself");
        return { check, status: "failed", saw: c.saw || c.lines[0]!, ...ran };
      }
      const hard = hardLine(check);
      if (hard && HARD_WORDS[hard]) return yours(check, `it names ${HARD_WORDS[hard]}, which the verifier's session cannot reach`);
      if (!c.command || !c.lines.length) return yours(check, "the verifier called it done without the command and the lines that prove it");
      if (PROVES_NOTHING.test(c.command)) return yours(check, `the verifier's command proves nothing (${cut(c.command, 80)})`);
      if (DID_NOT.test(`${c.lines.join("\n")}\n${c.saw}\n${c.why}`)) return yours(check, "the verifier called it done, and its evidence says it did not run");
      return { check, status: "done", ...ran };
    }),
  };
}

/** What a card's checks come to: every one done, at least one failed, or only the owner's left. */
export function outcomeOf(checks: VerifiedCheck[]): "done" | "failed" | "yours" {
  if (checks.some((c) => c.status === "failed")) return "failed";
  return checks.every((c) => c.status === "done") ? "done" : "yours";
}

// ---- the card ----

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function evidenceLines(c: VerifiedCheck): string[] {
  return [...(c.saw ? [`  saw: ${c.saw}`] : []), ...(c.command ? [`  ran: ${c.command}`] : []), ...(c.lines ?? []).map((l) => `  > ${l}`)];
}

/** Under a check left for the owner: what was missing to run it here, then the part the verifier could make and what it showed. */
function yoursLines(c: VerifiedCheck): string[] {
  return [...(c.missing ? [`  missing: ${c.missing}`] : []), ...(c.command ? [...(c.saw ? [`  what it could check: ${c.saw}`] : []), `  ran: ${c.command}`, ...(c.lines ?? []).map((l) => `  > ${l}`)] : [])];
}

/** The card's first line up to `is merged`, as `finishMerged` wrote it: what stays when the rest is rewritten. */
export function mergedHead(question: string): string {
  const first = question.split("\n")[0]!;
  const at = first.indexOf(" is merged");
  return at < 0 ? first.replace(/[;:,.\s]+$/, "") : first.slice(0, at + " is merged".length);
}

/**
 * The card as it reaches the owner after the verifier: what failed first, each with what was seen
 * and the command, then what is still theirs with why, what was missing to run it here and the part
 * the verifier could make, then what was verified with its evidence.
 * The detail still opens with `FOLLOW_UP_HEAD`, so it stays the card a merge left (`leftForOwner`).
 */
export function verifiedCard(question: string, checks: VerifiedCheck[], commit: string | null = null): { question: string; detail: string } {
  const failed = checks.filter((c) => c.status === "failed");
  const mine = checks.filter((c) => c.status === "yours");
  const done = checks.filter((c) => c.status === "done");
  const head = mergedHead(question);
  const parts = [
    ...(failed.length ? [`${count(failed.length, "check", "checks")} failed when the verifier ran ${failed.length === 1 ? "it" : "them"}`] : []),
    ...(mine.length ? [`${count(mine.length, "check is", "checks are")} left for you`] : []),
    ...(done.length ? [`${done.length} verified`] : []),
  ];
  const sections = [
    ...(failed.length ? [["Failed when the verifier ran it:", ...failed.flatMap((c) => [`- ${c.check}`, ...evidenceLines(c)])]] : []),
    ...(mine.length ? [["Left for you:", ...mine.flatMap((c) => [`- ${c.check}${c.why ? ` (${c.why})` : ""}`, ...yoursLines(c)])]] : []),
    ...(done.length ? [[`Verified${commit ? ` at ${commit.slice(0, 7)}` : ""}:`, ...done.flatMap((c) => [`- ${c.check}`, ...evidenceLines(c)])]] : []),
  ];
  return { question: cut(`${head}; ${parts.join(", ")}`, MAX.question), detail: `${FOLLOW_UP_HEAD}\n${sections.map((s) => s.join("\n")).join("\n\n")}` };
}

/** The note a card closes with once every check passed: in parentheses, so it is never an answer of the owner's (`Db.pastAnswers`). */
export function doneNote(checks: VerifiedCheck[]): string {
  return `(verified: the verifier ran ${checks.length === 1 ? "the check" : `all ${checks.length} checks`} and ${checks.length === 1 ? "it" : "they"} passed)`;
}

/** One line per check for an event: `built the web image (docker build -t web .)`; a check left for the owner with what was missing. */
export function checksLine(checks: VerifiedCheck[], max = 220): string {
  const note = (c: VerifiedCheck) => (c.status === "yours" ? c.missing || c.why : c.command || c.why);
  return cut(checks.map((c) => `${cut(c.check, 80)}${note(c) ? ` (${cut(note(c)!, c.status === "yours" ? 80 : 60)})` : ""}`).join("; "), max);
}

/**
 * The follow-up issue a failed check proposes, as a `PROPOSE file:` block `RunManager.propose` reads:
 * a suggestion the owner accepts or rejects on What's next, never filed and never built on its own.
 * Every line of the body is quoted, so nothing the session or a builder wrote is read as a line of
 * its own.
 */
export function failedProposal(ref: string, pr: number | null, checks: VerifiedCheck[]): string | null {
  const failed = checks.filter((c) => c.status === "failed");
  if (!failed.length) return null;
  const title = cut(oneLine(`${failed.length === 1 ? cut(failed[0]!.check, 90) : `${failed.length} checks`} failed after the merge of ${pr != null ? `pull request #${pr}` : ref}`), 120);
  const body = [
    `The verifier ran the checks ${ref}'s merge left${pr != null ? ` (pull request #${pr})` : ""} on the base branch and ${failed.length === 1 ? "this one" : "these"} failed:`,
    "",
    ...failed.flatMap((c) => [`> ${c.check}`, ...evidenceLines(c).map((l) => `> ${l.trim()}`), ""]),
    "Done when: the check passes on the base branch.",
  ];
  return [`PROPOSE file: ${title}`, ...body, "END PROPOSE"].join("\n");
}

// ---- what the prompt gets ----

/** The checks for `{{card}}`, numbered from 1: the numbers a verdict names. */
export function checksText(checks: string[]): string {
  return checks.map((c, i) => `${i + 1}. ${c}`).join("\n");
}

/** Where the session stands, for `{{checks}}`. */
export function standingText(base: string, commit: string | null, pr: number | null): string {
  return `You are in a checkout of ${base}${commit ? ` at ${commit.slice(0, 12)}` : ""}, made for you and nobody else's${pr != null ? `: it holds the merge of pull request #${pr}` : ""}. Nothing is installed in it yet, and what you leave in it is thrown away.`;
}

/** What the session may reach on this machine, for `{{stack}}`. */
export function verifierStack(ports: string | null, platform: NodeJS.Platform): string {
  if (!ports) return "Your shell cannot bind a port or reach localhost: this project has not opened its local stack to sessions on this machine. A check that needs the running app, a local database or a browser on it is `yours`; in `missing`, say which of them it needs and that this project's local stack is closed to sessions on this machine (the switch is `agent.localStack`).";
  const open = `This project's local stack is open to you: your shell may start the app on the ports in SHOGUN_PORTS (${ports}; PORT holds the first) and reach it and the project's own local services on this machine. Docker itself is closed to you: never start, stop or reset a container, and a check that needs one that is not already up is \`yours\`, with the container it needs named in \`missing\`. Stop every server you started before your last message.`;
  return platform === "linux" ? `${open} On this machine each shell command has its own network: start the app and check it in one command.` : open;
}

/**
 * The range of ports a verifier session takes: the highest slot no live run and no other verifier
 * holds (`taken`), clear of the daemon's port. Runs take the lowest (`portRange`), so the two meet
 * only when every slot is held; null then.
 */
export function verifierPorts(taken: string[], daemonPort: number): string | null {
  const held = new Set(taken);
  for (let slot = STACK_SLOTS - 1; slot >= 0; slot--) {
    const range = slotRange(slot);
    const { from, to } = rangePorts(range)!;
    if (held.has(range) || (daemonPort >= from && daemonPort <= to)) continue;
    return range;
  }
  return null;
}

// ---- the record ----

export function verifyRecord(state: VerifyRecord["state"], at: number, extra: Partial<VerifyRecord> = {}): VerifyRecord {
  return { state, by: "verifier", at, ...extra };
}

/** The sessions the verifier starts on one card at most: the first, and one more when a daemon restart cut the first short. */
export const VERIFY_TRIES = 2;
/** Why a card whose session a restart cut short was given up: the one failure that is not the card's, so it is tried again. */
export const RESTARTED = "the daemon restarted while its checks ran";

/** The sessions started on a card so far; a record from before they were counted that ran or failed had one. */
export function triesOf(record: VerifyRecord | null | undefined): number {
  if (!record) return 0;
  return record.tries ?? (record.state === "waiting" ? 0 : 1);
}

/**
 * Whether a card that went to the owner as written is the verifier's once more (pure): only one a daemon
 * restart cut short (`RESTARTED`), and only while it had fewer than `VERIFY_TRIES` sessions. A card the
 * verifier itself handed back (a check failed, the rest is the owner's, any other failure) stays the owner's.
 */
export function triesAgain(record: VerifyRecord | null | undefined): boolean {
  return record?.state === "error" && record.why === RESTARTED && triesOf(record) < VERIFY_TRIES;
}

/** Whether the verifier still holds a pending card: nobody else reads it meanwhile, and it reaches nobody. */
export function heldByVerifier(card: { status: string; verify?: VerifyRecord | null }): boolean {
  return card.status === "pending" && (card.verify?.state === "waiting" || card.verify?.state === "running");
}

/** What the project's line does with its oldest waiting card on a pass. */
export type LineStep = { do: "wait" } | { do: "start"; over: boolean } | { do: "give-up"; why: string };

const mins = (ms: number) => `${Math.round(ms / 60_000)} min`;

/**
 * One pass over the oldest waiting card (pure): given up once it waited `VERIFY_WAIT_MAX_MS`
 * (it goes to the owner as written) or the role is off; started when a place is free; started over
 * the cap (`over`) once it waited `VERIFY_PLACE_WAIT_MS` for one; else it waits. The session is not
 * a run and holds no place, so a builder never waits for it.
 */
export function lineStep(waitedMs: number, o: { on: boolean; place: boolean; live?: boolean }): LineStep {
  if (!o.on) return { do: "give-up", why: "the verifier is off" };
  if (waitedMs >= VERIFY_WAIT_MAX_MS) return { do: "give-up", why: `it waited ${mins(waitedMs)} for the verifier` };
  // A project that is not live (a dry run) starts nothing, over the cap or not.
  if (o.live === false) return { do: "wait" };
  if (o.place) return { do: "start", over: false };
  return waitedMs >= VERIFY_PLACE_WAIT_MS ? { do: "start", over: true } : { do: "wait" };
}
