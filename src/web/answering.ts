// Answering a card feels instant: the card leaves the board at the click, and comes back with its error if the
// request fails. One store for the whole board (the Inbox, the Human Inbox, Now, the rail's counts and What's next's
// suggestions all read the same list), so nothing shows a card that is on its way out.
//
// A card goes through three states:
//   flying  the request is out. The card is hidden everywhere; a second click on it does nothing.
//   sent    the daemon said yes. The card stays hidden until a read of the board no longer lists it, so a read that
//           started before the answer and lands after it cannot bring the card back for a moment.
//   failed  the daemon said no. The card is back, with the reason and whatever the owner had typed on it.

import { useEffect, useMemo, useSyncExternalStore } from "react";

/** How long a card whose answer went through stays hidden while the board still lists it, before it is believed. */
export const SETTLE_MS = 20_000;

/** Why an answer did not go through, and the words the owner had typed on the card (a reply), so neither is lost. */
export interface Failure {
  error: string;
  text?: string;
}

/** What `answering` did with the click. */
export type Answered = "sent" | "failed" | "ignored";

interface Flight {
  sent: boolean;
  /** `time`: a card the board's cards never list (a suggestion) leaves by the clock alone. */
  by: "board" | "time";
  timer?: ReturnType<typeof setTimeout>;
}

export interface AnsweringView {
  /** The cards that left at a click and are not back: in flight, or answered and still listed by a read. */
  leaving: ReadonlySet<number>;
  /** The cards whose answer failed, with why. */
  failures: ReadonlyMap<number, Failure>;
}

let flights = new Map<number, Flight>();
let failures = new Map<number, Failure>();
let snapshot: AnsweringView = { leaving: new Set(), failures: new Map() };
const subscribers = new Set<() => void>();

function publish() {
  snapshot = { leaving: new Set(flights.keys()), failures: new Map(failures) };
  for (const s of subscribers) s();
}

/**
 * The card leaves now and `run` goes to the daemon. Resolves `sent` when it went through, `failed` when it did not (the
 * card is back, with its error and `draft`), and `ignored` when this card's answer is already out.
 */
export async function answering(card: number, run: () => Promise<unknown>, o: { draft?: string; by?: "board" | "time" } = {}): Promise<Answered> {
  if (flights.has(card)) return "ignored";
  failures.delete(card);
  flights.set(card, { sent: false, by: o.by ?? "board" });
  publish();
  try {
    await run();
  } catch (e) {
    flights.delete(card);
    failures.set(card, { error: (e as Error).message || "the answer did not go through", ...(o.draft ? { text: o.draft } : {}) });
    publish();
    return "failed";
  }
  const f = flights.get(card);
  if (f) {
    f.sent = true;
    // Believed after a while even when a read still lists it: then the daemon did not close it, and it is a question again.
    f.timer = setTimeout(() => release(card), SETTLE_MS);
  }
  publish();
  return "sent";
}

function release(card: number) {
  const f = flights.get(card);
  if (!f) return;
  clearTimeout(f.timer);
  flights.delete(card);
  publish();
}

/**
 * A read of the board listed these cards. An answered card the read no longer lists is gone for good and stops being
 * held; one still listed stays hidden (the read may predate the answer).
 */
export function settle(listed: Iterable<number>) {
  const there = new Set(listed);
  let changed = false;
  for (const [card, f] of flights) {
    if (f.sent && f.by === "board" && !there.has(card)) {
      clearTimeout(f.timer);
      flights.delete(card);
      changed = true;
    }
  }
  if (changed) publish();
}

/** The owner started over on this card (typed again, picked another way): its old error no longer applies. */
export function clearFailure(card: number) {
  if (failures.delete(card)) publish();
}

/** Tests start from nothing. */
export function resetAnswering() {
  for (const f of flights.values()) clearTimeout(f.timer);
  flights = new Map();
  failures = new Map();
  publish();
}

function subscribe(on: () => void) {
  subscribers.add(on);
  return () => void subscribers.delete(on);
}

/** The cards that left and the ones that came back, re-rendering the component on each change. */
export function useAnswering(): AnsweringView {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/** `x` without the cards that left; `x` itself when none of its cards did, so memoised readers keep their identity. */
export function withoutLeaving<T extends { cards: Array<{ id: number }> }>(x: T | null, leaving: ReadonlySet<number>): T | null {
  if (!x || !leaving.size || !x.cards?.some((c) => leaving.has(c.id))) return x;
  return { ...x, cards: x.cards.filter((c) => !leaving.has(c.id)) };
}

/**
 * The board's overview and state with the cards that left at a click taken out, and every read of the board reported
 * to the store. What the Inbox, the Human Inbox, Now and the rail's counts get, so they agree at every moment.
 */
export function useAnswered<O extends { cards: Array<{ id: number }> }, S extends { cards: Array<{ id: number }> }>(overview: O | null, state: S | null): { overview: O | null; state: S | null } {
  const { leaving } = useAnswering();
  // A read has landed: what it lists decides which answered cards stay hidden.
  useEffect(() => {
    // A read of a changed shape (no cards) settles nothing.
    if (overview?.cards) settle(overview.cards.map((c) => c.id));
  }, [overview]);
  return useMemo(() => ({ overview: withoutLeaving(overview, leaving), state: withoutLeaving(state, leaving) }), [overview, state, leaving]);
}

/** Whether this card's answer is out or waiting to be believed: a second click on it does nothing. */
export function isLeaving(card: number): boolean {
  return flights.has(card);
}
