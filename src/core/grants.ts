// A secret only the owner has, granted to one blocked run (pure): the agent names it on a
// `NEEDS SECRET: <NAME>` line just before its `BLOCKED: …`, the card offers "do it for me",
// "I'll do it" (a session of the owner's own in the run's worktree) and "skip", and a grant resumes
// the run with the value in its session's environment under that name. Only names cross here; a
// value is only replaced (`scrub`), never written.
import type { Choice } from "./types.ts";

/** The card's choice that grants the secrets it asks for to the run, and the one that tells the agent to go on without them. */
export const GRANT = "do it for me";
export const SKIP_SECRET = "skip";
/** The choice that opens a Claude Code session for the owner in the run's worktree, to do the step by hand, and the one that comes after it: the step is done, the agent goes on. */
export const BY_HAND = "I'll do it";
export const DONE_BY_HAND = "done, go on";
/** The owner's own session on a run (`BY_HAND`), in the runs' tmux. */
export const ownerSessionName = (runId: string): string => `owner-${runId}`;
/** A value shorter than this is not scrubbed: it would match ordinary words. */
export const SCRUB_MIN = 8;

const NAME = /^[A-Z_][A-Z0-9_]*$/;

/** The names on a message's `NEEDS SECRET:` lines, in order, each once; shogun-flow's own (`SHOGUN_*`) never. */
export function secretsAsked(message: string): string[] {
  const found: string[] = [];
  for (const m of message.matchAll(/^\W*NEEDS SECRET:\s*(.+)$/gm)) {
    for (const word of m[1]!.split(/[\s,]+/)) {
      // `STRIPE_API_KEY`, "STRIPE_API_KEY." and **STRIPE_API_KEY** name the same secret.
      const name = word.replace(/^[`'"*]+|[`'"*.;:]+$/g, "");
      if (NAME.test(name) && !name.startsWith("SHOGUN_") && !found.includes(name)) found.push(name);
    }
  }
  return found;
}

/** Names in a sentence: `A`, `A and B`, `A, B and C`. */
export function namesText(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

/** The card's choices: grant the secrets to this run, do the step by hand in a session of the owner's own, or have the agent go on without them. */
export function grantChoices(names: string[]): Choice[] {
  return [
    grantChoice(names),
    { label: BY_HAND, description: "opens a Claude Code session of your own in the run's worktree, with this card's context; the agent waits until you say you are done" },
    skipChoice(names),
  ];
}

const grantChoice = (names: string[]): Choice => ({ label: GRANT, description: `grants ${namesText(names)} to this run only; ${names.length === 1 ? "its value is" : "their values are"} never shown`, secretNames: names });
const skipChoice = (names: string[]): Choice => ({ label: SKIP_SECRET, description: `the agent goes on without ${names.length === 1 ? "it" : "them"}, or ends blocked` });

/** The card's choices once the owner's session is open (`attach`: how to reach it): done first, the two others as they were. */
export function byHandChoices(names: string[], attach: string): Choice[] {
  return [{ label: DONE_BY_HAND, description: "you did the step in your session: the agent tries again from where it stopped", attach }, grantChoice(names), skipChoice(names)];
}

/** The names fixed to this card when it opened, even if the run has answered another card since. */
export function namesOnCard(choices: Choice[]): string[] {
  return choices.find((choice) => choice.label === GRANT)?.secretNames ?? [];
}

/** What the resumed session is told: the names it has now, and how to use them. Never a value. */
export function grantedNote(names: string[]): string {
  const one = names.length === 1;
  return `The owner granted ${namesText(names)} to this run: ${one ? "it is" : "they are"} in your environment under ${one ? "that name" : "those names"} now. Use ${one ? "it" : "them"} by name; never print ${one ? "its value" : "their values"} or write ${one ? "it" : "them"} into a file, a commit, the pull request or a message. Go on from where you stopped.`;
}

/** What the session is told when the owner will not give the secrets. */
export function skipText(names: string[]): string {
  const them = names.length === 1 ? "it" : "them";
  return `The owner will not give ${namesText(names)}. Go on without ${them} where the issue allows; if it cannot be done without ${them}, end with BLOCKED: and say what is left.`;
}

/** What the agent is told when the owner did the step by hand. */
export function doneText(names: string[]): string {
  return `The owner did the step by hand. Try again from where you stopped; if ${namesText(names)} ${names.length === 1 ? "is" : "are"} still missing, end with NEEDS SECRET and BLOCKED again.`;
}

/**
 * The prompt of the owner's own Claude Code session (`RunManager.byHand`): the card's context, so
 * the owner and the session do the step the run is blocked on together. Names and words only.
 */
export function byHandPrompt(o: { issue: { ref: string; title: string; url: string }; run: { role: string; branch: string }; reason: string; names: string[]; tail: string }): string {
  const lines = [
    `You are helping the owner of this repository with one step by hand. A shogun-flow ${o.run.role} run is blocked on ${o.issue.ref}, "${o.issue.title}" (${o.issue.url}), working on branch ${o.run.branch} in this worktree.`,
    "",
    `The agent ended blocked: ${o.reason}`,
    ...(o.names.length ? [`It asked for: ${namesText(o.names)}. Only the owner has ${o.names.length === 1 ? "it" : "them"}.`] : []),
    ...(o.tail.trim() ? ["", "The end of its last message:", "", o.tail.trim().split("\n").map((l) => `> ${l}`).join("\n")] : []),
    "",
    "The owner is doing this step by hand, with your help: explain what it takes, run the commands they approve, and check the result.",
    "Do not commit or push anything: the run goes on with the work when the owner is done. Never print a secret's value, write it into a file, or put it in a message.",
    `When the step is done, tell the owner to press "${DONE_BY_HAND}" on the card in the inbox: the agent then tries again from where it stopped.`,
    "Start by saying in two sentences what the step is, then ask the owner how they want to go about it.",
  ];
  return lines.join("\n");
}

/** The text with each value of `SCRUB_MIN` characters or more replaced by its name in brackets (`[STRIPE_API_KEY]`), the longest first. */
export function scrub(text: string, secrets: Array<{ name: string; value: string }>): string {
  let out = text;
  for (const { name, value } of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (value.length >= SCRUB_MIN && out.includes(value)) out = out.split(value).join(`[${name}]`);
  }
  return out;
}
