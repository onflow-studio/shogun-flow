// A secret only the owner has, granted to one blocked run (pure): the agent names it on a
// `NEEDS SECRET: <NAME>` line just before its `BLOCKED: …`, the card offers "do it for me" and
// "skip", and a grant resumes the run with the value in its session's environment under that
// name. Only names cross here; a value is only replaced (`scrub`), never written.
import type { Choice } from "./types.ts";

/** The card's choice that grants the secrets it asks for to the run, and the one that tells the agent to go on without them. */
export const GRANT = "do it for me";
export const SKIP_SECRET = "skip";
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

/** The card's two choices: grant the secrets to this run, or have the agent go on without them. */
export function grantChoices(names: string[]): Choice[] {
  const one = names.length === 1;
  return [
    { label: GRANT, description: `grants ${namesText(names)} to this run only; ${one ? "its value is" : "their values are"} never shown`, secretNames: names },
    { label: SKIP_SECRET, description: `the agent goes on without ${one ? "it" : "them"}, or ends blocked` },
  ];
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

/** The text with each value of `SCRUB_MIN` characters or more replaced by its name in brackets (`[STRIPE_API_KEY]`), the longest first. */
export function scrub(text: string, secrets: Array<{ name: string; value: string }>): string {
  let out = text;
  for (const { name, value } of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (value.length >= SCRUB_MIN && out.includes(value)) out = out.split(value).join(`[${name}]`);
  }
  return out;
}
