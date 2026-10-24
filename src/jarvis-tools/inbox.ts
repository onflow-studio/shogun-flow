// The inbox by voice: the open cards as the Inbox page orders them (`inboxView`), one card in full,
// an answer and a snooze. The cards come from `GET /api/inbox` and the answer goes through the very
// endpoint the Inbox page's buttons post to, so triage's learning, the events and the run's resume
// follow as they do for a click.
import { BY_HAND } from "../core/grants.ts";
import { HELD, MERGE_QUEUED, type Card, type Run } from "../core/types.ts";
import { inboxItem, inboxView, words, type InboxItem } from "../inbox.ts";
import { noProject, permissionWords, projectOf, text, type JarvisTool, type ToolArgs, type ToolCtx } from "./types.ts";

/** What a card needs, as Jarvis may say it: a permission names only its tool, never the command it asks about. */
const needsOf = (item: InboxItem) => (item.card.kind === "permission" ? `Allow or deny ${permissionWords(item.card.question)}.` : item.needs);

type InboxCard = Card & { run: Run | null };

/** At most this many cards are listed; the rest are counted. */
export const LIST_MAX = 10;

const short = (project: string) => project.slice(project.indexOf("/") + 1);

/** Spoken text: no addresses, no code marks, no markdown, one line. */
export function spoken(s: string, max = 300): string {
  const line = s
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[`*_#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return words(line, max);
}

/** The inbox as `GET /api/inbox` gives it: the open cards, and those the owner snoozed. */
async function inboxCards(ctx: ToolCtx): Promise<{ cards: InboxCard[]; snoozed: InboxCard[] }> {
  const r = await ctx.call<{ cards?: InboxCard[]; snoozed?: InboxCard[] }>("GET", "/api/inbox");
  return { cards: r.cards ?? [], snoozed: r.snoozed ?? [] };
}

/** The card a spoken id names: `12`, `#12`, `card 12`. */
function cardId(args: ToolArgs): number | null {
  const id = text(args, "card", 40).replace(/^card\s*/i, "").replace(/^#/, "");
  return /^\d{1,9}$/.test(id) ? Number(id) : null;
}

async function findCard(args: ToolArgs, ctx: ToolCtx): Promise<InboxItem> {
  const id = cardId(args);
  if (id === null) throw new Error(`"${text(args, "card", 40)}" is not a card id: list the cards first.`);
  // A snoozed card is still open: it can be read, answered or dismissed before it comes back.
  const { cards, snoozed } = await inboxCards(ctx);
  const card = cards.find((c) => c.id === id) ?? snoozed.find((c) => c.id === id);
  if (!card) throw new Error(`There is no open card ${id}: it may have been answered or dismissed already.`);
  return inboxItem(card);
}

/** Who asks, for a readback: `widgets's builder on 42`, or `widgets on 42` for a card without a run. */
function who(item: InboxItem): string {
  const issue = item.issue ? ` on ${item.issue.id}` : "";
  return `${short(item.card.project)}${item.card.run ? `'s ${item.card.run.role}` : ""}${issue}`;
}

function choicesLine(item: InboxItem): string {
  const { choices, recommended } = item.card;
  if (!choices.length) return "";
  return `Choices: ${choices.map((c, i) => `${i + 1} ${spoken(c.label, 80)}${recommended === i ? " (recommended)" : ""}`).join(", ")}.`;
}

/** What answering a card would send, checked against what the card takes; throws with the reason in words. */
function answerOf(item: InboxItem, args: ToolArgs): { body: { option?: number; text?: string }; words: string } {
  const { card } = item;
  if (item.verb === "MERGE") throw new Error(`Card ${card.id} is a pull request to merge: merging is a separate step, on the board's Merge page or the inbox.`);
  const raw = args.choice;
  const choice = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw.trim()) : null;
  const said = text(args, "text");
  if (choice !== null && said) throw new Error("Give either a choice or the owner's own words, not both.");
  if (choice !== null) {
    if (!Number.isInteger(choice) || choice < 1 || choice > card.choices.length) {
      throw new Error(card.choices.length ? `Card ${card.id} has choices 1 to ${card.choices.length}.` : `Card ${card.id} has no choices${item.takesText ? ": answer it in words" : ""}.`);
    }
    // A session that runs as the owner is started at this machine, from the inbox, never by voice.
    if (card.choices[choice - 1]!.label === BY_HAND) throw new Error(`Card ${card.id}'s "${BY_HAND}" opens a terminal session of the owner's own: it is pressed in the inbox, on this machine.`);
    return { body: { option: choice - 1 }, words: spoken(card.choices[choice - 1]!.label, 120) };
  }
  if (said) {
    if (card.kind === "permission") throw new Error(`Card ${card.id} asks for a permission: allow or deny is the choice, by its number.`);
    const takes = item.takesText || card.choices.some((c) => c.takesText);
    if (!takes) throw new Error(card.choices.length ? `Card ${card.id} takes one of its choices, by number, not words.` : `Card ${card.id} has nothing to answer: dismiss it on the board, or snooze it.`);
    return { body: { text: said }, words: said };
  }
  throw new Error(card.choices.length ? `Say which choice, 1 to ${card.choices.length}${item.takesText ? ", or the answer in words" : ""}.` : "Say what to answer.");
}

export const listCards: JarvisTool = {
  name: "list_cards",
  description: "Lists the open inbox cards over every project, or one project's, in the order the inbox shows them: what blocks an agent first. Each with its card id, project, issue, verb, what it needs and its numbered choices. Use it when the owner asks what waits for them.",
  parameters: {
    properties: { project: { type: "string", description: "Optional: only this project, as the brief names it: owner/name, or its short name" } },
  },
  mark: (args) => (text(args, "project") ? `reading ${short(text(args, "project", 80))}'s inbox` : "reading the inbox"),
  async run(args, ctx) {
    const arg = text(args, "project");
    const project = arg ? projectOf(arg, ctx.projects()) : null;
    if (arg && !project) return noProject(arg, ctx.projects());
    const inbox = await inboxCards(ctx);
    const cards = inbox.cards.filter((c) => !project || c.project === project);
    const aside = inbox.snoozed.filter((c) => !project || c.project === project);
    const snoozed = aside.filter((c) => c.snoozed_until !== MERGE_QUEUED);
    const queued = aside.length - snoozed.length;
    const items = inboxView(cards).flatMap((g) => g.items);
    const asleep = [
      snoozed.length ? `${snoozed.length} snoozed: ${snoozed.slice(0, LIST_MAX).map((c) => `card ${c.id}`).join(", ")}${snoozed.length > LIST_MAX ? " and more" : ""}; read_card reads one.` : "",
      queued ? `${queued} ${queued === 1 ? "merge" : "merges"} queued by the owner, merging once green.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (!items.length) return [project ? `Nothing waits for the owner on ${short(project)}.` : "Nothing waits for the owner.", asleep].filter(Boolean).join(" ");
    const out = [`${items.length} ${items.length === 1 ? "card waits" : "cards wait"} for the owner.`];
    for (const item of items.slice(0, LIST_MAX)) {
      const issue = item.issue ? `, issue ${item.issue.id}` : "";
      out.push(`Card ${item.card.id}, ${short(item.card.project)}${issue}, ${item.verb}${item.paused ? ", agent paused" : ""}: ${spoken(needsOf(item), 200)} ${choicesLine(item)}`.trim());
    }
    if (items.length > LIST_MAX) out.push(`And ${items.length - LIST_MAX} more.`);
    if (asleep) out.push(asleep);
    return out.join("\n");
  },
};

export const readCard: JarvisTool = {
  name: "read_card",
  description: "Reads one open inbox card in full: the question or message, the agent's own note when triage rewrote it, the numbered choices with the recommended one, and whether the agent is paused on it. Use it before answering a card the owner wants to hear more of.",
  parameters: {
    properties: { card: { type: "string", description: "The card id list_cards gave: 12" } },
    required: ["card"],
  },
  mark: (args) => `reading card ${text(args, "card", 20)}`,
  async run(args, ctx) {
    let item: InboxItem;
    try {
      item = await findCard(args, ctx);
    } catch (e) {
      return (e as Error).message;
    }
    const { card } = item;
    const out = [`Card ${card.id}, ${short(card.project)}${item.issue ? `, issue ${item.issue.id}` : ""} "${spoken(item.title, 120)}", ${item.verb}.`];
    if (item.card.snoozed_until === MERGE_QUEUED) out.push("Queued: the owner clicked merge, it merges once green; it comes back only if that merge does not go through.");
    else if (item.card.snoozed_until === HELD) out.push("Being checked: it comes back once it can be merged.");
    else if ((item.card.snoozed_until ?? 0) > ctx.now()) out.push("Snoozed: it comes back on its own later.");
    out.push(item.paused ? "The agent is paused until the owner answers." : "No agent is paused on it.");
    out.push(`Needs: ${spoken(needsOf(item), 400)}`);
    // A permission's message and note show the command: they stay on the board.
    if (item.message && card.kind !== "permission") out.push(`Message: ${spoken(item.message, 1200)}`);
    if (item.note && card.kind !== "permission") out.push(`The agent's own note: ${spoken(item.note, 800)}`);
    const choices = choicesLine(item);
    if (choices) out.push(choices);
    if (item.verb === "MERGE") out.push("Merging is a separate step, on the board.");
    else if (item.takesText || card.choices.some((c) => c.takesText)) out.push("It takes an answer in the owner's own words too.");
    return out.join("\n");
  },
};

export const answerCard: JarvisTool = {
  name: "answer_card",
  description: "Answers one open inbox card, as the owner's click on the inbox would: a choice by its number, or the owner's own words where the card takes them. Not for merging a pull request, which is a separate step.",
  parameters: {
    properties: {
      card: { type: "string", description: "The card id list_cards gave: 12" },
      choice: { type: "number", description: "The choice's number as read out, from 1" },
      text: { type: "string", description: "The owner's own words, when they answer in words rather than by a choice" },
    },
    required: ["card"],
  },
  mark: (args) => `answer card ${text(args, "card", 20)}`,
  acts: true,
  async readback(args, ctx) {
    const item = await findCard(args, ctx);
    const answer = answerOf(item, args);
    return `Answer ${who(item)} with "${answer.words}"?`;
  },
  async run(args, ctx) {
    const item = await findCard(args, ctx);
    const answer = answerOf(item, args);
    await ctx.call("POST", `/api/p/${encodeURIComponent(item.card.project)}/cards/${item.card.id}/answer`, answer.body);
    return `Answered ${who(item)} with "${answer.words}".`;
  },
};

export const snoozeCard: JarvisTool = {
  name: "snooze_card",
  description: "Snoozes one open inbox card for four hours: out of the inbox, the counts and the phone until then, then back as new.",
  parameters: {
    properties: { card: { type: "string", description: "The card id list_cards gave: 12" } },
    required: ["card"],
  },
  mark: (args) => `snooze card ${text(args, "card", 20)}`,
  acts: true,
  async readback(args, ctx) {
    const item = await findCard(args, ctx);
    if ((item.card.snoozed_until ?? 0) > ctx.now()) throw new Error(`Card ${item.card.id} is snoozed already.`);
    return `Snooze the card from ${who(item)} for four hours?`;
  },
  async run(args, ctx) {
    const item = await findCard(args, ctx);
    await ctx.call("POST", `/api/p/${encodeURIComponent(item.card.project)}/cards/${item.card.id}/snooze`, {});
    return `Snoozed the card from ${who(item)}; it comes back in four hours.`;
  },
};

export const dismissCard: JarvisTool = {
  name: "dismiss_card",
  description: "Dismisses one open or snoozed inbox card without answering it, as the inbox's dismiss does: a suggestion or a proposal is declined, any other card closed. The agent, if one waits on it, gets no answer.",
  parameters: {
    properties: { card: { type: "string", description: "The card id list_cards gave: 12" } },
    required: ["card"],
  },
  mark: (args) => `dismiss card ${text(args, "card", 20)}`,
  acts: true,
  async readback(args, ctx) {
    const item = await findCard(args, ctx);
    return `Dismiss the card from ${who(item)} without answering it?`;
  },
  async run(args, ctx) {
    const item = await findCard(args, ctx);
    await ctx.call("POST", `/api/p/${encodeURIComponent(item.card.project)}/cards/${item.card.id}/dismiss`, {});
    return `Dismissed the card from ${who(item)}.`;
  },
};
