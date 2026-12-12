// The verifier's line and what its verdict does to a card (`Verifier`): one session at a time per
// project, started from the monitor's pass, never from the hook that opened the card. The card is
// pending while the verifier holds it, so it reaches neither the inbox nor the phone; whatever goes
// wrong (no checkout, no verdict, a restart, a wait too long) it is handed on as written, never
// lost. What a verdict may claim is `checkVerify`'s, in `verifier.ts`; the session itself and the
// card's way on to the owner are the run manager's (`VerifierDeps`).
import { span } from "./clock.ts";
import { issueRef } from "./outcome.ts";
import type { Role } from "./roles.ts";
import type { TriageSessionResult } from "./triage.ts";
import type { Card, Run, VerifiedCheck, VerifyRecord } from "./types.ts";
import { checksIn, checksLine, checkVerify, doneNote, failedProposal, heldByVerifier, lineStep, outcomeOf, parseVerifyVerdict, RESTARTED, triesAgain, triesOf, verifiedCard, verifyRecord, VERIFY_TRIES } from "./verifier.ts";

/** A checkout of the base branch made for one session, with the ports it may use. */
export interface VerifyWork {
  dir: string;
  /** The commit it is at. */
  commit: string | null;
  /** The session's range of ports, when the project's local stack is open on this machine. */
  ports: string | null;
  /** Gives the checkout and the ports back. */
  free(): void;
}

/** What the verifier needs of its run manager. */
export interface VerifierDeps {
  project: string;
  db: {
    pendingCards(project: string): Card[];
    openCards(runId?: string, project?: string): Card[];
    pendForVerify(id: number, again?: boolean): boolean;
    getCard(id: number): Card | null | undefined;
    getRun(id: string): Run | null | undefined;
    setVerify(id: number, record: VerifyRecord, text?: { question: string; detail: string }): boolean;
    closeCard(id: number, status: "answered" | "dismissed", answer: string | null): void;
  };
  /** The role on follow-ups, while it is on and its agent can run a headless session; null otherwise. */
  role(): Role | null;
  /** Whether a place is free under the cap and the machine is not held. */
  place(): boolean;
  /** Whether the project is live, not a dry run. */
  live(): boolean;
  /** A checkout of the base branch's tip that is nobody else's; null when none could be made. */
  checkout(): Promise<VerifyWork | null>;
  /** Runs the role's session over the card's checks in that checkout, with its time and turn ceiling. */
  session(card: Card, run: Run, role: Role, checks: string[], work: VerifyWork): Promise<TriageSessionResult>;
  /** The card goes on as any pending card nobody reads: to triage, to the CTO's gate, to the owner. */
  handOn(card: Card): void;
  /** A `PROPOSE file:` block made a suggestion on What's next. */
  propose?(block: string, run: Run): Promise<unknown>;
  event(run: Run, type: string, summary: string): void;
  changed(): void;
  now?(): number;
}

/** The port ranges the verifier sessions of this daemon hold now, every project's: two never take one. */
export const verifierRanges = new Set<string>();

const the = (n: number) => (n === 1 ? "the check" : `the ${n} checks`);

export class Verifier {
  /** The card whose session runs now: one at a time per project. */
  private busy: number | null = null;

  constructor(private d: VerifierDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Whether the role on follow-ups is on and can run a session here. */
  on(): boolean {
    return !!this.d.role();
  }

  /** Whether a card a merge is about to leave is the verifier's first: the role is on and the card lists a check. */
  takes(detail: string | null | undefined): boolean {
    return !!this.d.role() && checksIn(detail).length > 0;
  }

  /** The card joins the project's line: it stays pending, with a `verify.queued` event. */
  queue(card: Card, run: Run): void {
    this.d.db.setVerify(card.id, verifyRecord("waiting", this.now()));
    this.d.event(run, "verify.queued", `card ${card.id}: the verifier runs ${the(checksIn(card.detail).length)} a merge left before the card reaches the owner`);
  }

  /**
   * The cards a merge left that reached the owner before the verifier could run their checks (opened by an
   * older build, while the role was off, or before a restart) and that they have not answered: each goes
   * back to pending and joins the line, once, with a `verify.queued` event saying so. A card the verifier
   * held before carries its record and is never taken again, but one: a card whose session a daemon restart
   * cut short (`triesAgain`) gets one more try, two sessions in all, since the restart was not the card's
   * fault. One the verifier itself handed back stays the owner's. Returns how many joined.
   */
  catchUp(): number {
    if (!this.d.role()) return 0;
    let joined = 0;
    for (const card of this.d.db.openCards(undefined, this.d.project)) {
      const again = triesAgain(card.verify);
      if (card.kind !== "report" || !card.run_id || (card.verify && !again) || !checksIn(card.detail).length) continue;
      const run = this.d.db.getRun(card.run_id);
      if (!run || !this.d.db.pendForVerify(card.id, again)) continue;
      const tries = triesOf(card.verify);
      this.d.db.setVerify(card.id, verifyRecord("waiting", this.now(), again ? { tries } : {}));
      const n = the(checksIn(card.detail).length);
      this.d.event(run, "verify.queued", again ? `card ${card.id}: ${RESTARTED} (attempt ${tries} of ${VERIFY_TRIES}): the verifier runs ${n} once more, the last time, and the card is out of the inbox until it has` : `card ${card.id}: left for the owner before the verifier could run ${n}; it runs them now, and the card is out of the inbox until it has`);
      joined++;
    }
    if (joined) this.d.changed();
    return joined;
  }

  /** Whether the verifier holds this pending card: nobody else reads it. */
  holds(card: Card): boolean {
    return heldByVerifier(card);
  }

  /**
   * One pass of the line, from the monitor. A card left `running` by a restart waits in the line once
   * more (`again`), and goes to the owner as written when its second session was cut short too. Then the oldest waiting card: started when a place is free, or over the cap once it
   * waited long enough; given up once it waited too long or the role is off (`lineStep`). Returns the
   * session's work when one started, for a test to wait on.
   */
  pass(): Promise<void> | null {
    const pending = () => this.d.db.pendingCards(this.d.project).filter((c) => heldByVerifier(c));
    let held = pending();
    const cut = held.filter((c) => c.verify!.state === "running" && c.id !== this.busy);
    for (const card of cut) this.again(card);
    if (cut.length) held = pending();
    if (this.busy !== null) return null;
    for (const card of held.filter((c) => c.verify!.state === "waiting")) {
      const run = card.run_id ? (this.d.db.getRun(card.run_id) ?? null) : null;
      if (!run) {
        this.giveUp(card, "its run is gone");
        continue;
      }
      const role = this.d.role();
      const waited = this.now() - card.verify!.at;
      const step = lineStep(waited, { on: !!role, place: this.d.place(), live: this.d.live() });
      if (step.do === "give-up") {
        this.giveUp(card, step.why);
        continue;
      }
      if (step.do === "wait") return null;
      this.busy = card.id;
      const tries = triesOf(card.verify) + 1;
      this.d.db.setVerify(card.id, verifyRecord("running", this.now(), { tries }));
      this.d.event(run, "verify.start", `card ${card.id}: the verifier runs ${the(checksIn(card.detail).length)} a merge left${tries > 1 ? ` (attempt ${tries} of ${VERIFY_TRIES})` : ""}${step.over ? `, over the cap: it waited ${span(waited)} for a free place` : ""}`);
      return this.read(card, run, role!)
        .catch((e) => this.giveUp(card, String((e as Error)?.message ?? e)))
        .finally(() => {
          this.busy = null;
          // Whatever happened, the card never stays the verifier's.
          const left = this.d.db.getCard(card.id);
          if (left && heldByVerifier(left)) this.giveUp(left, "the verifier did not finish");
        });
    }
    return null;
  }

  /**
   * A daemon restart cut the card's session short, which is not the card's fault: it waits in the line for one
   * more session, said in a `verify.again` event. Cut short again, after `VERIFY_TRIES` sessions in all, it goes
   * to the owner as written.
   */
  private again(card: Card): void {
    const tries = triesOf(card.verify);
    if (tries >= VERIFY_TRIES) return this.giveUp(card, `${RESTARTED} again, after ${tries} attempts`);
    this.d.db.setVerify(card.id, verifyRecord("waiting", this.now(), { tries }));
    const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
    if (run) this.d.event(run, "verify.again", `card ${card.id}: ${RESTARTED} (attempt ${tries} of ${VERIFY_TRIES}): the verifier runs ${the(checksIn(card.detail).length)} once more, the last time`);
    this.d.changed();
  }

  /** The card goes to the owner as written: the verifier itself failed, or never got to it. */
  private giveUp(card: Card, why: string): void {
    const now = this.d.db.getCard(card.id);
    if (!now || !heldByVerifier(now)) return;
    this.d.db.setVerify(card.id, verifyRecord("error", this.now(), { why, ...(now.verify?.tries ? { tries: now.verify.tries } : {}) }));
    const run = card.run_id ? this.d.db.getRun(card.run_id) : null;
    if (run) this.d.event(run, "verify.error", `card ${card.id}: ${why}: the card goes to the owner as written`);
    this.d.handOn(this.d.db.getCard(card.id)!);
    this.d.changed();
  }

  private async read(card: Card, run: Run, role: Role): Promise<void> {
    const checks = checksIn(card.detail);
    const work = await this.d.checkout();
    if (!work) return this.giveUp(card, "no checkout of the base branch could be made");
    let result: TriageSessionResult;
    try {
      result = await this.d.session(card, run, role, checks, work);
    } catch (e) {
      result = { error: String((e as Error)?.message ?? e) };
    } finally {
      work.free();
    }
    const now = this.d.db.getCard(card.id);
    if (!now || !heldByVerifier(now)) return;
    if ("error" in result) return this.giveUp(now, result.error);
    const verdict = parseVerifyVerdict(result.text);
    if (!verdict) return this.giveUp(now, "no verdict on the session's last line");
    const checked = checkVerify(verdict, checks);
    if ("refused" in checked) return this.giveUp(now, checked.refused);
    const usage = result.usage ?? null;
    await this.apply(now, run, checked.checks, work.commit, usage ? { tokens: { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite } } : {});
  }

  /**
   * The verdict applied. Every check done: the card closes itself with a note and a `verify.done`
   * event, the evidence kept on it. A check failed: the card is rewritten (what failed first, then
   * what is the owner's, then what was verified), a follow-up issue is suggested on What's next, and
   * it goes on to the owner, `verify.red`. Only the owner's left: rewritten to those, the verified
   * ones listed as done, `verify.yours`.
   */
  private async apply(card: Card, run: Run, checks: VerifiedCheck[], commit: string | null, tokens: Pick<VerifyRecord, "tokens">): Promise<void> {
    const outcome = outcomeOf(checks);
    const record = verifyRecord(outcome, this.now(), { commit, checks, ...tokens, ...(card.verify?.tries ? { tries: card.verify.tries } : {}) });
    const pr = run.pr != null ? `pull request #${run.pr}` : "the merge";
    if (outcome === "done") {
      this.d.db.setVerify(card.id, record);
      this.d.db.closeCard(card.id, "answered", doneNote(checks));
      this.d.event(run, "verify.done", `${pr}: the verifier ran ${checks.length === 1 ? "the check" : `all ${checks.length} checks`} left for the owner${commit ? ` at ${commit.slice(0, 7)}` : ""}, nothing is left: ${checksLine(checks)}`);
      this.d.changed();
      return;
    }
    if (!this.d.db.setVerify(card.id, record, verifiedCard(card.question, checks, commit))) return;
    const failed = checks.filter((c) => c.status === "failed");
    const mine = checks.filter((c) => c.status === "yours");
    if (outcome === "failed") this.d.event(run, "verify.red", `${pr}: ${failed.length === 1 ? "a check" : `${failed.length} checks`} failed when the verifier ran ${failed.length === 1 ? "it" : "them"}: ${checksLine(failed.map((c) => ({ check: c.check, status: c.status, ...(c.saw ? { why: c.saw } : {}) })))}`);
    else if (mine.length === checks.length) {
      const part = mine.filter((c) => c.command).length;
      const none = checks.length === 1 ? "could not finish the check" : `finished none of the ${checks.length} checks`;
      this.d.event(run, "verify.yours", `${pr}: the verifier ${none}${part ? ` (it made part of ${checks.length === 1 ? "it" : part})` : ""}; missing: ${checksLine(mine)}`);
    } else this.d.event(run, "verify.yours", `${pr}: ${mine.length} of ${checks.length} checks left for the owner, the verifier did the rest; missing: ${checksLine(mine)}`);
    const block = outcome === "failed" ? failedProposal(issueRef(run.issue), run.pr ?? null, checks) : null;
    if (block && this.d.propose) await this.d.propose(block, run).catch((e) => this.d.event(run, "verify.warn", `no follow-up issue was suggested: ${String((e as Error)?.message ?? e)}`));
    this.d.handOn(this.d.db.getCard(card.id)!);
    this.d.changed();
  }
}
