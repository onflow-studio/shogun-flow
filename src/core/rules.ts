// What triage learns, the pure part: a rule as one line of the role file under "Rules the owner
// confirmed", the section read back, what `{{rules}}` says, the proposal card's text, which
// verdicts the owner's choices refuse, and the Team page's view. The board reads this too; the
// rows and the files are `TriageLearning`'s (`learn.ts`).
import type { Verdict } from "./triage.ts";
import type { Card, CardKind, TriageRule } from "./types.ts";

/** The heading in the role file the confirmed rules live under. */
export const RULES_HEADING = "## Rules the owner confirmed";
/** What the section says before its first rule. */
const RULES_INTRO = "The owner said these once, on three cards each. Apply them without a precedent, and name the rule's pattern in `pattern`.";
/** The same answer this often becomes a proposal. */
export const RULE_AFTER = 3;
/** The owner answering a confirmed rule's question otherwise this often withdraws it. */
export const WITHDRAW_AFTER = 2;
/** The proposal card's choices, in order: the owner's click is one of them by index. */
export const RULE_CHOICES = [
  { label: "yes", description: "write the rule into the triage role file; triage applies it from now on" },
  { label: "not this one", description: "never propose this one again" },
  { label: "ask me each time", description: "triage asks you every time it sees this" },
];

export interface Rule {
  kind: CardKind;
  pattern: string;
  answer: string;
}

/** Text as compared: one line, lowercase, no trailing full stop. */
export function normal(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase().replace(/[.!]+$/, "");
}

export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const article = (kind: CardKind) => (/^[aeiou]/.test(kind) ? "an" : "a");
const RULE_LINE = /^- on an? (\w+) card, when (.+?): (.+)$/;

/** A rule as one line of the section: `- on a blocked card, when main is red on a check the branch did not touch: bring main in and carry on`. */
export function ruleLine(rule: Rule): string {
  return `- on ${article(rule.kind)} ${rule.kind} card, when ${oneLine(rule.pattern).replace(/:/g, ";")}: ${oneLine(rule.answer)}`;
}

/** The rules written under the heading in a prompt (or a whole role file): each line that reads as one. */
export function confirmedRules(text: string): Rule[] {
  const at = text.indexOf(RULES_HEADING);
  if (at < 0) return [];
  const section = text.slice(at + RULES_HEADING.length).split(/\n(?=#)/)[0]!;
  return section
    .split("\n")
    .map((l) => l.match(RULE_LINE))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ kind: m[1] as CardKind, pattern: m[2]!.trim(), answer: m[3]!.trim() }));
}

/** The role file with the rule added under the heading, which is appended when the file has none. */
export function withRule(file: string, rule: Rule): string {
  const line = ruleLine(rule);
  const at = file.indexOf(RULES_HEADING);
  if (at < 0) return `${file.trimEnd()}\n\n${RULES_HEADING}\n\n${RULES_INTRO}\n\n${line}\n`;
  const head = file.slice(0, at + RULES_HEADING.length);
  const rest = file.slice(at + RULES_HEADING.length);
  const next = rest.search(/\n(?=#)/);
  const section = next < 0 ? rest : rest.slice(0, next);
  const after = next < 0 ? "" : rest.slice(next);
  return `${head}${section.trimEnd()}\n${line}\n${after ? `\n${after.replace(/^\n+/, "")}` : ""}`;
}

/** The role file without the rule's line; as it was when the line is not there. */
export function withoutRule(file: string, rule: Rule): string {
  const lines = file.split("\n");
  const i = lines.findIndex((l) => sameRule(l, rule));
  if (i < 0) return file;
  lines.splice(i, 1);
  return lines.join("\n");
}

function sameRule(line: string, rule: Rule): boolean {
  const m = line.match(RULE_LINE);
  return !!m && m[1] === rule.kind && normal(m[2]!) === normal(rule.pattern.replace(/:/g, ";")) && normal(m[3]!) === normal(rule.answer);
}

const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** What `{{rules}}` says: the patterns to ask about every time, and the answers counted so far, with the words to reuse. */
export function rulesText(rows: TriageRule[]): string {
  const ask = rows.filter((r) => r.status === "ask");
  const counting = rows.filter((r) => (r.status === "counting" && r.applied > 0) || r.status === "proposed");
  const out: string[] = [];
  if (ask.length) out.push("ask the owner every time, they said so (a question, never handled):", ...ask.map((r) => `- when ${r.pattern}`));
  if (counting.length) out.push("answers counted towards a rule so far (reuse the pattern's words when it is the same situation):", ...counting.map((r) => `- when ${r.pattern}: "${r.answer}" (${times(r.applied)})`));
  return out.join("\n") || "(none yet)";
}

/** The proposal card's question and detail. */
export function proposalText(rule: TriageRule): { question: string; detail: string } {
  return {
    question: `Three times I answered '${oneLine(rule.answer)}' when ${rule.pattern}. Make it a rule?`,
    detail: [`on ${article(rule.kind)} ${rule.kind} card`, `pattern: ${rule.pattern}`, `answer: ${oneLine(rule.answer)}`, `cards: ${rule.cards.map((c) => `#${c}`).join(", ")}`, "", `yes writes it under "${RULES_HEADING.slice(3)}" in .shogun/roles/ and triage applies it from then on; not this one never proposes it again; ask me each time makes it a question every time.`].join("\n"),
  };
}

/** Why a verdict is refused by what the owner said: `handled` on a pattern they want asked every time. */
export function ruleRefusal(v: Pick<Verdict, "verdict" | "pattern">, rows: TriageRule[]): string | null {
  if (v.verdict !== "handled" || !v.pattern) return null;
  const ask = rows.find((r) => r.status === "ask" && normal(r.pattern) === normal(v.pattern!));
  return ask ? `handled on a pattern you want asked every time: ${ask.pattern}` : null;
}

/** How long a planner's question waits for the owner before the planner's own recommendation is taken. */
export const RECOMMENDED_AFTER_MS = 3_600_000;

/**
 * The choice a planner's question goes on with when the owner has not answered it in
 * `RECOMMENDED_AFTER_MS`: the one the planner marked `(Recommended)`. A plan is the owner's to read and
 * change before it is built, so the choice can be undone; a question on a pattern the owner wants asked
 * every time never goes on its own. Null otherwise.
 */
export function takesRecommended(card: Pick<Card, "kind" | "recommended" | "choices" | "pattern" | "ts">, place: string | null, rows: TriageRule[], now: number): number | null {
  if (card.kind !== "ask" || place !== "plan" || card.recommended === null) return null;
  if (!/\(recommended\)/i.test(card.choices[card.recommended]?.label ?? "")) return null;
  if (now - card.ts < RECOMMENDED_AFTER_MS) return null;
  if (card.pattern && rows.some((r) => r.status === "ask" && normal(r.pattern) === normal(card.pattern!))) return null;
  return card.recommended;
}

/** The confirmed rule on the card's pattern, or null. */
export function ruleOn(card: Pick<Card, "kind" | "pattern">, rows: TriageRule[]): TriageRule | null {
  if (!card.pattern) return null;
  return rows.find((r) => r.status === "confirmed" && r.kind === card.kind && normal(r.pattern) === normal(card.pattern!)) ?? null;
}

/** The rule the owner's answer to a triage question goes against, or null: a confirmed one on the card's pattern, answered otherwise. */
export function overridden(card: Pick<Card, "kind" | "pattern">, answer: string, rows: TriageRule[]): TriageRule | null {
  const rule = ruleOn(card, rows);
  return rule && normal(rule.answer) !== normal(answer) ? rule : null;
}

/** The Team page's view of one rule. */
export interface RuleView extends Rule {
  status: TriageRule["status"];
  applied: number;
  /** The cards it was applied to, for a pending one. */
  cards: number[];
}

export interface RulesView {
  /** In the role file, each with how often triage applied it. */
  confirmed: RuleView[];
  /** Counted towards a proposal, or proposed: how many of three. */
  pending: RuleView[];
  /** What the owner wants asked every time. */
  asked: RuleView[];
}

/** The rules as the Team page lists them: the file's confirmed ones with their counts, the pending ones, the asked ones. */
export function rulesView(prompt: string, rows: TriageRule[]): RulesView {
  const view = (r: TriageRule): RuleView => ({ kind: r.kind, pattern: r.pattern, answer: r.answer, status: r.status, applied: r.applied, cards: r.cards });
  const confirmed = confirmedRules(prompt).map((rule) => {
    const row = rows.find((r) => r.status === "confirmed" && r.kind === rule.kind && normal(r.pattern) === normal(rule.pattern) && normal(r.answer) === normal(rule.answer));
    return row ? view(row) : { ...rule, status: "confirmed" as const, applied: 0, cards: [] };
  });
  return {
    confirmed,
    pending: rows.filter((r) => (r.status === "counting" && r.applied > 0) || r.status === "proposed").map(view),
    asked: rows.filter((r) => r.status === "ask").map(view),
  };
}
