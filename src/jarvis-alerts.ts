// What Jarvis interrupts a live talk for (pure). While the owner talks to Jarvis, the page asks the
// daemon every few seconds what happened since it last asked; this decides what is worth saying out
// loud and how, and keeps quiet for the noise. Worth it: a new card that reaches the inbox and the
// phone (`reachesPhone`), a handed-over pull request turning red, a failed deploy, the agents'
// usage limit, a pull request the owner queued to merge going in, HR or the product manager answering
// or asking in its chat. Not worth it: tool calls, feed
// lines, cards triage handled or still reads, what the owner just did (an owner's merge at once is
// theirs; one queued and merged later is news).
import { reachesPhone } from "./adapters/ntfy.ts";
import type { Card, EventRow } from "./core/types.ts";

/** At most one interruption this often: what comes meanwhile waits for the next. */
export const ALERT_PACE_MS = 30_000;
/** A folded interruption names this many things, then says how many more there are. */
export const FOLD_MAX = 3;

export type AlertKind = "card" | "red" | "deploy" | "limit" | "merged" | "chat";

/** A line HR or the product manager wrote in its chat: an answer (`hr`, `pm`) or a question (`ask`). */
export interface AlertChatLine {
  project: string;
  chat: "hr" | "pm";
  ts: number;
  who: "hr" | "pm" | "ask";
}

export interface Alert {
  /** One per thing: two events about one thing say it once. */
  key: string;
  kind: AlertKind;
  project: string;
  ts: number;
  /** One spoken sentence. */
  text: string;
}

/** A card as the alerts read it: `issue` is the card's own, else its run's. */
export type AlertCard = Pick<Card, "id" | "project" | "run_id" | "issue" | "ts" | "kind" | "question" | "status" | "triage">;

export interface AlertOptions {
  /** The chats' lines since `since`, HR's and the product manager's: "HR answered on widgets." */
  chats?: AlertChatLine[];
  now?: number;
  /** When Jarvis last interrupted the owner in this talk; null when it has not. */
  lastSaid?: number | null;
}

export interface Alerts {
  /** Everything worth saying since `since`, oldest first. */
  alerts: Alert[];
  /** What Jarvis says now: one sentence, or several folded into one; null when nothing, or too soon after the last. */
  say: string | null;
  /** Where the next ask starts: now when this was said (or nothing was due), else `since` again, so nothing is lost. */
  next: number;
}

const short = (project: string) => project.slice(project.indexOf("/") + 1);
/** Words to say aloud: no addresses, numbers named as the board's things are. */
export function spokenAlert(s: string): string {
  return s
    .replace(/https?:\/\/\S*[^\s.,;:?!)]/g, "")
    .replace(/pull requests? #(\d+)/gi, (_m, n: string) => `pull request ${n}`)
    .replace(/#(\d+)/g, "issue $1")
    .replace(/~(\d)/g, "about $1")
    .replace(/[`*_]/g, "")
    .replace(/\s+([,.:;?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}
const firstLine = (s: string, max = 140) => {
  const line = s.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const sentence = (s: string) => (/[.?…]$/.test(s) ? s : `${s}.`);

/** What a card is, said first. */
const CARD_WORDS: Partial<Record<Card["kind"], string>> = {
  ask: "a question",
  screen: "a question on screen",
  blocked: "blocked",
  failed: "a run failed",
  stuck: "stuck",
  permission: "a permission waits",
};

function cardAlert(card: AlertCard): Alert {
  const what = CARD_WORDS[card.kind] ?? card.kind;
  // A permission's question can carry a command with a secret inline: only the tool's name is said, as on the phone.
  const tool = card.kind === "permission" ? card.question.replace(/^allow:\s*/, "").split(":")[0]!.trim().slice(0, 60) : "";
  // A card on no run names its issue on its question's first line; the rest is the question.
  const [head, ...rest] = card.question.split("\n");
  const question = card.kind === "permission" ? tool : card.run_id ? firstLine(card.question) : firstLine(rest.join("\n")) || "";
  const on = card.issue ? ` on #${card.issue}` : card.run_id ? "" : ` on ${firstLine(head ?? "", 80)}`;
  return { key: `card:${card.id}`, kind: "card", project: card.project, ts: card.ts, text: sentence(spokenAlert(`${short(card.project)}: ${what}${on}${question ? `: ${question}` : ""}`)) };
}

/** The events that mean a card came back to the owner after it was opened: triage made it a question, or gave up, or a snooze ended. */
const CARD_BACK = ["triage.question", "triage.failed", "card.woke"];

/**
 * What is worth saying out loud since `since`: from the events written since then and the open
 * cards. Deduplicated by thing; folded into one sentence when several come at once ("Two things:
 * …"); at most one interruption every `ALERT_PACE_MS`.
 */
export function jarvisAlerts(events: EventRow[], cards: AlertCard[], since: number, opts: AlertOptions = {}): Alerts {
  const now = opts.now ?? Date.now();
  const recent = events.filter((e) => e.ts > since && e.ts <= now);
  const found = new Map<string, Alert>();
  const add = (a: Alert) => {
    if (!found.has(a.key)) found.set(a.key, a);
  };

  // A card the owner's inbox and phone get, opened since, or back to the owner since (a run's newest card).
  const back = new Set(recent.filter((e) => CARD_BACK.includes(e.type) && e.run_id).map((e) => `${e.project}\n${e.run_id}`));
  const newestOfRun = new Map<string, AlertCard>();
  for (const c of cards) if (c.run_id && (newestOfRun.get(`${c.project}\n${c.run_id}`)?.ts ?? -1) < c.ts) newestOfRun.set(`${c.project}\n${c.run_id}`, c);
  for (const c of cards) {
    if (!reachesPhone(c as Card, now)) continue;
    const fresh = c.ts > since && c.ts <= now;
    const returned = !!c.run_id && back.has(`${c.project}\n${c.run_id}`) && newestOfRun.get(`${c.project}\n${c.run_id}`)?.id === c.id;
    if (fresh || returned) add(cardAlert(c));
  }

  // A pull request red because the base is red waits for the base, not the owner.
  const baseRed = new Set(recent.filter((e) => e.type === "base.red" && e.run_id).map((e) => e.run_id));
  for (const e of recent) {
    const p = short(e.project);
    if (e.type === "pr.red" && !(e.run_id && baseRed.has(e.run_id))) {
      const pr = /#(\d+)/.exec(e.summary)?.[1];
      add({ key: `red:${e.project}:${pr ?? e.run_id}`, kind: "red", project: e.project, ts: e.ts, text: sentence(spokenAlert(`${p}: the checks on ${pr ? `pull request #${pr}` : "a pull request waiting for you"} turned red`)) });
    } else if (e.type === "deploy.failed") {
      const id = /deploy (\S+)/.exec(e.summary)?.[1] ?? String(e.id);
      const carrying = /carrying ([#\d, ]+)/.exec(e.summary)?.[1]?.trim();
      add({ key: `deploy:${e.project}:${id}`, kind: "deploy", project: e.project, ts: e.ts, text: sentence(spokenAlert(`${p}: the deploy${carrying ? ` of ${carrying.replace(/#(\d+)/g, "pull request #$1")}` : ""} failed`)) });
    } else if (e.type === "limit.hit") {
      // One per limit, however many runs it stops: the line before " · " names the agent and the reset.
      const line = e.summary.split(" · ")[0]!.trim();
      const agent = line.split(",")[0]!.trim();
      add({ key: `limit:${agent}`, kind: "limit", project: e.project, ts: e.ts, text: sentence(spokenAlert(`Work stopped on ${line}`)) });
    } else if (e.type === "pr.merged" && e.actor === "owner" && /, once /.test(e.summary)) {
      // The owner's merge that waited (queued, or updated first) went in: good news, short.
      const pr = /pull request #(\d+)/.exec(e.summary)?.[1];
      add({ key: `merged:${e.project}:${pr ?? e.id}`, kind: "merged", project: e.project, ts: e.ts, text: sentence(spokenAlert(`${p}: pull request #${pr ?? "?"} merged, as you asked`)) });
    }
  }

  // A chat that answered or asked since: once per chat, a question over an answer.
  const chatLines = (opts.chats ?? []).filter((l) => l.ts > since && l.ts <= now);
  for (const chat of ["hr", "pm"] as const) {
    for (const project of new Set(chatLines.filter((l) => l.chat === chat).map((l) => l.project))) {
      const lines = chatLines.filter((l) => l.chat === chat && l.project === project);
      const asks = lines.some((l) => l.who === "ask");
      const who = chat === "hr" ? "HR" : "The product manager";
      add({ key: `chat:${project}:${chat}`, kind: "chat", project, ts: lines[lines.length - 1]!.ts, text: `${who} ${asks ? "asks you something" : "answered"} on ${short(project)}.` });
    }
  }

  const alerts = [...found.values()].sort((a, b) => a.ts - b.ts);
  if (!alerts.length) return { alerts, say: null, next: now };
  if (opts.lastSaid != null && now - opts.lastSaid < ALERT_PACE_MS) return { alerts, say: null, next: since };
  return { alerts, say: foldAlerts(alerts), next: now };
}

const COUNT = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const count = (n: number) => COUNT[n] ?? String(n);

/** Several things said as one: "Two things: …. …." The first `FOLD_MAX`, then how many more wait on the board. */
export function foldAlerts(alerts: Alert[]): string | null {
  if (!alerts.length) return null;
  if (alerts.length === 1) return alerts[0]!.text;
  const said = alerts.slice(0, FOLD_MAX).map((a) => a.text);
  const more = alerts.length - said.length;
  return `${count(alerts.length)} things: ${said.join(" ")}${more ? ` And ${more === 1 ? "one more" : `${count(more).toLowerCase()} more`} on the board.` : ""}`;
}
