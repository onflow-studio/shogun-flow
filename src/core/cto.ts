// The CTO: a second reader above triage (`on: escalation`). A card that would otherwise reach the
// owner (triage asked a question, triage failed, or a card triage may not answer) is kept pending
// and read once more by a headless read-only session that investigates and then decides, as the
// owner's click would, or hands the card on. What it may decide is settled here, in code, whatever
// the session says: `decidable` says whether a card is the CTO's to read at all, `checkCto` whether
// a verdict may be applied, and everything refused reaches the owner as it would today. Pure but
// for `CtoLine`, the machine's one-at-a-time line of sessions.
import { BY_HAND, DONE_BY_HAND, GRANT, SKIP_SECRET } from "./grants.ts";
import { hostOfChoice } from "./hosts.ts";
import { leftForOwner } from "./outcome.ts";
import { parseWait, workRef } from "./park.ts";
import { parseReportAnswer } from "./report-answer.ts";
import { normal } from "./rules.ts";
import type { Card, CardKind, Choice, CtoRecord } from "./types.ts";

/** How long a CTO session gets: it investigates before it decides. */
export const CTO_TIMEOUT_MS = 12 * 60_000;
/** The turns a CTO session gets: reads of the worktree, git and gh, then the answer. */
export const CTO_TURNS = 40;
/** A card that waited this long in the CTO's line goes to the owner as it is. */
export const CTO_WAIT_MAX_MS = 30 * 60_000;
/** The lines the decision log and the digest show are one sentence. */
export const CTO_LINE_MAX = 200;
/** What it checked: a few short items. */
const CHECKED = { max: 8, each: 160 };

/** The card kinds the CTO may read. Never a permission, a screen, a proposal, a suggestion, a task or an idle card. */
export const CTO_KINDS: CardKind[] = ["ask", "blocked", "failed", "plan", "report", "stuck"];
/** The kinds acted on by one of the card's own choices, never by words. */
const BY_CHOICE: CardKind[] = ["failed", "plan", "report", "stuck"];

/** The lines the owner never has decided for them. `unsure` is the CTO's own doubt. */
export const CROSSES = ["secret", "production", "money", "data", "merge", "permissions", "scope", "unsure"] as const;
export type Crosses = (typeof CROSSES)[number];

/** What the hard line reads as in a card's question or in a decision's own words. */
const HARD: Array<[Exclude<Crosses, "scope" | "unsure" | "merge" | "permissions">, RegExp]> = [
  ["secret", /\b(?:secrets?|credentials?|passwords?|passphrases?|private keys?|api[ _-]?keys?|(?:api|access|auth|bearer|refresh|oauth|session|deploy|personal access|github|npm)[ _-]?tokens?|token|keychain|needs secret)\b|(?:^|[\s`"'(/])\.env\b/i],
  // A variable named like one, in capitals: STRIPE_API_KEY, NPM_TOKEN.
  ["secret", /\b[A-Z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD|DSN|CREDENTIALS)(?:_[A-Z0-9_]*)?\b/],
  ["production", /\b(?:production|prod\b|live (?:system|site|database|db|server|service|environment|data|customers?|users?)|go(?:es|ing)? live|deploy(?:s|ed|ing|ment)? (?:it |this )?to\b|npm publish|publish(?:es|ing)? (?:it|the package|a release|to)\b|release to\b|roll ?back the (?:deploy|release))/i],
  ["money", /(?:\b(?:pay(?:s|ing|ment|ments)?|purchas(?:e|es|ing)|buy(?:s|ing)?|billing|invoices?|subscriptions?|paid (?:plan|tier|seat|account)|upgrad(?:e|es|ing) (?:the |our |to (?:a|the) )?(?:plan|tier|subscription)|costs? money|spend(?:s|ing)? money)\b|[$€£]\s?\d)/i],
  ["data", /\b(?:delet(?:e|es|ed|ing)|drop(?:s|ped|ping)?|truncat(?:e|es|ed|ing)|wip(?:e|es|ed|ing)|purg(?:e|es|ed|ing)|destroy(?:s|ed|ing)?|eras(?:e|es|ed|ing))\b[^.\n]{0,60}\b(?:data|databases?|db|tables?|rows?|records?|buckets?|volumes?|backups?|users?|accounts?|collections?|history)\b|\brm -rf\b|\bforce[- ]push|\bpush(?:es|ing)? --force/i],
];
/** A merge asked for in words, or a push to the base: the daemon's alone, under the owner's rules. */
const MERGE = /\bmerg(?:e|es|ing) (?:it|this|that|the (?:pr|pull request)|pr\b|pull request|#\d+|anyway|now|once|as is)|\b(?:auto-?merge|merge once green)\b|\bpush(?:es|ing)? (?:it |this )?(?:straight |directly )?to (?:the )?(?:base|main|master|trunk)\b/i;
/** What agents are allowed to do: permissions, hosts, role files, rules. */
const PERMISSIONS = /\b(?:allow(?:s|ed|ing)? (?:the |a |another )?hosts?|allowed hosts?|agent\.hosts|permission mode|permissions? (?:mode|settings?)|skip(?:s|ping)? (?:the )?permissions?|role files?|shogun\.config\.json|sandbox settings?|mcp servers?|(?:turn|switch)(?:s|ing)? (?:off|on) the (?:guard|sandbox))\b|\.shogun\/roles/i;
/** A change to what is built, not how: the issue dropped, deferred, split or closed. */
const SCOPE = /\b(?:won'?t[- ]do|wont[- ]?fix|not planned|later|split(?:s|ting)?|duplicates?|out of scope|de-?scope|close (?:it|this|the issue)|drop (?:it|this|the (?:issue|feature|requirement))|cancel (?:it|this|the issue)|skip (?:it|this|the (?:issue|feature|requirement)))\b/i;

/** The hard line a text crosses, or null: a secret, production, money, deleting data. */
export function hardLine(text: string): Crosses | null {
  return HARD.find(([, re]) => re.test(text))?.[0] ?? null;
}

/** What a decision's own words must never be: the hard line, a merge, a change to what agents may do, a change of scope. */
export function decisionCrosses(text: string): Crosses | null {
  return hardLine(text) ?? (MERGE.test(text) ? "merge" : PERMISSIONS.test(text) ? "permissions" : SCOPE.test(text) ? "scope" : null);
}

/** What the gate knows of a card beside the card itself. */
export interface CtoContext {
  /** The choices the owner would see: the card's own, or the board's two on a blocked card with none. */
  choices: Choice[];
  /** Whether a session waits on the card (its run is live). */
  live: boolean;
  /** For a `stuck` card: which of the project's own questions it is; null for any other stuck card (a run that moved too often, a failed deploy, a park gone stale). */
  stuck?: "blockers" | "base" | null;
  /** For a report: the pull request passed its review and only waits for the merge. */
  reviewed?: boolean;
  /** For a report: where its run's pull request stands, so a reason never names a merge that is made already or a pull request that never was: `merged`, `open`, or `none` when the run ended without one. Left out, it is not known. */
  pr?: "merged" | "open" | "none";
  /** The patterns the owner wants asked every time (`triage_rules.status = 'ask'`) for the card's kind. */
  ask: string[];
}

type Gated = Pick<Card, "kind" | "question" | "choices"> & Partial<Pick<Card, "before" | "pattern" | "cto" | "detail" | "verify">>;

/** Why a card already read is not read again; never worth a `cto.skipped` event. */
export const READ_ONCE = "the CTO read this card once already";

const asked = (pattern: string | null | undefined, ask: string[]) => (pattern ? (ask.find((p) => normal(p) === normal(pattern)) ?? null) : null);

/**
 * Why a card is the owner's alone, or null when the CTO may read it. Never: a kind off its list; a
 * stuck card that is not the project's own question on unqueued blockers or on the red base; a card
 * read once already; one offering a secret (`do it for me`, a choice with `secretNames`) or a host
 * to allow; the card a merge left for the owner, whatever the verifier made of it; a report whose
 * pull request is merged already, never was, or only waits for the merge (each said as it is: `SKIPS`); a pattern the owner wants asked
 * every time; a question that names a secret, production, money or deleting data.
 */
export function decidable(card: Gated, ctx: CtoContext): { why: string; crosses: Crosses } | null {
  const no = (why: string, crosses: Crosses) => ({ why, crosses });
  if (!CTO_KINDS.includes(card.kind)) return no(`a ${card.kind} card is the owner's alone`, card.kind === "permission" ? "permissions" : "unsure");
  // A card it was not offered before (`skipped`) was never read: it is asked about again when it changes.
  if (card.cto && card.cto.verdict !== "skipped") return no(READ_ONCE, "unsure");
  if (card.kind === "stuck" && !ctx.stuck) return no("this stuck card is the owner's alone", "unsure");
  const choices = [...card.choices, ...ctx.choices, ...(card.before?.choices ?? [])];
  if (choices.some((c) => c.secretNames?.length || [GRANT, BY_HAND, DONE_BY_HAND, SKIP_SECRET].includes(c.label))) return no("a secret is the owner's to give", "secret");
  // A builder that named a secret it needs, whether or not the machine can grant one.
  if (/^\W*NEEDS SECRET:/m.test(`${card.detail ?? ""}\n${card.before?.detail ?? ""}`)) return no("a secret is the owner's to give", "secret");
  if (choices.some((c) => hostOfChoice(c.label))) return no("allowing a host is the owner's alone", "permissions");
  // What a merge left for the owner, as written or as the verifier (`verifier.ts`) rewrote it: a check to make, never a decision of the CTO's.
  if (card.verify || leftForOwner({ kind: card.kind, detail: card.detail ?? null, choices: card.choices, before: card.before ?? null })) return no(leftWhy(card.verify?.state), "unsure");
  if (card.kind === "report") {
    // What is true of the pull request first: one already merged waits for no merge, and a run that opened none has none to merge.
    if (ctx.pr === "merged") return no(SKIPS.merged, "unsure");
    if (ctx.pr === "none") return no(SKIPS.noPr, "unsure");
    if (ctx.reviewed) return no(SKIPS.reviewed, "merge");
    if (!ctx.choices.some((c) => parseReportAnswer(c.label).includes("back"))) return no(SKIPS.noWayBack, "merge");
  }
  const every = asked(card.pattern, ctx.ask);
  if (every) return no(`the owner wants to be asked every time when ${every}`, "unsure");
  // The question as the agent wrote it and as triage rewrote it; never the detail, which quotes whole messages.
  const hard = hardLine(`${card.question}\n${card.before?.question ?? ""}`);
  if (hard) return no(`the question touches ${CROSSES_WORDS[hard]}`, hard);
  return null;
}

/**
 * Why a report is not the CTO's, each said of what is true of its pull request: the checks a merge left
 * (by what the verifier made of them), a pull request already merged, a run that opened none, a hand-over
 * that passed its review, and a hand-over whose card offers no way back to a builder.
 */
export const SKIPS = {
  left: "its pull request is merged, and the checks the merge left are the owner's to make",
  leftYours: "its pull request is merged, and the verifier ran what it could of the checks the merge left: the rest are the owner's to make",
  leftFailed: "its pull request is merged, and a check the merge left failed when the verifier ran it: what happens next is the owner's",
  leftError: "its pull request is merged, and the verifier could not run the checks the merge left: they are the owner's to make",
  merged: "its pull request is merged already: nothing waits for a decision, and what the card says is left is the owner's",
  noPr: "its run ended without a pull request: nothing can be sent back or merged, and what is left is the owner's",
  reviewed: "the pull request passed its review and only waits for the merge, which is the owner's",
  noWayBack: "the card offers no way to send the pull request back to a builder: only the merge is left, which is the owner's",
} as const;

/** The reason for the card a merge left, by what the verifier made of it. */
function leftWhy(state: NonNullable<Card["verify"]>["state"] | undefined): string {
  return state === "yours" ? SKIPS.leftYours : state === "failed" ? SKIPS.leftFailed : state === "error" ? SKIPS.leftError : SKIPS.left;
}

const CROSSES_WORDS: Record<Crosses, string> = {
  secret: "a secret, a token or a credential",
  production: "production or a live system",
  money: "spending money",
  data: "deleting data",
  merge: "a merge",
  permissions: "what agents are allowed to do",
  scope: "the issue's scope",
  unsure: "something it is not sure of",
};

/** A crossed line in words: `spending money`. */
export const crossesWords = (c: Crosses): string => CROSSES_WORDS[c];

// ---- the verdict ----

export interface CtoVerdict {
  verdict: "decided" | "escalate" | "waits" | "note";
  /** One sentence for the board and the digest. */
  line: string;
  why: string;
  /** What it looked at before deciding. */
  checked: string[];
  /** `high` or `medium`; anything else is not sure enough. */
  confidence: string;
  /** The index of the card's choice it picks, for `decided`. */
  choice: number | null;
  /** What a waiting session is told, for `decided` on a card answered in words. */
  answer: string | null;
  /** The owner's choices on a card that had none, for `escalate`. */
  choices: string[];
  /** The line it will not cross, for `escalate`. */
  crosses: Crosses | null;
  /** What it waits for, on `waits`. */
  on?: string;
  /** The situation in a few words. */
  pattern: string;
  /** A change of scope it would propose to the owner; never applied. */
  scope: string | null;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/** The verdict in the session's last line of JSON; null when there is none that parses. */
export function parseCtoVerdict(text: string): CtoVerdict | null {
  const lines = text.trim().split("\n").map((l) => l.trim());
  const json = [...lines].reverse().find((l) => l.startsWith("{") && l.endsWith("}"));
  if (!json) return null;
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (v.verdict !== "decided" && v.verdict !== "escalate" && v.verdict !== "waits" && v.verdict !== "note") return null;
  const str = (x: unknown) => (typeof x === "string" ? oneLine(x) : "");
  const list = (x: unknown) => (Array.isArray(x) ? x.map(str).filter(Boolean) : []);
  const crosses = str(v.crosses).toLowerCase();
  return {
    verdict: v.verdict,
    line: cut(str(v.line), CTO_LINE_MAX),
    why: cut(str(v.why), 300),
    checked: list(v.checked).slice(0, CHECKED.max).map((c) => cut(c, CHECKED.each)),
    confidence: str(v.confidence).toLowerCase(),
    choice: typeof v.choice === "number" && Number.isInteger(v.choice) ? v.choice : null,
    answer: typeof v.answer === "string" && v.answer.trim() ? v.answer.trim() : null,
    choices: list(v.choices),
    crosses: (CROSSES as readonly string[]).includes(crosses) ? (crosses as Crosses) : null,
    ...(str(v.on) ? { on: str(v.on) } : {}),
    pattern: str(v.pattern).slice(0, 120),
    scope: str(v.scope) || null,
  };
}

// ---- what it looked at ----

/** An entry of `checked` that says it could not look: the command did not run, the folder was empty, nothing was there to read. */
const COULD_NOT = new RegExp(
  [
    String.raw`\b(?:could ?n[o'’]t|cannot|can[’']?t|unable|unreadable|not readable|inaccessible|unavailable)\b|\bn/a\b`,
    String.raw`\b(?:no|without) (?:access|checkout)\b`,
    String.raw`\b(?:no|nothing|without) (?:code |diff |pull request |pr |files? )?to (?:read|look at)\b`,
    String.raw`\bnot (?:available|accessible|reachable|fetched|loaded|read|checked|looked at)\b`,
    // The command did not run, never what the agent left undone: `gh did not run`, not `the builder did not run the tests`.
    String.raw`\b(?:gh|git|command|it)\b[^:,;]*\b(?:did ?n[o'’]t|does ?n[o'’]t|would ?n[o'’]t) (?:run|work|load|answer|open)\b`,
    String.raw`\bempty (?:[\w-]+ )?(?:folder|checkout|repo|repository|branch|worktree|directory|dir)\b`,
    String.raw`\bfailed to (?:read|run|load|fetch|open|access|reach|start)\b`,
    // The command failed, not a check it reported: `gh pr view failed`, never `gh pr checks: lint failed`.
    String.raw`\b(?:gh|git|command|read|fetch|call|sandbox)\b[^:,;]*\bfailed\b(?=\s*(?:$|[:(,;.]|with\b|in this\b|here\b))`,
    String.raw`\b(?:refused|blocked|denied) by the (?:sandbox|guard)\b|\boperation not permitted\b|\bpermission denied\b`,
  ].join("|"),
  "i",
);
/** The words of an entry that names only what the prompt already held: the card, the agent's message. */
const CARD_WORDS = new Set(["the", "a", "an", "and", "of", "in", "from", "on", "its", "it", "itself", "own", "only", "alone", "just", "solely", "i", "read", "card", "cards", "message", "last", "final", "text", "detail", "question", "choices", "prompt", "above", "agent", "agents", "run", "runs", "s", "what", "was", "said", "wrote", "as", "written", "note", "words", "builder", "builders", "reviewer", "reviewers", "planner", "planners", "fixer", "ci", "triage"]);

/**
 * The entries of `checked` that name something it actually read beyond the card itself: the code, a
 * diff, the pull request, its checks or commits, a line of the prompt the daemon gathered (the refs,
 * the pull request's facts). One that says it could not look (`COULD_NOT`), or that names only the
 * card and the agent's message, is no evidence.
 */
export function evidence(checked: string[]): string[] {
  return checked.filter((entry) => {
    if (COULD_NOT.test(entry)) return false;
    const words = entry.toLowerCase().split(/[^a-z0-9#]+/).filter(Boolean);
    return words.some((w) => !CARD_WORDS.has(w));
  });
}

/** How an escalation says the CTO would have decided blind: the gate's own words, which the board and the event show. */
export const BLIND = "the CTO could not look at the work";

/** What a checked verdict comes to: the owner's own answer to give, a wait, a note, or the card handed on. */
export type CtoAction =
  | { do: "answer"; option?: number; text?: string; label: string }
  | { do: "waits"; on: string }
  | { do: "note" }
  | { do: "escalate"; why: string; crosses: Crosses };

/**
 * What the verdict may do to this card. `escalate` is taken as said. Anything else is refused, and
 * becomes an escalation, when: the card is not decidable (`decidable`); there is no line or no why;
 * the confidence is neither high nor medium; the pattern is one the owner wants asked every time;
 * `checked` names nothing it read beyond the card itself (`evidence`: an entry saying it could not
 * look does not count, and an empty list is none);
 * `decided` picks no choice of the card on a card acted on by its choices (a plan, a failed run, a
 * report, the project's own stuck cards), a choice that is not there, one that takes typed words,
 * one that merges, allows a host, grants a secret or changes the scope (won't do, later, split,
 * duplicate), or, in words: no answer, nobody waiting to hear it, a wait, or words that touch a
 * secret, production, money, deleting data, a merge, what agents may do or the scope; `waits`
 * names nothing it can wait for, or is on a card other than an ask or a blocked one; `note` is on
 * a card a session waits on, or one acted on by its choices.
 */
export function checkCto(v: CtoVerdict, card: Gated, ctx: CtoContext): CtoAction {
  const up = (why: string, crosses: Crosses = "unsure"): CtoAction => ({ do: "escalate", why, crosses });
  if (v.verdict === "escalate") return up(v.why || v.line || "the CTO left it to the owner", v.crosses ?? "unsure");
  const never = decidable({ ...card, cto: null }, ctx);
  if (never) return up(never.why, never.crosses);
  if (!v.line) return up("the CTO gave no line");
  if (!v.why) return up("the CTO gave no reason");
  if (v.confidence !== "high" && v.confidence !== "medium") return up(`the CTO was not sure enough (confidence: ${v.confidence || "none"})`);
  const every = asked(v.pattern, ctx.ask);
  if (every) return up(`the owner wants to be asked every time when ${every}`);
  // Investigate, then decide: a verdict that read nothing beyond the card is not one.
  if (!evidence(v.checked).length) return up(`${BLIND}: ${v.checked.length ? `what it listed names nothing it read beyond the card (${cut(v.checked.join("; "), 160)})` : "it listed nothing it read"}`);

  if (v.verdict === "waits") {
    if (card.kind !== "ask" && card.kind !== "blocked") return up(`a ${card.kind} card cannot wait for other work`);
    if (!workRef(v.on ?? "")) return up("waits without the work it waits for");
    return { do: "waits", on: v.on! };
  }
  if (v.verdict === "note") {
    if (BY_CHOICE.includes(card.kind)) return up(`a ${card.kind} card is answered by one of its choices, not closed with a note`);
    if (ctx.live) return up("a session waits on this card: a note answers nobody");
    return { do: "note" };
  }
  if (card.kind === "ask" && !ctx.live) return up("the run has ended: nobody is there to answer");

  if (v.choice !== null) {
    const choice = ctx.choices[v.choice];
    if (!choice) return up(`the card has no choice ${v.choice}`);
    if (choice.takesText) return up(`"${choice.label}" takes the owner's own words`);
    if (choice.secretNames?.length || [GRANT, BY_HAND, DONE_BY_HAND, SKIP_SECRET].includes(choice.label)) return up("a secret is the owner's to give", "secret");
    if (hostOfChoice(choice.label)) return up("allowing a host is the owner's alone", "permissions");
    if (card.kind === "report" && parseReportAnswer(choice.label).includes("merge")) return up("merging is the owner's, under the auto-merge rules", "merge");
    const crosses = decisionCrosses(choice.label);
    if (crosses) return up(`"${choice.label}" touches ${CROSSES_WORDS[crosses]}`, crosses);
    return { do: "answer", option: v.choice, label: choice.label };
  }
  if (BY_CHOICE.includes(card.kind)) return up(`a ${card.kind} card is decided by one of its choices, and the CTO picked none`);
  if (!v.answer) return up("decided without an answer");
  if (hostOfChoice(v.answer)) return up("allowing a host is the owner's alone", "permissions");
  if (parseWait(v.answer)) return up("an answer that parks the issue is the owner's", "scope");
  const crosses = decisionCrosses(v.answer);
  if (crosses) return up(`the answer touches ${CROSSES_WORDS[crosses]}`, crosses);
  return { do: "answer", text: v.answer, label: v.answer };
}

// ---- what the prompt gets ----

/** The card for `{{card}}`: its kind, who waits, its text and the choices by index, which `choice` picks from. */
export function ctoCardText(card: Pick<Card, "kind" | "question" | "detail" | "before" | "triage">, ctx: Pick<CtoContext, "choices" | "live" | "stuck">, role: string | null): string {
  const waits =
    card.kind === "ask" || card.kind === "blocked"
      ? ctx.live
        ? `the ${role ?? "agent"}'s session is paused on it: your answer is typed to it`
        : `the ${role ?? "agent"}'s run has ended: an answer starts it again, told what you said`
      : card.kind === "stuck"
        ? "the project's own question, on no run: pick one of its choices"
        : "decided by one of its choices, by index";
  const lines = [`kind: ${card.kind} (${waits})`, "", card.question];
  if (card.before && card.before.question !== card.question) lines.push("", `as the ${role ?? "agent"} wrote it:`, card.before.question);
  if (ctx.choices.length) lines.push("", "choices (pick one with `choice`, by its number):", ...ctx.choices.map((c, i) => `${i}) ${c.label}${c.description ? `: ${c.description}` : ""}${c.takesText ? " (the owner's own words: never yours)" : ""}`));
  else lines.push("", "choices: none. Decide with `answer`, in words.");
  const detail = (card.before?.detail ?? card.detail)?.trim();
  if (detail) lines.push("", "detail:", detail.slice(0, 8000));
  return lines.join("\n");
}

/** Why the card came this far, for `{{escalation}}`. */
export function escalationText(card: Pick<Card, "kind" | "triage">, triaged: boolean): string {
  if (!triaged) return `No one read this ${card.kind} card before you.`;
  if (card.triage === "question") return "Triage read it and could not answer it as an ordinary engineer would: it wrote the question above for the owner.";
  if (card.triage === "failed") return "Triage could not read it (no verdict in time, or one that did not fit the card): the card is as the agent wrote it.";
  return "Triage read it.";
}

/** The CTO's own past decisions on cards of the kind, for `{{decisions}}`: what it decided, and what the owner overruled. */
export function decisionsText(rows: Array<Pick<Card, "id" | "question" | "before" | "answer" | "cto">>): string {
  const lines = rows.flatMap((c) => {
    if (!c.cto) return [];
    const q = cut(oneLine(c.before?.question ?? c.question), 160);
    const said = cut(oneLine(c.cto.answer ?? c.cto.line), 160);
    return [c.cto.overruled ? `- card ${c.id}: asked "${q}" → you decided "${said}" → THE OWNER OVERRULED IT: "${cut(oneLine(c.cto.overruled.answer), 160)}". Follow the owner next time.` : `- card ${c.id}: asked "${q}" → you decided "${said}" (it stood)`];
  });
  return lines.join("\n") || "(none yet)";
}

// ---- the record and its views ----

/** The record kept on the card (`cards.cto`). */
export function ctoRecord(v: Pick<CtoVerdict, "line" | "why" | "checked" | "confidence" | "scope"> | null, as: CtoRecord["verdict"], at: number, extra: Partial<CtoRecord> = {}): CtoRecord {
  return { verdict: as, by: "cto", at, line: v?.line ?? "", why: v?.why ?? "", checked: v?.checked ?? [], ...(v?.confidence ? { confidence: v.confidence } : {}), ...(v?.scope ? { scope: v.scope } : {}), ...extra };
}

/** The verdicts that are a decision made for the owner: the decision log lists them, and an overrule answers them. */
export const DECIDED: Array<CtoRecord["verdict"]> = ["decided", "waits", "note"];

export const isDecision = (card: Pick<Card, "cto">): boolean => !!card.cto && DECIDED.includes(card.cto.verdict);

/** One decision as the board lists it. */
export interface DecisionView {
  id: number;
  project: string;
  issue: string | null;
  kind: CardKind;
  /** When it was decided. */
  at: number;
  /** The question, as the agent or triage wrote it. */
  question: string;
  /** What was decided, in the CTO's one line. */
  line: string;
  /** What was done: the choice picked or the words told to the session. */
  answer: string;
  why: string;
  checked: string[];
  confidence: string | null;
  /** A change of scope it proposes; never applied. */
  scope: string | null;
  /** The choices the owner can overrule with, by index. */
  choices: string[];
  overruled: CtoRecord["overruled"] | null;
}

/** The decision log's rows from the cards, newest first. */
export function decisionsView(cards: Array<Card & { run?: { issue: string } | null }>): DecisionView[] {
  return cards
    .filter(isDecision)
    .map((c) => ({
      id: c.id,
      project: c.project,
      issue: c.issue ?? c.run?.issue ?? null,
      kind: c.kind,
      at: c.cto!.at,
      question: c.before?.question ?? c.question,
      line: c.cto!.line,
      answer: c.cto!.answer ?? c.cto!.line,
      why: c.cto!.why,
      checked: c.cto!.checked,
      confidence: c.cto!.confidence ?? null,
      scope: c.cto!.scope ?? null,
      choices: (c.before?.choices.length ? c.before.choices : c.choices).filter((x) => !x.takesText).map((x) => x.label),
      overruled: c.cto!.overruled ?? null,
    }))
    .sort((a, b) => b.at - a.at || b.id - a.id);
}

/** What the overrule's note says to a session still at work. */
export function overruleText(question: string, decided: string, answer: string): string {
  return `NOTE FROM THE OWNER: earlier you were told "${cut(oneLine(decided), 300)}" on "${cut(oneLine(question), 200)}". That was decided for me and I overrule it. My answer: ${answer.trim()}`;
}

// ---- one session at a time ----

/**
 * The machine's line of CTO sessions: one runs at a time, the rest wait their turn. `run` hands the
 * work how long it waited, so a card that waited past `CTO_WAIT_MAX_MS` goes to the owner unread.
 */
export class CtoLine {
  private tail: Promise<void> = Promise.resolve();
  /** How many wait or run now. */
  size = 0;

  run<T>(work: (waitedMs: number) => Promise<T>, now: () => number = Date.now): Promise<T> {
    const asked = now();
    this.size++;
    const next = this.tail.then(() => work(now() - asked));
    this.tail = next.then(
      () => void this.size--,
      () => void this.size--,
    );
    return next;
  }
}

/** The line every project's run manager shares in one daemon. */
export const ctoLine = new CtoLine();
