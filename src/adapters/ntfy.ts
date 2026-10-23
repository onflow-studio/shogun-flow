// Phone notifications through ntfy (https://ntfy.sh): one HTTP POST per card that blocks a run.
// The topic is a secret, since anyone who knows it can read the messages: it comes from the
// environment or the secret store, and never appears in a message, an event or an error.
import type { Check } from "../checks.ts";
import { STUCK_PHONE_MS } from "../core/dispatcher.ts";
import { issueRef } from "../core/outcome.ts";
import type { Card, CardKind, Notifier, Run } from "../core/types.ts";
import type { Secrets } from "../secrets.ts";

export const NTFY_TOPIC_ENV = "SHOGUN_NTFY_TOPIC";
export const NTFY_SERVER = "https://ntfy.sh";

/**
 * The phone is the machine's (its topic, server, and whether it is on), for every project; a
 * project only says whether its own cards reach it.
 */
export interface NtfyConfig {
  /** Whether this project's cards reach the phone. */
  enabled: boolean;
  /** The machine's server; the public one when left out. */
  server?: string;
  /** Whether the machine's phone is on; on when left out. */
  machineOn?: boolean;
}

/** The phone as the machine has it (its settings in the home's config.json), and this project's switch. */
export function phoneConfig(machine: { on: boolean; server: string }, enabled = true): NtfyConfig {
  return { enabled, server: machine.server, machineOn: machine.on };
}

/** Whether the machine's phone is set up: a topic is set, on the board or in the environment. */
export function phoneSetUp(secrets: Secrets): boolean {
  try {
    return !!secrets.get(NTFY_TOPIC_ENV)?.trim();
  } catch {
    return false;
  }
}

/**
 * The cards the phone gets: a permission, a stuck issue's card once it is a day old
 * (`STUCK_PHONE_MS`), and a card the role on cards read and made a question of. One triage never
 * read (the role is off, or its agent cannot run headless) or could not answer goes through as it
 * did before triage: the kinds a run waits on. Never an idle one (the daemon resumes or stops the
 * session itself), never a report of a finished pull request. Never the owner's own task (`task`):
 * no agent waits on it, so a woken snooze sends nothing either.
 */
const BLOCKING: CardKind[] = ["ask", "permission", "screen", "blocked", "failed", "stuck"];
/** The cards of a run that cannot go on at all. */
const URGENT: CardKind[] = ["blocked", "failed"];

/** Whether a card is one the phone gets. */
export function reachesPhone(card: Pick<Card, "kind" | "triage" | "status" | "ts">, now = Date.now()): boolean {
  if (card.status !== "open" || !BLOCKING.includes(card.kind)) return false;
  if (card.kind === "stuck") return now - card.ts >= STUCK_PHONE_MS;
  return card.kind === "permission" || card.triage === "question" || card.triage === null || card.triage === "failed";
}
const SEND_TIMEOUT_MS = 10_000;

export interface NtfyMessage {
  topic: string;
  title: string;
  message: string;
  /** ntfy's scale: 3 is the default, 4 is high. */
  priority: 3 | 4;
}

/**
 * What a card says on the phone. A permission card's question carries the command it asks
 * about, which can hold a secret written inline: only the tool's name leaves the machine.
 */
function question(card: Card): string {
  if (card.kind !== "permission") return card.question;
  const tool = card.question.replace(/^allow:\s*/, "").split(":")[0]!.trim().slice(0, 60);
  return tool ? `a permission is waiting: ${tool}` : "a permission is waiting";
}

/**
 * What is sent for a card, or null when the card is not one to send (`reachesPhone`: a stuck
 * issue's card younger than a day is not, and the dispatch pass tells the notifier again once it
 * is). Never the card's detail: that holds screens and diffs. A card on no run is titled by its
 * question's first line, which names the issue.
 */
export function ntfyMessage(topic: string, card: Card, run: Run | null, now = Date.now()): NtfyMessage | null {
  if (!reachesPhone(card, now)) return null;
  const choices = card.choices.map((c, i) => `${String.fromCharCode(97 + i)}) ${c.label}`);
  const [first, ...rest] = question(card).split("\n");
  return {
    topic,
    title: run ? `${issueRef(run.issue)} ${run.title}` : first!,
    message: [run ? question(card) : rest.join("\n") || first!, ...(choices.length ? ["", ...choices] : [])].join("\n"),
    priority: URGENT.includes(card.kind) ? 4 : 3,
  };
}

export class NtfyNotifier implements Notifier {
  readonly kind = "ntfy";
  private readonly url: string;

  constructor(
    server: string,
    private readonly topic: string,
    private readonly send: typeof fetch = fetch,
  ) {
    this.url = server.replace(/\/+$/, "");
  }

  async cardOpened(card: Card, run: Run | null): Promise<void> {
    const message = ntfyMessage(this.topic, card, run);
    if (message) await this.post(message);
  }

  /** The digest: one message, ordinary priority, titled as such. */
  async digest(text: string): Promise<void> {
    await this.post({ topic: this.topic, title: "shogun-flow digest", message: text, priority: 3 });
  }

  /** A message that only says the phone is reached, for the board's test button. */
  async test(): Promise<void> {
    await this.post({ topic: this.topic, title: "shogun-flow", message: "a test from the board: phone notifications work", priority: 3 });
  }

  private async post(message: NtfyMessage): Promise<void> {
    // Published as JSON to the server's root, so the topic is in no URL and the text may be any UTF-8.
    const res = await this.send(this.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(message), signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${this.url} answered ${res.status}`);
  }
}

/** The notifier this setup asks for, or null when it is off, and what `doctor` says about it. */
export function ntfySetup(config: NtfyConfig, secrets: Secrets, send?: typeof fetch): { notifier: NtfyNotifier | null; check: Check } {
  const name = "phone (ntfy)";
  const server = config.server ?? NTFY_SERVER;
  if (config.machineOn === false) return { notifier: null, check: { name, ok: true, detail: "off: the phone is turned off for every project, on the machine's settings" } };
  if (!config.enabled) return { notifier: null, check: { name, ok: true, detail: "off: this project's cards are turned off in its settings" } };
  let topic: string | undefined;
  try {
    topic = secrets.get(NTFY_TOPIC_ENV)?.trim();
  } catch (e) {
    return { notifier: null, check: { name, ok: false, detail: (e as Error).message } };
  }
  if (!topic) return { notifier: null, check: { name, ok: true, detail: `off: to turn it on, set the phone up on the board's machine settings, or export ${NTFY_TOPIC_ENV} as a topic name nobody could guess and subscribe to it in the ntfy app` } };
  return { notifier: new NtfyNotifier(server, topic, send), check: { name, ok: true, detail: `on, through ${server}` } };
}

/**
 * The phone as the daemon serves it: the config and the topic are read again for every card, so
 * turning it on, moving the server or setting the topic on the board applies without a restart.
 */
export class Phone implements Notifier {
  readonly kind = "ntfy";

  constructor(
    private readonly config: () => NtfyConfig,
    private readonly secrets: Secrets,
    private readonly send?: typeof fetch,
  ) {}

  private setup() {
    return ntfySetup(this.config(), this.secrets, this.send);
  }

  check(): Check {
    return this.setup().check;
  }

  async cardOpened(card: Card, run: Run | null): Promise<void> {
    await this.setup().notifier?.cardOpened(card, run);
  }

  /** The digest, when the phone is on; nothing otherwise. */
  async digest(text: string): Promise<void> {
    await this.setup().notifier?.digest(text);
  }

  /** Sends the test message; throws, saying why, when the phone is off. */
  async test(): Promise<void> {
    const { notifier, check } = this.setup();
    if (!notifier) throw new Error(check.detail);
    await notifier.test();
  }
}
