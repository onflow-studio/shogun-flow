import { RERUN_HELD } from "./core/base.ts";
import { BY_HAND, DONE_BY_HAND, GRANT, SKIP_SECRET } from "./core/grants.ts";
import { issueRef } from "./core/outcome.ts";
import { type Card, LIVE, type Run } from "./core/types.ts";
import { SECOND_CHANGES } from "./trust.ts";

/** What the owner is asked to do, as the inbox's chip says it. */
export type Verb = "ANSWER" | "ALLOW" | "MERGE" | "DECIDE" | "APPLY" | "RETRY" | "UNBLOCK" | "DO";

/** The inbox's groups, in the order they block: an agent paused on you first, a retry next, the owner's own tasks last (no agent waits on them). */
export type Group = "waiting" | "permissions" | "decisions" | "merge" | "stopped" | "tasks";

export const GROUPS: Array<{ key: Group; label: string }> = [
  { key: "waiting", label: "agents waiting on you" },
  { key: "permissions", label: "permissions" },
  { key: "decisions", label: "decisions" },
  { key: "merge", label: "to merge" },
  { key: "stopped", label: "stopped" },
  { key: "tasks", label: "your tasks" },
];

type InboxCard = Card & { run: Run | null };

/** One card as the inbox shows it: its verb, a title a person reads, what it is about and what it needs. */
export interface InboxItem {
  card: InboxCard;
  verb: Verb;
  group: Group;
  /** The issue's own title, never the card's sentence. */
  title: string;
  /** A few words: the question's start, the command, why auto-merge held it. */
  what: string;
  /** One plain sentence: what the owner is asked to do. */
  needs: string;
  /** Why auto-merge left a pull request to the owner, when it did. */
  hold: string | null;
  /** The agent's run is paused until the owner answers. */
  paused: boolean;
  /** The pull request's address, when the card names one. */
  prUrl: string | null;
  /** The issue the card is about: its run's, or, on a card without a run, the card's own with the address its detail starts with. */
  issue: { id: string; url: string | null } | null;
  /** The card's own text without the addresses already shown as links; null when there is none. */
  message: string | null;
  /**
   * The agent's own words on a card triage rewrote (what it wrote, then its detail), shown behind
   * "show the agent's note"; null when triage left the card as written.
   */
  note: string | null;
  /** The message is a screen (a terminal's lines), not markdown. */
  screen: boolean;
  /** What dismissing it means, or null when its choices already say so. */
  dismiss: string | null;
  /** A reply in the owner's own words goes to the agent. */
  takesText: boolean;
}

const VERBS: Record<Card["kind"], Verb> = {
  ask: "ANSWER",
  screen: "ANSWER",
  idle: "ANSWER",
  permission: "ALLOW",
  report: "MERGE",
  plan: "DECIDE",
  proposal: "APPLY",
  suggestion: "DECIDE",
  failed: "RETRY",
  blocked: "UNBLOCK",
  stuck: "DECIDE",
  task: "DO",
};

/** A text cut to about `max` characters at a word, never in the middle of one. */
export function words(text: string, max = 80): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max + 1);
  const end = cut.lastIndexOf(" ");
  return `${(end > max / 2 ? cut.slice(0, end) : line.slice(0, max)).replace(/[\s,;:.]+$/, "")}…`;
}

/**
 * A sentence in which an agent speaks to the owner: an imperative at its start with what it acts on
 * ("run `cmd`", "merge it"), "please", "you need to", "reply" as a verb, or a question about what to
 * do. "Tried to run the migration", "the API reply" and "Run 4812 failed" are statements, not asks.
 */
const ASKS_OWNER = new RegExp(
  [
    String.raw`^(?:then |and |now |first )?(?:run|answer|apply|approve|merge|deploy|restart|grant|allow)\s+(?:\x60|(?:the|this|that|these|those|it|them|a|an|my|your|both|each|every)\b)`,
    String.raw`\b(?:please|could you|can you|would you|your call|waiting (?:on|for) you)\b`,
    String.raw`\b(?:you (?:need|must|have|should|will need|'ll need) to|(?:need|want|ask) you to)\b`,
    String.raw`\b(?:let me know|tell me (?:when|if|whether|how|what|which|where|why|once|and))\b`,
    String.raw`(?:^|[,;]\s*|\b(?:then|and|just|to)\s+)reply\b`,
    String.raw`^(?:should|shall) i\b.*\?$`,
    String.raw`^(?:do you want|would you like|want me to|which)\b.*\?$`,
  ].join("|"),
  "i",
);

/** A line the owner wrote: an input line behind a prompt mark, or the note broadcast to every agent. */
const OWNERS_WORDS = /^\s*[>›❯]|NOTE FROM THE OWNER/i;

/**
 * The first sentence of an agent's text that asks the owner to run or decide something, cut to a
 * line; null when it asks nothing. An idle card is not rewritten by triage, so its line is read here.
 */
export function ownerAsk(...texts: Array<string | null | undefined>): string | null {
  for (const text of texts) {
    // A screen capture holds the owner's own words: input lines (`> …`) and the note sent to every agent.
    const theirs = (text ?? "").split("\n").filter((line) => !OWNERS_WORDS.test(line)).join("\n");
    for (const part of theirs.split(/\n+|(?<=[.!?])\s+/)) {
      const sentence = part.replace(/^[^\p{L}\p{N}`]+/u, "").trim();
      if (sentence.length > 12 && ASKS_OWNER.test(sentence)) return words(sentence, 160);
    }
  }
  return null;
}

/** What the hand-over said about the pull request: the part after "is ready, ". */
function handOver(question: string): string {
  return question.match(/ is ready, (.+)$/s)?.[1] ?? question;
}

/** Why auto-merge left it to the owner, as a person says it: "it changes CLAUDE.md". */
export function holdOf(question: string): string | null {
  const why = handOver(question).match(/; not merged on its own: (.+)$/s)?.[1] ?? handOver(question).match(/; merging it failed: (.+)$/s)?.[0].slice(2);
  if (!why) return null;
  return why.replace(/^it changes the agents' own setup: /, "it changes ");
}

function workdirName(run: Run | null): string | null {
  return run?.workdir.split(/[\\/]/).filter(Boolean).at(-1) ?? null;
}

/** The pull request's address in a card's text. */
export function prUrlOf(text: string | null): string | null {
  return text?.match(/https:\/\/\S+\/pull\/\d+/)?.[0] ?? null;
}

/** The card's text without a leading address that the item already links to. */
function messageOf(card: InboxCard): string | null {
  const text = card.detail?.trim();
  if (!text) return null;
  const rest = /^https?:\/\/\S+$/.test(text.split("\n")[0]!) && (card.kind === "report" || card.kind === "plan" || card.kind === "blocked" || card.kind === "stuck" || card.kind === "task") ? text.split("\n").slice(1).join("\n").trim() : text;
  // A card keeps only the tail of the agent's message (`messageTail`, 1500 characters); the run still has the whole of it.
  // A screen or a command is no message of the agent's: those cards keep their own text.
  const whole = card.kind === "permission" || card.kind === "screen" ? null : card.run?.last_message?.trim();
  const tail = rest.replace(/^…\s*/, "");
  if (whole && tail && whole.length > tail.length && whole.endsWith(tail)) return whole;
  return rest || null;
}

/** The issue a card is about, with its address: the run's, or the card's own, whose detail starts with the address. */
function issueOf(card: InboxCard): InboxItem["issue"] {
  if (card.run) return { id: card.run.issue, url: card.run.url };
  if (!card.issue) return null;
  const first = card.detail?.split("\n")[0]?.trim() ?? "";
  return { id: card.issue, url: /^https?:\/\/\S+$/.test(first) ? first : null };
}

/**
 * One card as the inbox shows it. On a card triage rewrote, the line and choices the owner sees are
 * triage's, and what the agent wrote (its text, then its detail) is the note behind "show the
 * agent's note"; what the card is about (a hand-over's hold, say) is still read from the agent's text.
 */
export function inboxItem(card: InboxCard): InboxItem {
  const item = writtenItem(card);
  if (card.triage !== "question" || !card.before) return item;
  const lines = card.question.split("\n").filter(Boolean);
  return { ...item, what: words(lines[0] ?? ""), needs: lines.join("\n"), message: null, note: [card.before.question, item.message].filter(Boolean).join("\n\n") || null };
}

/** The card as the agent wrote it (`before`, when triage rewrote it). */
function writtenItem(card: InboxCard): InboxItem {
  const run = card.run;
  const role = run?.role ?? "agent";
  const live = !!run && LIVE.includes(run.status);
  const verb = card.kind === "report" && !run?.pr ? "UNBLOCK" : VERBS[card.kind];
  const written = card.before?.question ?? card.question;
  const first = written.split("\n")[0]!;
  // A card without a run names its issue on its first line, as a run's title does: the reference is shown apart.
  const title = run?.title ?? words(card.issue ? first.replace(`${issueRef(card.issue)} `, "") : first, 120);
  const base = { card, verb, title, hold: null, paused: false, prUrl: prUrlOf(card.detail), issue: issueOf(card), message: messageOf(card), note: null, screen: false, takesText: false };
  switch (card.kind) {
    case "stuck": {
      const asks = card.question.split("\n").slice(1).join(" ").trim();
      const choices = card.choices.map((c) => c.label);
      const options = choices.length ? `${choices.slice(0, -1).join(", ")}${choices.length > 1 ? ", or " : ""}${choices.at(-1)}` : asks;
      const about = card.issue ?? run?.issue;
      // The red base's card asks for nothing: its pull requests go on once the base is green, and its one choice only asks sooner.
      const onBase = !about && choices.length === 1 && choices[0] === RERUN_HELD;
      // The question on unqueued blockers is on no issue: it covers every issue those hold up.
      const needs = onBase
        ? `${options[0]!.toUpperCase()}${options.slice(1)} now, or leave it: they go on by themselves once the base is green.`
        :`${options[0]!.toUpperCase()}${options.slice(1)}: ${about ? `nothing moves ${issueRef(about)}` : "nothing there moves"} until you do.`;
      return { ...base, group: "decisions", what: words(asks.split(". ")[0]!), needs, dismiss: "dismiss: leave it waiting", takesText: card.choices.some((c) => c.takesText) };
    }
    case "task":
      return { ...base, group: "tasks", what: "your own task", needs: "This one is yours: do it, then press Done. Not mine sends it back to the backlog.", dismiss: null, takesText: false };
    case "ask":
      return { ...base, group: "waiting", what: words(first), needs: `Answer the ${role}'s question${live ? "; its run is paused" : ""}.`, paused: live, dismiss: "dismiss: nothing to answer", takesText: true };
    case "screen":
      return { ...base, group: "waiting", what: words(first), needs: `Answer the prompt on the ${role}'s screen${live ? "; its run is paused" : ""}.`, paused: live, screen: true, dismiss: "dismiss: nothing to answer", takesText: true };
    case "idle": {
      // What the agent asked of the owner, when it did, in place of the generic line.
      const ask = ownerAsk(card.detail, written);
      const needs = ask ? `The ${role} stopped and asks you: ${ask}${/[.!?]$/.test(ask) ? "" : "."} Then reply to set it going again.` : `The ${role} stopped and waits for you: reply to set it going again.`;
      return { ...base, group: "waiting", what: words(first), needs, paused: live, screen: true, dismiss: "dismiss: let it be", takesText: true };
    }
    case "permission": {
      const what = first.replace(/^allow:\s*/, "");
      const where = workdirName(run);
      return { ...base, group: "permissions", what: words(what), needs: `Allow or deny: \`${words(what, 120)}\`${where ? ` in ${where}` : ""}.`, paused: live, screen: true, dismiss: "dismiss: nothing to allow", takesText: true };
    }
    case "plan":
      return { ...base, group: "decisions", what: "the plan is written", needs: "Decide: build the plan, or not now.", dismiss: null };
    case "proposal":
      // A rule triage learnt has three choices (yes, not this one, ask me each time); HR's own change has two.
      if (card.choices.length === 3) return { ...base, title: words(first, 120), group: "decisions", what: "triage asks to make a rule of your answers", needs: "Make it a rule, not this one, or ask you each time.", screen: true, dismiss: "dismiss: not now, count again" };
      return { ...base, title: words(first.replace(/^HR proposes:?\s*/, "HR proposes "), 120), group: "decisions", what: "HR proposes a change to the team", needs: "Apply HR's change, or reject it.", screen: true, dismiss: null };
    case "suggestion": {
      // The product manager's, which What's next shows and the inbox never lists: the move itself on the second line of the question.
      const move = card.question.split("\n")[1]?.replace(/^The product manager proposes to\s*/, "").replace(/\.$/, "").trim();
      return { ...base, title: words(first, 120), group: "decisions", what: move ? `the product manager proposes to ${move}` : "the product manager proposes a move", needs: "Accept the move, or reject it.", screen: true, dismiss: null };
    }
    case "failed":
      return { ...base, group: "stopped", what: words(first), needs: `The ${role}'s run failed: retry it, or leave it.`, dismiss: null };
    case "blocked": {
      // A secret only the owner has: granted, done by hand or skipped from the card, never typed into a reply.
      if (card.choices.some((c) => c.label === GRANT)) {
        const needs = card.choices.some((c) => c.label === DONE_BY_HAND) ? `Do the step in your session in the ${role}'s worktree, then: ${DONE_BY_HAND}.` : `The ${role} needs a secret only you have: ${GRANT}, ${BY_HAND}, or ${SKIP_SECRET}.`;
        return { ...base, group: "waiting", what: words(first), needs, paused: live, dismiss: null, takesText: false };
      }
      if (card.choices.length) return { ...base, group: "waiting", what: words(first), needs: `The ${role} is stuck: ${card.choices.map((choice) => choice.label).join(", ")}.`, paused: live, dismiss: null, takesText: live };
      if (live) return { ...base, group: "waiting", what: words(first), needs: `The ${role} is blocked on something only you can give: reply with it, or dismiss.`, paused: true, dismiss: "dismiss: nothing to give", takesText: true };
      return { ...base, group: "stopped", what: words(first), needs: `The ${role} stopped on something only you can sort out; read why below.`, dismiss: "dismiss: nothing to do" };
    }
    case "report": {
      if (!run?.pr) return { ...base, group: "stopped", what: words(first), needs: `The ${role} reported; read it below.`, dismiss: "dismiss: nothing to do" };
      const said = handOver(first);
      const hold = holdOf(first);
      const asks = said.match(/the (\S+) asks for changes/);
      const what = hold ? `auto-merge held it: ${hold.replace(/^it /, "")}` : asks ? `the ${asks[1]} asks for changes` : words(said);
      const needs = hold
        ? `Merge it. Auto-merge held it because ${hold}.`
        : asks
          ? `The ${asks[1]} asks for changes; ${SECOND_CHANGES}. Merge it anyway, or leave it.`
          : /^reviewed, nothing must change$/.test(said)
            ? "Merge it. The reviewer passed it and auto-merge is off."
            : `Merge it, or leave it: ${words(said, 120)}.`;
      return { ...base, group: "merge", what, needs, hold, dismiss: "dismiss: handled elsewhere", takesText: true };
    }
  }
}

/** Newest first within each group, the groups in the order they block. Every open card is shown: the daemon closes those whose issue moved on. */
export function inboxView(cards: InboxCard[]): Array<{ group: Group; label: string; items: InboxItem[] }> {
  const items = cards.map(inboxItem);
  return GROUPS.map(({ key, label }) => ({ group: key, label, items: items.filter((i) => i.group === key).sort((a, b) => b.card.ts - a.card.ts) })).filter((g) => g.items.length);
}
