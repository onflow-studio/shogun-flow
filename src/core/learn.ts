// Triage learns. Every `handled` verdict names the owner's past answer it followed (`precedent`,
// a card) and the situation in a few words (`pattern`); the same answer applied three times on a
// project is proposed to the owner as a rule, through HR's proposal card. `yes` writes it under
// "Rules the owner confirmed" in the repository's own triage role file, so the team shares it and
// triage applies it without a precedent; `not this one` never proposes it again; `ask me each
// time` makes the pattern a question every time. A confirmed rule the owner answers against twice
// is withdrawn from the file, and proposed again only after three new identical answers. The pure
// parts are in `rules.ts`; this keeps the rows and writes the file.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.ts";
import { type Role, roleOnCards } from "./roles.ts";
import { normal, oneLine, overridden, proposalText, RULE_AFTER, RULE_CHOICES, ruleOn, ruleRefusal, rulesText, rulesView, type RulesView, WITHDRAW_AFTER, withoutRule, withRule } from "./rules.ts";
import type { Verdict } from "./triage.ts";
import type { Card, CardKind, TriageRule } from "./types.ts";

export interface LearnDeps {
  db: Db;
  project: string;
  /** The repository's own role files, where a confirmed rule is written; without one, nothing can be confirmed. */
  rolesDir?: string;
  /** The built-in role files: the file a repository's triage file is made from, when it has none. */
  builtInDir: string;
  roles(): Role[];
  off(): string[];
  changed(): void;
}

/** HR's proposal, as the API keeps it in the setting `<project>:hr.proposal:<card>`: this one is a rule's. */
export interface RuleProposal {
  kind: "triage-rule";
  id: number;
  what: string;
}

export class TriageLearning {
  constructor(private d: LearnDeps) {}

  private rows(): TriageRule[] {
    return this.d.db.triageRules(this.d.project);
  }

  private find(kind: CardKind, answer: string): TriageRule | null {
    return this.rows().find((r) => r.kind === kind && normal(r.answer) === normal(answer)) ?? null;
  }

  private event(type: string, summary: string, actor = "triage"): void {
    this.d.db.addEvent(this.d.project, null, actor, type, summary.slice(0, 300));
  }

  /** What `{{rules}}` holds for a card of the kind. */
  promptRules(kind: CardKind): string {
    return rulesText(this.rows().filter((r) => r.kind === kind));
  }

  /** Why the verdict is refused by what the owner said, or null. */
  refusal(v: Verdict, kind: CardKind): string | null {
    return ruleRefusal(v, this.rows().filter((r) => r.kind === kind));
  }

  /** The note on a `triage.handled` event: the precedent followed, or none (one named that is not the owner's answer is none). */
  precedentNote(card: Card, v: Verdict): string {
    if (!v.precedent) return ", no precedent";
    return this.d.db.precedent(this.d.project, card.kind, v.precedent) ? `, following card ${v.precedent}` : `, no precedent (card ${v.precedent} is not one of the owner's answers)`;
  }

  /**
   * A `handled` verdict was applied to the card. One that followed a precedent counts towards a
   * rule on the precedent's answer (the owner's words); the third opens the proposal, unless the
   * owner already decided on it.
   */
  handled(card: Card, v: Verdict): void {
    const precedent = v.precedent ? this.d.db.precedent(this.d.project, card.kind, v.precedent) : null;
    if (!precedent?.answer) return;
    const pattern = v.pattern || oneLine(precedent.before?.question ?? precedent.question).slice(0, 80);
    let rule = this.find(card.kind, precedent.answer);
    if (!rule) rule = this.d.db.addTriageRule({ project: this.d.project, kind: card.kind, pattern, answer: oneLine(precedent.answer) });
    rule = this.d.db.updateTriageRule(rule.id, { applied: rule.applied + 1, cards: [...rule.cards, card.id], ...(rule.status === "counting" && v.pattern ? { pattern } : {}) });
    if (rule.status === "counting" && rule.applied >= RULE_AFTER) this.propose(rule);
  }

  private propose(rule: TriageRule): void {
    const { question, detail } = proposalText(rule);
    const card = this.d.db.openCard({ project: this.d.project, run_id: "hr", kind: "proposal", question, detail, choices: RULE_CHOICES, recommended: null, replace: false });
    const proposal: RuleProposal = { kind: "triage-rule", id: rule.id, what: `make a rule of "${oneLine(rule.answer)}" when ${rule.pattern}` };
    this.d.db.setSetting(`${this.d.project}:hr.proposal:${card.id}`, JSON.stringify(proposal));
    this.d.db.updateTriageRule(rule.id, { status: "proposed", proposal: card.id });
    const summary = `HR proposes to ${proposal.what}: the owner decides, in the inbox`;
    this.event("hr.proposal", summary, "hr");
    this.d.db.addHrMessage({ project: this.d.project, who: "change", text: summary });
    this.d.changed();
  }

  /** The owner's click on the proposal card: `yes`, `not this one` or `ask me each time`, by index. */
  choose(card: Card, option: number): void {
    const rule = this.ruleOf(card);
    const choice = RULE_CHOICES[option];
    if (!choice) throw new Error("pick yes, not this one, or ask me each time");
    if (option === 0) {
      this.write(rule);
      this.d.db.updateTriageRule(rule.id, { status: "confirmed", proposal: null, overrides: 0 });
    } else {
      this.d.db.updateTriageRule(rule.id, { status: option === 1 ? "declined" : "ask", proposal: null });
    }
    this.close(card, "answered", choice.label);
    const said = option === 0 ? `made a rule of "${oneLine(rule.answer)}" when ${rule.pattern}: written to ${this.fileName()}, left uncommitted` : option === 1 ? `will not make a rule of "${oneLine(rule.answer)}" when ${rule.pattern}` : `wants to be asked every time when ${rule.pattern}`;
    const summary = `the owner ${said}`;
    this.event(option === 1 ? "hr.proposal.declined" : "hr.proposal.applied", summary, "owner");
    this.d.db.addHrMessage({ project: this.d.project, who: option === 1 ? "note" : "change", text: summary });
    this.d.changed();
  }

  /** The owner dismissed the proposal card: not now. The count starts again. */
  // A snooze is neither an answer nor a dismissal: nothing here counts it; the card comes back as it was.
  dismissed(card: Card): void {
    const rule = this.ruleOf(card);
    this.d.db.updateTriageRule(rule.id, { status: "counting", applied: 0, cards: [], proposal: null });
    this.close(card, "dismissed", null);
    this.event("hr.proposal.declined", `the owner left the rule for later: "${oneLine(rule.answer)}" when ${rule.pattern}`, "owner");
    this.d.changed();
  }

  /**
   * The owner answered a question triage asked. Against a confirmed rule on the card's pattern,
   * it is one override; the second withdraws the rule from the file, to be proposed again only
   * after three new identical answers.
   */
  answered(card: Card, answer: string): void {
    const rule = overridden(card, answer, this.rows());
    if (!rule) {
      // An answer as the rule says starts its count of overrides again.
      const kept = ruleOn(card, this.rows());
      if (kept?.overrides) this.d.db.updateTriageRule(kept.id, { overrides: 0 });
      return;
    }
    const overrides = rule.overrides + 1;
    if (overrides < WITHDRAW_AFTER) {
      this.d.db.updateTriageRule(rule.id, { overrides });
      this.event("triage.rule.overridden", `you answered "${oneLine(answer)}" where the rule says "${oneLine(rule.answer)}" when ${rule.pattern}: once more withdraws it`, "owner");
      return;
    }
    this.erase(rule);
    this.d.db.updateTriageRule(rule.id, { status: "counting", applied: 0, cards: [], overrides: 0 });
    this.event("triage.rule.withdrawn", `the rule "${oneLine(rule.answer)}" when ${rule.pattern} was withdrawn: you answered otherwise twice, last "${oneLine(answer)}"; proposed again after three new identical answers`);
    this.d.changed();
  }

  /** The Team page's view of the rules, from the role on cards' prompt and the rows. */
  view(): RulesView {
    const role = roleOnCards(this.d.roles(), []);
    return rulesView(role?.prompt ?? "", this.rows());
  }

  private ruleOf(card: Card): TriageRule {
    const raw = this.d.db.setting(`${this.d.project}:hr.proposal:${card.id}`);
    const proposal = raw ? (JSON.parse(raw) as Partial<RuleProposal>) : null;
    const rule = proposal?.kind === "triage-rule" && proposal.id ? this.d.db.getTriageRule(proposal.id) : null;
    if (!rule) {
      this.d.db.closeCard(card.id, "dismissed", null);
      this.d.db.deleteSetting(`${this.d.project}:hr.proposal:${card.id}`);
      throw new Error("this proposal is gone");
    }
    return rule;
  }

  private close(card: Card, status: "answered" | "dismissed", answer: string | null): void {
    this.d.db.closeCard(card.id, status, answer);
    this.d.db.deleteSetting(`${this.d.project}:hr.proposal:${card.id}`);
  }

  /** The role on cards and its file in the repository: `.shogun/roles/<name>.md`. */
  private file(): { role: Role; path: string } {
    const role = roleOnCards(this.d.roles(), this.d.off());
    if (!role) throw new Error("no role reads the cards: nothing to write the rule into");
    if (!this.d.rolesDir) throw new Error("no roles folder to write the rule into");
    return { role, path: join(this.d.rolesDir, `${role.name}.md`) };
  }

  private fileName(): string {
    const role = roleOnCards(this.d.roles(), this.d.off());
    return `.shogun/roles/${role?.name ?? "triage"}.md`;
  }

  /** Writes the rule into the repository's own file for the role on cards, made from the built-in one when there is none. */
  private write(rule: TriageRule): void {
    const { role, path } = this.file();
    const builtIn = join(this.d.builtInDir, `${role.name}.md`);
    const text = existsSync(path) ? readFileSync(path, "utf8") : existsSync(builtIn) ? readFileSync(builtIn, "utf8") : null;
    if (text === null) throw new Error(`${role.name}'s file is not there to write the rule into`);
    mkdirSync(this.d.rolesDir!, { recursive: true });
    writeFileSync(path, withRule(text, rule));
  }

  /** Takes the rule's line out of the repository's file; nothing when the file is not there. */
  private erase(rule: TriageRule): void {
    if (!this.d.rolesDir) return;
    const role = roleOnCards(this.d.roles(), this.d.off());
    const path = role && join(this.d.rolesDir, `${role.name}.md`);
    if (!path || !existsSync(path)) return;
    writeFileSync(path, withoutRule(readFileSync(path, "utf8"), rule));
  }
}
