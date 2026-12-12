// The merge train's driver: one train at a time per project, its state one setting in the database
// (`<project>:train`), every step an event. The decisions are `src/core/train.ts`'s (pure); this
// asks the code host, the yard (the daemon's own checkout, where a train's branch is built) and the
// run manager, which merges nothing itself while a train is on.
import { failsOnBase, short } from "./base.ts";
import { afterRed, carResult, formBatch, leftOf, readTrain, staleBranches, stuckCardText, TRAIN_DEFAULTS, TRAIN_ONE_BY_ONE, TRAIN_RETRY, trainBranch, trainName, trainText, whyWaits, type Car, type Rider, type TrainConfig, type TrainState, type Waiting } from "./train.ts";
import type { CodeHost, PrState } from "./types.ts";

/** Where a train's branch is built: a checkout of the daemon's own, never a run's. */
export interface TrainYard {
  /**
   * Builds `branch` from the base branch's tip with each rider merged in order (a merge commit each,
   * so its commits are the train's too) and pushes it. A rider whose branch is no longer at `head`,
   * or that conflicts with what is on the train already, is left out and named. Nothing is pushed
   * when nobody is taken. Throws when the checkout, a merge or the push fails for another reason.
   */
  build(o: { branch: string; base: string; n: number; riders: Array<{ pr: number; head: string; branch: string; title: string }> }): Promise<{ head: string; base: string; taken: number[]; left: Array<{ pr: number; why: string }> }>;
  /** Deletes a train's branch on the remote (which closes its pull request); one already gone is fine. Never any other branch. */
  drop(branch: string): Promise<void>;
  /** The train branches on the remote. */
  branches(): Promise<string[]>;
  /** Removes the yard's checkout; made again on the next build. */
  clean(): Promise<void>;
}

/** A merged train's rider is closed by the daemon when the code host has not marked it merged after this long. */
export const LAND_GRACE_MS = 2 * 60_000;
const SETTING = "train";

export interface TrainDeps {
  project: string;
  baseBranch: string;
  db: { setting(key: string): string | null; setSetting(key: string, value: string): void; addEvent(project: string, runId: string | null, actor: string, type: string, summary: string): void };
  codeHost: CodeHost;
  yard?: TrainYard;
  /** `merge.train`, and whether the daemon may merge at all here: auto-merge on on this machine, the project live. */
  config(): { train?: Partial<TrainConfig>; auto: boolean; live: boolean };
  /** Why nothing may merge now (a release whose check failed after it went live), or null: a green train waits with its riders aboard. */
  held?(): string | null;
  /** The branch a rider's run works on. */
  branchOf(run: string): string | null;
  /** The checks failing on the base branch now; null when it could not be read. */
  baseFailed(): Promise<string[] | null>;
  /** The base is red on what a train failed on: the red base's own handling takes it (a ci-fixer on the base). */
  baseRed(): Promise<void>;
  /** A rider's pull request is in the base with its train: the run manager finishes it as any merge. */
  /** `closed`: the code host did not mark it merged, so its issue was not closed by the merge either. */
  merged(rider: Rider, train: { n: number; pr: number; closed: boolean }): Promise<void>;
  /** A rider alone on a red train: it goes back as a red pull request does. */
  red(rider: Rider, train: { n: number; pr: number; failed: string[] }): Promise<void>;
  /** Opens the one card for a train the rules could not resolve; its id. */
  card(text: { question: string; detail: string }): number;
  /** Whether that card still waits for the owner. */
  cardOpen(id: number): boolean;
  closeCard(id: number, why: string): void;
  changed(): void;
}

export class Trains {
  /** One step at a time: a pass, the owner's answer and the clean-up never write the state over each other. */
  private turn: Promise<unknown> = Promise.resolve();
  /** Whether this pass's train ended with its riders merged or sent back: they are out of the line by the next pass. */
  private settled = false;
  /** The last wait a green train said, so each is said once. */
  private said: string | null = null;

  constructor(private d: TrainDeps) {}

  private key(): string {
    return `${this.d.project}:${SETTING}`;
  }

  state(): TrainState {
    return readTrain(this.d.db.setting(this.key()));
  }

  private save(s: TrainState): void {
    const text = JSON.stringify(s);
    if (text === this.d.db.setting(this.key())) return;
    this.d.db.setSetting(this.key(), text);
    this.d.changed();
  }

  private say(type: string, summary: string): void {
    this.d.db.addEvent(this.d.project, null, "shogun", type, summary);
  }

  private queued<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work, work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  config(): TrainConfig {
    return { ...TRAIN_DEFAULTS, ...this.d.config().train };
  }

  /** Whether reviewed pull requests take the train here and now: turned on, with auto-merge on and live, a yard and a code host that opens pull requests, and not set aside by the owner. */
  on(): boolean {
    const c = this.d.config();
    return this.config().on && c.auto && c.live && !!this.d.yard && !!this.d.codeHost.openPr && !this.state().off;
  }

  /** The checks a pull request neither waits for nor is red on while the train is on. */
  slow(): string[] {
    return this.on() ? this.config().slow : [];
  }

  /** Whether the project ever had a train: without one there is nothing to tidy. */
  used(): boolean {
    return this.d.db.setting(this.key()) !== null;
  }

  /** Whether the pull request is on a train that merged: the train closes it, and the merge line leaves it alone. */
  landed(pr: number): boolean {
    return this.state().landed?.riders.some((r) => r.pr === pr) ?? false;
  }

  /** Why a reviewed pull request has not merged yet. */
  why(pr: number): string {
    return whyWaits(this.state(), pr, this.d.baseBranch);
  }

  /**
   * What every pass does whether the train is on or not: a merged train's riders are finished, a
   * train still out when it was turned off is taken apart, a card the owner closed counts as "try
   * again", and the owner's "one at a time" ends once the merge line is empty.
   */
  tidy(lineLength: number, now = Date.now()): Promise<void> {
    return this.queued(async () => {
      if (this.d.db.setting(this.key()) === null) return;
      const s = this.state();
      if (s.landed) await this.land(s, now);
      if (s.stuck && !this.d.cardOpen(s.stuck.card)) this.retry(s, now);
      if (s.off && lineLength === 0) {
        s.off = false;
        this.say("train.on", "the merge line is empty: the next reviewed pull requests take a train again");
      }
      const c = this.d.config();
      if (!(this.config().on && c.auto) && (s.car || s.batches.length || s.stuck || s.base)) {
        if (s.stuck) this.d.closeCard(s.stuck.card, "the merge train is off");
        if (s.car) {
          this.say("train.left", `${trainName(s.car)} is taken apart: the merge train was turned off`);
          await this.dissolve(s, s.car);
        }
        s.batches = [];
        s.stuck = null;
        s.base = null;
        s.left = {};
      }
      this.save(s);
    });
  }

  /**
   * A pass over the train with the reviewed pull requests that may ride now (`waiting`, in the
   * line's order) and how many more a reviewer is still reading (`near`): the train out is read,
   * and when none is, the next one forms.
   */
  pass(waiting: Waiting[], near: number, now = Date.now()): Promise<void> {
    return this.queued(async () => {
      const s = this.state();
      const here = new Set(waiting.map((w) => String(w.pr)));
      for (const w of waiting) s.since[String(w.pr)] ??= now;
      for (const k of Object.keys(s.since)) if (!here.has(k)) delete s.since[k];
      for (const k of Object.keys(s.left)) if (!here.has(k)) delete s.left[k];
      s.batches = s.batches.map((b) => b.filter((pr) => here.has(String(pr)))).filter((b) => b.length);
      try {
        if (s.stuck) return;
        if (s.base) {
          const failing = await this.d.baseFailed();
          if (failing && !failsOnBase(s.base.checks, failing)) {
            this.say("train.on", `${this.d.baseBranch} no longer fails ${s.base.checks.join(", ")}: the train forms again`);
            s.base = null;
          }
        }
        this.settled = false;
        if (s.car) await this.check(s, waiting, now);
        // Riders that just merged or went back are still in this pass's list: the next train forms on the next pass.
        if (!s.car && !s.base && !s.stuck && !this.settled) await this.form(s, waiting, near, now);
      } finally {
        this.save(s);
      }
    });
  }

  /** After a start: a build the stop cut short goes back to the line, and a train branch or checkout left behind is removed. */
  reconcile(): Promise<void> {
    return this.queued(async () => {
      if (!this.d.yard || (!this.config().on && this.d.db.setting(this.key()) === null)) return;
      const s = this.state();
      if (s.car && s.car.pr == null) {
        this.say("train.cleaned", `${trainName(s.car)} was being built when the daemon stopped: its pull requests take the next train`);
        s.batches.unshift(s.car.riders.map((r) => r.pr));
        s.car = null;
      }
      try {
        for (const branch of staleBranches(await this.d.yard.branches(), s.car?.branch ?? null)) {
          await this.d.yard.drop(branch);
          this.say("train.cleaned", `the train branch ${branch} was left behind: deleted`);
        }
      } catch (e) {
        this.say("train.warn", `the train branches left behind could not be read: ${(e as Error).message}`);
      }
      await this.d.yard.clean().catch(() => undefined);
      this.save(s);
    });
  }

  /** The owner's choice on the train's card. True when the card was the train's. */
  answer(card: number, label: string | undefined, by: string): Promise<boolean> {
    return this.queued(async () => {
      const s = this.state();
      if (s.stuck?.card !== card) return false;
      if (!label) return true;
      this.d.closeCard(card, label);
      this.d.db.addEvent(this.d.project, null, by, "answer", `stuck: ${label}`);
      if (label === TRAIN_ONE_BY_ONE) {
        s.stuck = null;
        s.off = true;
        s.batches = [];
        s.left = {};
        this.say("train.off", "the owner set the merge train aside: the reviewed pull requests merge one at a time until the merge line is empty");
        if (s.car) await this.dissolve(s, s.car);
      } else this.retry(s, Date.now());
      this.save(s);
      return true;
    });
  }

  private retry(s: TrainState, now: number): void {
    s.stuck = null;
    if (s.car) s.car.at = now;
    this.say("train.retry", s.car ? `${trainName(s.car)} is tried again` : "the merge train is tried again");
  }

  /** Takes a train apart: its branch is deleted, which closes its pull request; its riders stay in the merge line. */
  private async dissolve(s: TrainState, car: Car): Promise<void> {
    s.car = null;
    try {
      await this.d.yard?.drop(car.branch);
    } catch (e) {
      this.say("train.warn", `the branch ${car.branch} could not be deleted: ${(e as Error).message}`);
    }
  }

  /** The train stops for the owner: one card, and nothing moves until it is answered. */
  private stop(s: TrainState, car: Car | null, why: string): void {
    const card = this.d.card(stuckCardText(car, why, this.d.baseBranch));
    s.stuck = { card, why };
    this.say("train.stuck", `${car ? trainName(car) : "the merge train"} is stopped for the owner: ${why}`);
  }

  private async form(s: TrainState, waiting: Waiting[], near: number, now: number): Promise<void> {
    const cfg = this.config();
    const batch = formBatch({ waiting, batches: s.batches, since: s.since, max: cfg.max, waitMs: cfg.waitMinutes * 60_000, near, now });
    s.batches = batch.batches;
    if (!batch.take) return;
    const n = s.next++;
    const car: Car = { n, branch: trainBranch(n), pr: null, url: null, head: null, riders: batch.take.map((w) => ({ pr: w.pr, head: w.head, run: w.run, title: w.title })), at: now, reruns: 0, rerunAt: null };
    s.car = car;
    // Kept before the build: a daemon stopped meanwhile knows of the branch.
    this.save(s);
    const base = this.d.baseBranch;
    let built: Awaited<ReturnType<TrainYard["build"]>>;
    try {
      built = await this.d.yard!.build({ branch: car.branch, base, n, riders: car.riders.map((r) => ({ pr: r.pr, head: r.head, title: r.title, branch: this.d.branchOf(r.run) ?? "" })) });
    } catch (e) {
      s.car = null;
      return this.stop(s, car, `its branch could not be built: ${(e as Error).message}`.slice(0, 300));
    }
    for (const l of built.left) {
      s.left[String(l.pr)] = { n, why: l.why };
      this.say("train.left", `pull request #${l.pr} is left out of train ${n}: ${l.why}`);
    }
    car.riders = car.riders.filter((r) => built.taken.includes(r.pr));
    if (!car.riders.length) {
      s.car = null;
      return;
    }
    car.head = built.head;
    try {
      const made = await this.d.codeHost.openPr!({ branch: car.branch, base, ...trainText(car, base) });
      car.pr = made.number;
      car.url = made.url;
    } catch (e) {
      await this.dissolve(s, car);
      return this.stop(s, car, `its pull request could not be opened: ${(e as Error).message}`.slice(0, 300));
    }
    for (const r of car.riders) delete s.left[String(r.pr)];
    this.say("train.formed", `${trainName(car)} formed, ${batch.why}: ${base} at ${short(built.base)} with each merged in order, the full checks run once on pull request #${car.pr}`);
  }

  private async check(s: TrainState, waiting: Waiting[], now: number): Promise<void> {
    const car = s.car!;
    const base = this.d.baseBranch;
    const again = () => s.batches.unshift(car.riders.map((r) => r.pr));
    const left = leftOf(car, waiting);
    if (left.length) {
      for (const l of left) this.say("train.left", `pull request #${l.pr} left train ${car.n}: ${l.why}; the train is formed again without it`);
      const gone = new Set(left.map((l) => l.pr));
      const rest = car.riders.filter((r) => !gone.has(r.pr)).map((r) => r.pr);
      await this.dissolve(s, car);
      if (rest.length) s.batches.unshift(rest);
      return;
    }
    if (car.pr == null) {
      await this.dissolve(s, car);
      again();
      return;
    }
    let pr: PrState | null;
    try {
      pr = await this.d.codeHost.pr(car.pr);
    } catch {
      return;
    }
    const result = carResult(car, pr, now);
    if (result === "pending") return;
    if (result === "closed") {
      this.say("train.left", `${trainName(car)} is taken apart: its pull request #${car.pr} was closed; its pull requests take the next train`);
      return this.dissolve(s, car);
    }
    if (result === "merged") {
      this.say("train.merged", `${trainName(car)}: its pull request #${car.pr} was merged outside shogun-flow`);
      s.landed = { n: car.n, pr: car.pr, url: car.url, riders: car.riders, at: now };
      await this.dissolve(s, car);
      return this.land(s, now);
    }
    if (result === "conflict" || (pr!.head !== car.head && car.head != null)) {
      this.say("train.stale", `${trainName(car)} is formed again: ${result === "conflict" ? `${base} moved and it no longer merges into it` : "its branch moved"}`);
      await this.dissolve(s, car);
      again();
      return;
    }
    if (result === "late") return this.stop(s, car, `its pull request #${car.pr} got no checks in 10 minutes: the project's workflows must run on pull requests from shogun/train-* branches`);
    if (result === "red") return this.red(s, car, pr!, now);
    // Green: it merges only if its checks ran against the base as it is now.
    const behind = await this.d.codeHost.behind(car.pr, pr!.head).catch(() => null);
    if (behind === null) return;
    if (behind) {
      this.say("train.stale", `${trainName(car)} is green, but ${base} moved while it was checked: it is formed again on ${base} as it is now`);
      await this.dissolve(s, car);
      again();
      return;
    }
    const held = this.d.held?.() ?? null;
    if (held) {
      const summary = `${trainName(car)} is green and waits to merge: ${held}`;
      if (this.said !== summary) this.say("train.held", summary);
      this.said = summary;
      return;
    }
    this.said = null;
    this.say("train.green", `${trainName(car)} is green: the full checks passed once for ${car.riders.length === 1 ? "it" : `all ${car.riders.length}`} on pull request #${car.pr}`);
    try {
      await this.d.codeHost.merge(car.pr, "merge", pr!.head);
    } catch (e) {
      return this.stop(s, car, `it is green, but its pull request #${car.pr} could not be merged: ${(e as Error).message}`.slice(0, 300));
    }
    this.say("train.merged", `${trainName(car)} merged into ${base} as pull request #${car.pr}, one merge commit: every pull request on it is in ${base}`);
    s.landed = { n: car.n, pr: car.pr, url: car.url, riders: car.riders, at: now };
    await this.dissolve(s, car);
    await this.land(s, now);
  }

  private async red(s: TrainState, car: Car, pr: PrState, now: number): Promise<void> {
    const cfg = this.config();
    const base = this.d.baseBranch;
    const failed = pr.failed ?? [];
    const names = failed.length ? failed.join(", ") : "its checks";
    // What fails on the base too is not the train's: nobody on it is blamed, and it is not split.
    const onBase = await this.d.baseFailed();
    if (onBase && failsOnBase(failed, onBase)) {
      this.say("train.held", `${trainName(car)} is red on ${names}, which fail on ${base} too: not the train's. It forms again once ${base} no longer fails them`);
      s.base = { n: car.n, checks: failed };
      await this.dissolve(s, car);
      s.batches.unshift(car.riders.map((r) => r.pr));
      await this.d.baseRed().catch(() => undefined);
      return;
    }
    let step = afterRed(car, cfg.reruns);
    if (step.do === "rerun") {
      try {
        if (!this.d.codeHost.rerunChecks) throw new Error("the code host runs no check again");
        await this.d.codeHost.rerunChecks(car.pr!);
        car.reruns++;
        car.rerunAt = now;
        this.say("train.rerun", `${trainName(car)} is red on ${names}: the failed checks run once more before it is split (${car.reruns} of ${cfg.reruns})`);
        return;
      } catch (e) {
        this.say("train.warn", `${trainName(car)}: its failed checks could not be run again: ${(e as Error).message}`);
        step = afterRed({ ...car, reruns: cfg.reruns }, cfg.reruns);
      }
    }
    const after = car.reruns ? `, again after ${car.reruns === 1 ? "one more run" : `${car.reruns} more runs`} of the failed checks` : "";
    if (step.do === "split") {
      this.say("train.red", `${trainName(car)} is red on ${names}${after}`);
      this.say("train.split", `train ${car.n} is split in two, each half checked on its own: ${step.halves.map((h) => h.map((p) => `#${p}`).join(", ")).join(" then ")}`);
      await this.dissolve(s, car);
      s.batches.unshift(...step.halves);
      return;
    }
    if (step.do !== "blame") return;
    this.settled = true;
    const rider = car.riders[0]!;
    this.say("train.red", `${trainName(car)} is red on ${names}${after}: pull request #${rider.pr} alone on ${base} fails them, and goes back as a red pull request does`);
    await this.dissolve(s, car);
    try {
      await this.d.red(rider, { n: car.n, pr: car.pr!, failed });
    } catch (e) {
      this.say("train.warn", `pull request #${rider.pr} could not be sent back: ${(e as Error).message}`);
    }
  }

  /** A merged train's riders: each is finished once the code host shows it merged, or closed by the daemon after a while. */
  private async land(s: TrainState, now: number): Promise<void> {
    const landed = s.landed;
    if (!landed) return;
    this.settled = true;
    const rest: Rider[] = [];
    for (const r of landed.riders) {
      let state: PrState | null;
      try {
        state = await this.d.codeHost.pr(r.pr);
      } catch {
        rest.push(r);
        continue;
      }
      let closed = state?.state === "closed";
      if (state?.state === "open") {
        if (now - landed.at < LAND_GRACE_MS) {
          rest.push(r);
          continue;
        }
        // Its commits are in the base, but the code host did not see it: closed with where it went.
        await this.d.codeHost.closePr?.(r.pr, `Merged with train ${landed.n} in #${landed.pr}: this pull request's commits are in ${this.d.baseBranch}.`).catch((e) => this.say("train.warn", `pull request #${r.pr} could not be closed: ${(e as Error).message}`));
        closed = true;
      }
      try {
        await this.d.merged(r, { n: landed.n, pr: landed.pr, closed });
      } catch (e) {
        this.say("train.warn", `pull request #${r.pr} merged with train ${landed.n}, but was not finished: ${(e as Error).message}`);
      }
    }
    s.landed = rest.length ? { ...landed, riders: rest } : null;
  }
}
