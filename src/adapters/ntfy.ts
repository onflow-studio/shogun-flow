// Phone notifications through ntfy (https://ntfy.sh): one HTTP POST per card that blocks a run.
// The topic is a secret, since anyone who knows it can read the messages: it comes from the
// environment only and never appears in a message, an event or an error.
import type { Check } from "../checks.ts";
import { issueRef } from "../core/outcome.ts";
import type { Card, CardKind, Notifier, Run } from "../core/types.ts";

export const NTFY_TOPIC_ENV = "SHOGUN_NTFY_TOPIC";

export interface NtfyConfig {
  enabled: boolean;
  server: string;
}

/** The cards a run waits on. A report of a finished pull request waits on nobody. */
const BLOCKING: CardKind[] = ["ask", "permission", "screen", "idle", "blocked", "failed"];
/** The cards of a run that cannot go on at all. */
const URGENT: CardKind[] = ["blocked", "failed"];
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

/** What is sent for a card, or null when the card is not one to send. Never the card's detail: that holds screens and diffs. */
export function ntfyMessage(topic: string, card: Card, run: Run): NtfyMessage | null {
  if (!BLOCKING.includes(card.kind)) return null;
  const choices = card.choices.map((c, i) => `${String.fromCharCode(97 + i)}) ${c.label}`);
  return {
    topic,
    title: `${issueRef(run.issue)} ${run.title}`,
    message: [question(card), ...(choices.length ? ["", ...choices] : [])].join("\n"),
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

  async cardOpened(card: Card, run: Run): Promise<void> {
    const message = ntfyMessage(this.topic, card, run);
    if (!message) return;
    // Published as JSON to the server's root, so the topic is in no URL and the text may be any UTF-8.
    const res = await this.send(this.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(message), signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${this.url} answered ${res.status}`);
  }
}

/** The notifier this setup asks for, or null when it is off, and what `doctor` says about it. */
export function ntfySetup(config: NtfyConfig, env: Record<string, string | undefined>, send?: typeof fetch): { notifier: NtfyNotifier | null; check: Check } {
  const name = "phone (ntfy)";
  const topic = env[NTFY_TOPIC_ENV]?.trim();
  if (!config.enabled) return { notifier: null, check: { name, ok: true, detail: "off: notify.ntfy.enabled is false in shogun.config.json" } };
  if (!topic) return { notifier: null, check: { name, ok: true, detail: `off: to turn it on, set ${NTFY_TOPIC_ENV} to a topic name nobody could guess and subscribe to it in the ntfy app` } };
  return { notifier: new NtfyNotifier(config.server, topic, send), check: { name, ok: true, detail: `on, through ${config.server}` } };
}
