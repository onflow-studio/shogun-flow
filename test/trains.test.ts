import { beforeEach, describe, expect, it } from "vitest";
import { TRAIN_ONE_BY_ONE, TRAIN_RETRY, type Rider, type TrainConfig, type Waiting } from "../src/core/train.ts";
import { LAND_GRACE_MS, Trains, type TrainDeps, type TrainYard } from "../src/core/trains.ts";
import type { CodeHost, PrState } from "../src/core/types.ts";

const T0 = 1_000_000;
const MIN = 60_000;
const waiting = (...prs: number[]): Waiting[] => prs.map((n) => ({ pr: n, head: `h${n}`, run: `r${n}`, title: `change ${n}` }));

/** The code host: pull requests by number, and what was asked of it. */
class Host {
  prs = new Map<number, PrState>();
  log: string[] = [];
  next = 90;
  behindBase = false;
  refuses: string | null = null;
  silent = false;
  set(n: number, over: Partial<PrState> = {}) {
    const now = this.prs.get(n);
    this.prs.set(n, { number: n, url: `https://github.com/acme/widgets/pull/${n}`, state: "open", checks: "pending", branch: `b${n}`, head: `h${n}`, mergeable: true, held: false, files: [], failed: [], pending: [], ...now, ...over });
  }
  host(): CodeHost {
    return {
      kind: "fake",
      pr: async (n: number) => {
        if (this.silent) throw new Error("gh: connection refused");
        return this.prs.get(n) ?? null;
      },
      merge: async (pr: number, method: string, head: string) => {
        if (this.refuses) throw new Error(this.refuses);
        this.log.push(`merge ${pr} ${method} ${head}`);
        this.set(pr, { state: "merged" });
      },
      behind: async () => this.behindBase,
      rerunChecks: async (pr: number) => void this.log.push(`rerun ${pr}`),
      openPr: async (o: { branch: string; base: string; title: string }) => {
        const number = this.next++;
        this.log.push(`open ${o.branch} into ${o.base}: ${o.title}`);
        this.set(number, { branch: o.branch, head: `t-${o.branch}` });
        return { number, url: `https://github.com/acme/widgets/pull/${number}` };
      },
      closePr: async (pr: number) => {
        this.log.push(`close ${pr}`);
        this.set(pr, { state: "closed" });
      },
    } as unknown as CodeHost;
  }
}

class Yard implements TrainYard {
  log: string[] = [];
  remote: string[] = [];
  conflicts = new Set<number>();
  fails: string | null = null;
  async build(o: { branch: string; base: string; n: number; riders: Array<{ pr: number; head: string; branch: string; title: string }> }) {
    if (this.fails) throw new Error(this.fails);
    const left = o.riders.filter((r) => this.conflicts.has(r.pr)).map((r) => ({ pr: r.pr, why: "it conflicts with what is ahead of it" }));
    const taken = o.riders.filter((r) => !this.conflicts.has(r.pr)).map((r) => r.pr);
    this.log.push(`build ${o.branch}: ${taken.join(", ")}`);
    if (taken.length) this.remote.push(o.branch);
    return { head: `t-${o.branch}`, base: "ba5e000111", taken, left };
  }
  async drop(branch: string) {
    this.log.push(`drop ${branch}`);
    this.remote = this.remote.filter((b) => b !== branch);
  }
  async branches() {
    return this.remote;
  }
  async clean() {
    this.log.push("clean");
  }
}

let host: Host;
let yard: Yard;
let settings: Map<string, string>;
let events: Array<{ type: string; summary: string }>;
let config: Partial<TrainConfig>;
let baseFailed: string[] | null;
let merged: Array<{ pr: number; closed: boolean }>;
let blamed: Array<{ pr: number; failed: string[] }>;
let cards: Array<{ id: number; question: string; open: boolean }>;
let fixes: number;
let trains: Trains;
let deps: TrainDeps;

const types = () => events.map((e) => e.type);
const last = (type: string) => events.findLast((e) => e.type === type)?.summary;
const make = () => new Trains(deps);

beforeEach(() => {
  host = new Host();
  yard = new Yard();
  settings = new Map();
  events = [];
  config = { on: true };
  baseFailed = [];
  merged = [];
  blamed = [];
  cards = [];
  fixes = 0;
  for (const n of [41, 42, 43, 44, 45]) host.set(n, { checks: "green" });
  deps = {
    project: "acme/widgets",
    baseBranch: "main",
    db: { setting: (k) => settings.get(k) ?? null, setSetting: (k, v) => void settings.set(k, v), addEvent: (_p, _r, _a, type, summary) => void events.push({ type, summary }) },
    codeHost: host.host(),
    yard,
    config: () => ({ train: config, auto: true, live: true }),
    branchOf: (run) => `shogun/${run}`,
    baseFailed: async () => baseFailed,
    baseRed: async () => void fixes++,
    merged: async (rider: Rider, train) => void merged.push({ pr: rider.pr, closed: train.closed }),
    red: async (rider: Rider, train) => void blamed.push({ pr: rider.pr, failed: train.failed }),
    card: (text) => {
      cards.push({ id: cards.length + 1, question: text.question, open: true });
      return cards.length;
    },
    cardOpen: (id) => cards[id - 1]?.open ?? false,
    closeCard: (id) => void (cards[id - 1]!.open = false),
    changed: () => {},
  };
  trains = make();
});

describe("the train is on", () => {
  it("only with the switch, auto-merge, a live project, a yard and a code host that opens pull requests", () => {
    expect(trains.on()).toBe(true);
    config = {};
    expect(trains.on()).toBe(false);
    config = { on: true };
    expect(new Trains({ ...deps, config: () => ({ train: config, auto: false, live: true }) }).on()).toBe(false);
    expect(new Trains({ ...deps, config: () => ({ train: config, auto: true, live: false }) }).on()).toBe(false);
    expect(new Trains({ ...deps, yard: undefined }).on()).toBe(false);
  });

  it("owns the slow checks only while it is on", () => {
    config = { on: true, slow: ["E2E (*)"] };
    expect(trains.slow()).toEqual(["E2E (*)"]);
    config = { on: false, slow: ["E2E (*)"] };
    expect(trains.slow()).toEqual([]);
  });
});

describe("a green train", () => {
  it("forms from the base and each waiting pull request in order, as one pull request checked once", async () => {
    await trains.pass(waiting(41, 42, 43), 0, T0);
    expect(yard.log).toEqual(["build shogun/train-1: 41, 42, 43"]);
    expect(host.log).toEqual(["open shogun/train-1 into main: Train 1: #41, #42, #43"]);
    expect(last("train.formed")).toBe("train 1 (#41, #42, #43) formed, nothing else is close to ready: main at ba5e000 with each merged in order, the full checks run once on pull request #90");
    expect(trains.why(42)).toBe("on train 1 with #41, #43: the full checks run once for all (#90)");
    // Its checks run: nothing moves, and nobody else boards meanwhile.
    await trains.pass(waiting(41, 42, 43, 44), 0, T0 + MIN);
    expect(host.log).toHaveLength(1);
    expect(trains.why(44)).toBe("waits for the next train (train 1 is being checked)");
  });

  it("merges its own pull request once, with a merge commit, and every rider is finished in order", async () => {
    await trains.pass(waiting(41, 42), 0, T0);
    host.set(90, { checks: "green" });
    // The code host marks each rider merged: its commits are in the base.
    const merge = deps.codeHost.merge.bind(deps.codeHost);
    deps.codeHost.merge = async (pr, method, head) => {
      await merge(pr, method, head);
      for (const n of [41, 42]) host.set(n, { state: "merged" });
    };
    await trains.pass(waiting(41, 42), 0, T0 + 10 * MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 90 merge t-shogun/train-1"]);
    expect(merged).toEqual([{ pr: 41, closed: false }, { pr: 42, closed: false }]);
    expect(types().filter((t) => t.startsWith("train."))).toEqual(["train.formed", "train.green", "train.merged"]);
    expect(yard.log).toContain("drop shogun/train-1");
    expect(trains.state()).toMatchObject({ car: null, landed: null, next: 2 });
  });

  it("waits green, with its riders aboard, while nothing may merge, and merges once that is over", async () => {
    let held: string | null = "the last deploy went live and smoke failed after it: auto-merge waits until a deploy passes or the owner answers its card";
    trains = new Trains({ ...deps, held: () => held });
    await trains.pass(waiting(41, 42), 0, T0);
    host.set(90, { checks: "green" });
    await trains.pass(waiting(41, 42), 0, T0 + 10 * MIN);
    await trains.pass(waiting(41, 42), 0, T0 + 11 * MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    expect(types().filter((t) => t.startsWith("train."))).toEqual(["train.formed", "train.held"]);
    expect(last("train.held")).toBe(`train 1 (#41, #42) is green and waits to merge: ${held}`);
    expect(trains.state().car).toMatchObject({ n: 1, pr: 90 });
    held = null;
    await trains.pass(waiting(41, 42), 0, T0 + 12 * MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 90 merge t-shogun/train-1"]);
  });

  it("closes a rider the code host did not mark merged, after a while, and says so", async () => {
    await trains.pass(waiting(41), 0, T0);
    host.set(90, { checks: "green" });
    await trains.pass(waiting(41), 0, T0 + MIN);
    expect(merged).toEqual([]);
    expect(trains.landed(41)).toBe(true);
    expect(trains.why(41)).toBe("train 1 merged as #90: it is closed with it");
    await trains.tidy(1, T0 + MIN + LAND_GRACE_MS);
    expect(host.log).toContain("close 41");
    expect(merged).toEqual([{ pr: 41, closed: true }]);
    expect(trains.landed(41)).toBe(false);
  });

  it("is formed again when the base moved while it was checked: what merges was tested against the base as it is", async () => {
    await trains.pass(waiting(41, 42), 0, T0);
    host.set(90, { checks: "green" });
    host.behindBase = true;
    await trains.pass(waiting(41, 42), 0, T0 + MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual([]);
    expect(last("train.stale")).toBe("train 1 (#41, #42) is green, but main moved while it was checked: it is formed again on main as it is now");
    expect(yard.log).toEqual(["build shogun/train-1: 41, 42", "drop shogun/train-1", "build shogun/train-2: 41, 42"]);
  });

  it("stops for the owner with one card when its pull request cannot be merged, and tries again on their word", async () => {
    await trains.pass(waiting(41, 42), 0, T0);
    host.set(90, { checks: "green" });
    host.refuses = "gh pr merge: the base branch policy prohibits the merge";
    await trains.pass(waiting(41, 42), 0, T0 + MIN);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.question).toContain("train 1 (#41, #42) is stopped");
    expect(cards[0]!.question).toContain("could not be merged");
    expect(trains.why(41)).toBe("on train 1 with #42: stopped, the owner decides");
    // Nothing moves, and no second card, until it is answered.
    await trains.pass(waiting(41, 42), 0, T0 + 2 * MIN);
    expect(cards).toHaveLength(1);
    host.refuses = null;
    expect(await trains.answer(1, TRAIN_RETRY, "owner")).toBe(true);
    await trains.pass(waiting(41, 42), 0, T0 + 3 * MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 90 merge t-shogun/train-1"]);
  });

  it("is set aside on the owner's word until the line is empty", async () => {
    await trains.pass(waiting(41), 0, T0);
    host.set(90, { checks: "green" });
    host.refuses = "not allowed";
    await trains.pass(waiting(41), 0, T0 + MIN);
    await trains.answer(1, TRAIN_ONE_BY_ONE, "owner");
    expect(trains.on()).toBe(false);
    expect(trains.state().car).toBeNull();
    expect(yard.log).toContain("drop shogun/train-1");
    await trains.tidy(1, T0 + 2 * MIN);
    expect(trains.on()).toBe(false);
    await trains.tidy(0, T0 + 3 * MIN);
    expect(trains.on()).toBe(true);
    expect(await trains.answer(99, TRAIN_RETRY, "owner")).toBe(false);
  });
});

describe("who rides", () => {
  it("waits for the train to fill while a reviewer still reads another, never past the wait", async () => {
    await trains.pass(waiting(41), 1, T0);
    expect(yard.log).toEqual([]);
    expect(trains.why(41)).toBe("waits for the next train");
    await trains.pass(waiting(41, 42), 1, T0 + 2 * MIN);
    expect(yard.log).toEqual([]);
    await trains.pass(waiting(41, 42), 1, T0 + 3 * MIN);
    expect(yard.log).toEqual(["build shogun/train-1: 41, 42"]);
  });

  it("is five at most by default, the rest on the next train", async () => {
    for (const n of [46, 47]) host.set(n, { checks: "green" });
    await trains.pass(waiting(41, 42, 43, 44, 45, 46, 47), 3, T0);
    expect(yard.log).toEqual(["build shogun/train-1: 41, 42, 43, 44, 45"]);
    expect(last("train.formed")).toContain("it is full");
  });

  it("leaves out a pull request that conflicts with the train, which takes the next one", async () => {
    yard.conflicts.add(42);
    await trains.pass(waiting(41, 42, 43), 0, T0);
    expect(last("train.left")).toBe("pull request #42 is left out of train 1: it conflicts with what is ahead of it");
    expect(trains.state().car!.riders.map((r) => r.pr)).toEqual([41, 43]);
    expect(trains.why(42)).toBe("left out of train 1 (it conflicts with what is ahead of it): it takes the next one");
  });

  it("opens no pull request for a train nobody could board", async () => {
    yard.conflicts.add(41);
    await trains.pass(waiting(41), 0, T0);
    expect(host.log).toEqual([]);
    expect(trains.state().car).toBeNull();
  });

  it("takes the train apart when a rider leaves the line or its branch moves, and forms it again without it", async () => {
    await trains.pass(waiting(41, 42, 43), 0, T0);
    await trains.pass(waiting(41, 43), 0, T0 + MIN);
    expect(last("train.left")).toBe("pull request #42 left train 1: it left the merge line; the train is formed again without it");
    expect(yard.log).toEqual(["build shogun/train-1: 41, 42, 43", "drop shogun/train-1", "build shogun/train-2: 41, 43"]);
  });

  it("keeps a train whose pull request the code host does not answer about", async () => {
    await trains.pass(waiting(41), 0, T0);
    host.silent = true;
    await trains.pass(waiting(41), 0, T0 + MIN);
    expect(trains.state().car?.n).toBe(1);
  });

  it("stops for the owner when the train's branch cannot be built", async () => {
    yard.fails = "git merge of pull request #41: gpg failed to sign the data";
    await trains.pass(waiting(41), 0, T0);
    expect(cards[0]!.question).toContain("its branch could not be built: git merge of pull request #41: gpg failed to sign the data");
    expect(trains.state().car).toBeNull();
  });

  it("stops for the owner when its pull request gets no checks at all", async () => {
    await trains.pass(waiting(41), 0, T0);
    host.set(90, { checks: "none" });
    await trains.pass(waiting(41), 0, T0 + 5 * MIN);
    expect(cards).toEqual([]);
    await trains.pass(waiting(41), 0, T0 + 10 * MIN);
    expect(cards[0]!.question).toContain("got no checks in 10 minutes");
  });
});

describe("a red train", () => {
  const red = (pr: number, failed = ["E2E (2)"]) => host.set(pr, { checks: "red", failed });

  it("runs its failed checks once more before it is split: a flaky one costs no bisect", async () => {
    await trains.pass(waiting(41, 42), 0, T0);
    red(90);
    await trains.pass(waiting(41, 42), 0, T0 + 20 * MIN);
    expect(host.log).toContain("rerun 90");
    expect(last("train.rerun")).toBe("train 1 (#41, #42) is red on E2E (2): the failed checks run once more before it is split (1 of 1)");
    expect(trains.why(41)).toBe("on train 1 with #42: its failed checks run once more (#90)");
    // What still reads red a moment later is the earlier run.
    await trains.pass(waiting(41, 42), 0, T0 + 21 * MIN);
    expect(types()).not.toContain("train.split");
    host.set(90, { checks: "green", failed: [] });
    await trains.pass(waiting(41, 42), 0, T0 + 30 * MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 90 merge t-shogun/train-1"]);
  });

  it("is split in two, each half a train of its own; the green half merges and the red pull request goes back alone", async () => {
    config = { on: true, reruns: 0 };
    await trains.pass(waiting(41, 42, 43), 0, T0);
    red(90);
    await trains.pass(waiting(41, 42, 43), 0, T0 + 20 * MIN);
    expect(last("train.red")).toBe("train 1 (#41, #42, #43) is red on E2E (2)");
    expect(last("train.split")).toBe("train 1 is split in two, each half checked on its own: #41, #42 then #43");
    // The first half formed at once on the same pass: train 2, as pull request #91.
    expect(yard.log.slice(-2)).toEqual(["drop shogun/train-1", "build shogun/train-2: 41, 42"]);
    expect(trains.why(43)).toBe("its train was red and split in two: its half is checked next");
    host.set(91, { checks: "green" });
    await trains.pass(waiting(41, 42, 43), 0, T0 + 40 * MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 91 merge t-shogun/train-2"]);
    // The riders of the merged half are out of the line; the other half is checked on the base with them in.
    for (const n of [41, 42]) host.set(n, { state: "merged" });
    await trains.pass(waiting(43), 0, T0 + 41 * MIN);
    expect(yard.log.at(-1)).toBe("build shogun/train-3: 43");
    red(92);
    await trains.pass(waiting(43), 0, T0 + 60 * MIN);
    expect(blamed).toEqual([{ pr: 43, failed: ["E2E (2)"] }]);
    expect(last("train.red")).toBe("train 3 (#43) is red on E2E (2): pull request #43 alone on main fails them, and goes back as a red pull request does");
    expect(trains.state()).toMatchObject({ car: null, batches: [] });
  });

  it("is not blamed for a check that fails on the base too: it waits for the base, and nobody is split", async () => {
    await trains.pass(waiting(41, 42), 0, T0);
    red(90);
    baseFailed = ["E2E (2)", "lint"];
    await trains.pass(waiting(41, 42), 0, T0 + 20 * MIN);
    expect(host.log).not.toContain("rerun 90");
    expect(types()).not.toContain("train.split");
    expect(fixes).toBe(1);
    expect(last("train.held")).toBe("train 1 (#41, #42) is red on E2E (2), which fail on main too: not the train's. It forms again once main no longer fails them");
    expect(trains.why(41)).toBe("the train waits for main's checks (E2E (2) fail there too)");
    // No train while the base still fails them, nor while it cannot be read.
    await trains.pass(waiting(41, 42), 0, T0 + 30 * MIN);
    baseFailed = null;
    await trains.pass(waiting(41, 42), 0, T0 + 31 * MIN);
    expect(yard.log.filter((l) => l.startsWith("build "))).toHaveLength(1);
    baseFailed = [];
    await trains.pass(waiting(41, 42), 0, T0 + 40 * MIN);
    expect(yard.log.at(-1)).toBe("build shogun/train-2: 41, 42");
  });

  it("is split without a run again when the code host cannot run a check again", async () => {
    deps.codeHost.rerunChecks = async () => {
      throw new Error("pull request #90 has no failing check run to run again");
    };
    await trains.pass(waiting(41, 42), 0, T0);
    red(90);
    await trains.pass(waiting(41, 42), 0, T0 + 20 * MIN);
    expect(types()).toContain("train.split");
  });
});

describe("after a restart", () => {
  it("knows its train from the database and goes on with it", async () => {
    await trains.pass(waiting(41, 42), 0, T0);
    const again = make();
    await again.reconcile();
    expect(again.state().car).toMatchObject({ n: 1, pr: 90 });
    expect(yard.log).not.toContain("drop shogun/train-1");
    host.set(90, { checks: "green" });
    await again.pass(waiting(41, 42), 0, T0 + 10 * MIN);
    expect(host.log.filter((l) => l.startsWith("merge "))).toEqual(["merge 90 merge t-shogun/train-1"]);
  });

  it("deletes a train branch left behind, removes the yard's checkout, and sends a build cut short back to the line", async () => {
    yard.remote = ["shogun/train-3"];
    settings.set("acme/widgets:train", JSON.stringify({ next: 5, car: { n: 4, branch: "shogun/train-4", pr: null, url: null, head: null, riders: waiting(41, 42), at: T0, reruns: 0, rerunAt: null } }));
    const again = make();
    await again.reconcile();
    expect(yard.log).toEqual(["drop shogun/train-3", "clean"]);
    expect(events.filter((e) => e.type === "train.cleaned").map((e) => e.summary)).toEqual([
      "train 4 (#41, #42) was being built when the daemon stopped: its pull requests take the next train",
      "the train branch shogun/train-3 was left behind: deleted",
    ]);
    expect(again.state()).toMatchObject({ car: null, batches: [[41, 42]], next: 5 });
    await again.pass(waiting(41, 42), 0, T0);
    expect(yard.log.at(-1)).toBe("build shogun/train-5: 41, 42");
  });

  it("asks the remote nothing for a project that never ran a train", async () => {
    config = {};
    yard.remote = ["shogun/train-3"];
    await make().reconcile();
    expect(yard.log).toEqual([]);
  });

  it("takes a train apart when the train is turned off, and closes its card", async () => {
    await trains.pass(waiting(41), 0, T0);
    config = { on: false };
    await trains.tidy(1, T0 + MIN);
    expect(yard.log).toContain("drop shogun/train-1");
    expect(trains.state().car).toBeNull();
    expect(last("train.left")).toBe("train 1 (#41) is taken apart: the merge train was turned off");
  });
});
