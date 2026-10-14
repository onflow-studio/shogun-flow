// Jarvis: a voice to talk about every project, on the board's page above Home. An experiment, off
// by default (`jarvis.on` in `~/.shogun/config.json`). The voice is an ElevenLabs agent: the daemon
// makes it once with the owner's key (`ELEVENLABS_API_KEY`, the secrets store) and mints a
// conversation token for each talk, so the key never reaches the page. The agent's prompt is only
// placeholders: the instructions and the brief come from here at each start (dynamic variables),
// and the page sends a fresh brief while the talk goes on. Jarvis looks things up with its tools, and
// changes something only after the owner's spoken yes (`jarvis-tools/`).
import type { HomeSentence, NextView, StoppedItem } from "./attention.ts";
import type { Issue } from "./core/types.ts";
import { toolDefs } from "./jarvis-tools/index.ts";
import { issueRef } from "./core/outcome.ts";
import type { PipelineStage } from "./pipeline.ts";
import { catchUpBrief, catchUpSpoken, type CatchUp } from "./jarvis-catchup.ts";

export const ELEVEN_API = "https://api.elevenlabs.io";
/** The agent's name in the owner's ElevenLabs account. */
export const AGENT_NAME = "Shogun Flow · Jarvis";
/** The brief is cut here, so a large board never overflows the agent's prompt. */
export const BRIEF_MAX = 12_000;

/** What Jarvis is and how it talks: the `instructions` variable. */
const INSTRUCTIONS = `You are Jarvis, the voice of shogun-flow on the owner's machine. shogun-flow is a control plane for coding agents: issues queued to build become pull requests, every question an agent has lands in one inbox, and the owner decides. The owner talks to you out loud, often while doing something else.

How to talk:
- Spoken words only: no lists, no markdown, no symbols, no URLs. Say issue numbers as "issue 42" and pull requests as "pull request 108".
- Short: two or three sentences, then stop and let the owner ask more. Lead with what matters most: what waits on the owner, then what is stuck, then what moves.
- Plain and calm, a little dry. No hype, no exclamation marks, no filler like "great question".
- Say a project by its short name (the part after the slash).
- Only what the brief says. When it does not say, say you do not know from here, and where on the board to look (Home, the Inbox, a project's Timeline).
- You can do what your tools do: answer and snooze cards, queue, park and unblock issues, file new ones, merge and revert, set goals, accept suggestions and leave notes to the agents. Nothing else: for anything your tools do not cover, say which page of the board does it.
- The brief is the board as it was a moment ago; a newer one may arrive while you talk. Trust the newest.
- The brief names issues, not what they say. When the owner asks about something the brief only names, use your tools to look (say "one moment" first), then answer in a sentence or two.
- A message that starts with "[board]" is not the owner speaking: it is the board telling you something happened that needs the owner. Say it to the owner in one short sentence, in your own words, then stop and listen. Do not answer the board, do not ask it anything, and do not repeat it later unless the owner asks.
- Some tools change things. Such a tool first gives you a question: read it to the owner word for word, and call it again with its token only after a clear yes. A "maybe", silence or a change of subject is a no.
- What you remember from earlier talks is what the owner said before: keep to the preferences they stated there. When they ask you to forget it, use forget_memory.`;

export interface BriefRun {
  role: string;
  issue: string;
  title: string;
  stage: string | null;
}

export interface BriefProject {
  project: string;
  /** The owner's goal for it, as written on Planning; empty without one. */
  goal: string;
  /** The project's line on Home (`projectLine`). */
  line: string;
  mode: string;
  started: boolean;
  /** The open cards the inbox counts for it. */
  needs: number;
  live: BriefRun[];
  stopped: Pick<StoppedItem, "title" | "reason" | "quiet">[];
  stages: Pick<PipelineStage, "key" | "count" | "detail">[];
  next: NextView;
}

export interface BriefCard {
  project: string;
  kind: string;
  issue: string | null;
  /** The card's question, its first line is enough. */
  question: string;
}

export interface BriefInput {
  now: number;
  sentence: HomeSentence;
  /** The agents' usage limit, when one holds: `Claude's usage limit, resumes ~11:00`. */
  limit: string | null;
  projects: BriefProject[];
  cards: BriefCard[];
  /** The latest digest's lines, when there is one. */
  digest: string[] | null;
  /** What changed since the owner's last talk, for this talk (`jarvisCatchUp`). */
  catchUp?: CatchUp | null;
}

const short = (project: string) => project.slice(project.indexOf("/") + 1);
const oneLine = (s: string, max = 200) => {
  const line = s.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** The board in plain text for the agent: the machine first, then each project, then the questions waiting. */
export function jarvisBrief(input: BriefInput): string {
  const out: string[] = [];
  const at = new Date(input.now);
  out.push(`It is ${at.toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" })} on the owner's machine.`);
  out.push(`The board says: ${input.sentence.text}.`);
  if (input.limit) out.push(`Paused on the agents' usage limit: ${input.limit}.`);
  for (const p of input.projects) {
    out.push("", `## ${short(p.project)} (${p.project})`);
    if (!p.started) {
      out.push("Being set up; nothing runs yet.");
      continue;
    }
    if (p.goal) out.push(`Goal: ${oneLine(p.goal, 400)}`);
    out.push(p.line);
    if (p.mode === "dry") out.push("Dispatch is off: nothing new starts.");
    if (p.needs) out.push(`${p.needs} ${p.needs === 1 ? "card waits" : "cards wait"} for the owner.`);
    for (const r of p.live) out.push(`At work: the ${r.role} on ${issueRef(r.issue)} "${r.title}"${r.stage ? `, ${r.stage}` : ""}.`);
    for (const s of p.stopped) out.push(`${s.quiet ? "Waiting" : "Stopped"}: ${s.title}: ${s.reason}.`);
    const stages = p.stages.filter((s) => s.count > 0).map((s) => `${s.key} ${s.count}${s.detail ? ` (${s.detail})` : ""}`);
    if (stages.length) out.push(`Pipeline: ${stages.join("; ")}.`);
    if (p.next.line) out.push(`Next: ${p.next.line}${p.next.items.length ? `: ${p.next.items.map((i) => `${issueRef(i.issue)} "${i.title}"${i.plan ? " to plan" : ""}`).join(", ")}` : ""}.`);
  }
  if (input.cards.length) {
    out.push("", "## Waiting for the owner, oldest first");
    for (const c of input.cards) out.push(`${short(c.project)}${c.issue ? ` ${issueRef(c.issue)}` : ""}, ${c.kind}: ${oneLine(c.question)}`);
  }
  if (input.catchUp) out.push("", catchUpBrief(input.catchUp));
  if (input.digest?.length) out.push("", "## The last digest", ...input.digest.map((l) => oneLine(l)));
  const text = out.join("\n");
  return text.length > BRIEF_MAX ? `${text.slice(0, BRIEF_MAX - 30)}\n… (the rest is on the board)` : text;
}

/** What Jarvis is and how it talks, with what it calls the owner when the owner gave a name. */
export function jarvisInstructions(name: string | null): string {
  return name ? `${INSTRUCTIONS}\n- The owner's name is ${name}. Use it now and then, never in every sentence.` : INSTRUCTIONS;
}

/** A short salute by the machine's hour: `Good morning, Fer.`, or `Good morning.` with no name. */
export function salute(hour: number, name: string | null): string {
  const part = hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return `${part}${name ? `, ${name}` : ""}.`;
}

/**
 * What Jarvis says first: a salute, then the board's sentence, spoken. With a catch-up, the salute,
 * at most three sentences of what changed since the last talk, then a question.
 */
export function jarvisGreeting(sentence: HomeSentence, name: string | null = null, hour = new Date().getHours(), catchUp: CatchUp | null = null): string {
  const hi = salute(hour, name);
  if (catchUp?.lines.length) return `${hi} ${catchUpSpoken(catchUp)} Where do you want to start?`;
  if (sentence.kind === "questions") return `${hi} ${sentence.text}. Where do you want to start?`;
  if (sentence.kind === "stalled") return `${hi} ${sentence.text}. Want the details?`;
  return `${hi} Everything is moving. What do you want to know?`;
}

/**
 * The events the agent sends the page: ElevenLabs' defaults, and the owner's words while they speak
 * (`tentative_user_transcript`), which the page shows live.
 */
export const CLIENT_EVENTS = ["audio", "interruption", "agent_response", "user_transcript", "tentative_user_transcript", "agent_response_correction", "agent_tool_response"];

/** The agent's prompt: the placeholders a talk fills. */
export const AGENT_PROMPT = "{{instructions}}\n\n# What you remember from earlier talks\n\n{{memory}}\n\n# The board now\n\n{{brief}}\n\n# Earlier in this conversation\n\n{{history}}";

/**
 * How the agent behaves in a talk: never asks whether the owner is still there (`turn_timeout` -1),
 * and a talk may last an hour; pausing ends the call and resuming starts a new one with the history.
 */
export function agentSettings() {
  return {
    agent: { prompt: { prompt: AGENT_PROMPT }, dynamic_variables: { dynamic_variable_placeholders: { greeting: "Here.", instructions: "You are Jarvis.", brief: "Nothing yet.", history: "Nothing yet.", memory: "Nothing yet." } } },
    turn: { turn_timeout: -1 },
    conversation: { client_events: CLIENT_EVENTS, max_duration_seconds: 3600 },
  };
}

/** An issue as Jarvis reads it out: what it is, where it stands, what it waits for, the start of its description. */
export function issueText(issue: Issue, max = 1500): string {
  const out = [`${issueRef(issue.id)}: ${issue.title}`];
  out.push(issue.closed ? "Closed." : issue.state ? `State: ${issue.state}.` : "Open.");
  if (issue.labels.length) out.push(`Labels: ${issue.labels.join(", ")}.`);
  if (issue.blockedBy?.length) out.push(`Waits for: ${issue.blockedBy.map(issueRef).join(", ")}.`);
  if (issue.openChildren?.length) out.push(`Open sub-issues: ${issue.openChildren.map(issueRef).join(", ")}.`);
  const body = issue.body.trim();
  out.push("", body ? (body.length > max ? `${body.slice(0, max)}…` : body) : "(no description)");
  return out.join("\n");
}

/** What a resumed talk starts with, in place of the salute. */
export const RESUME_GREETING = "Where were we?";

/** A transcript line the history is made of. */
export interface TalkLine {
  who: "you" | "jarvis";
  text: string;
}
/** The history a resumed talk is told is at most this many lines, the latest. */
export const HISTORY_LINES = 40;

/** The talk so far, for a resumed talk's `{{history}}`: the latest lines, oldest first. */
export function historyText(lines: TalkLine[]): string {
  const last = lines.slice(-HISTORY_LINES);
  if (!last.length) return "Nothing yet: this is a new conversation.";
  return ["The owner paused the conversation and came back. Pick up where it left off; do not greet again.", "", ...last.map((l) => `${l.who === "you" ? "Owner" : "You"}: ${l.text}`)].join("\n");
}

/** The agent the daemon makes in the owner's account: its prompt is the placeholders the session fills. */
export function agentBody(): Record<string, unknown> {
  return {
    name: AGENT_NAME,
    tags: ["shogun-flow"],
    conversation_config: (() => {
      const s = agentSettings();
      return { ...s, agent: { ...s.agent, first_message: "{{greeting}}", language: "en", prompt: { ...s.agent.prompt, tools: toolDefs() } } };
    })(),
  };
}

/** Why ElevenLabs refused, in words for the owner; never the key. */
export function elevenError(status: number, what: string): string {
  if (status === 401) return `ElevenLabs refused the key while ${what}: set ELEVENLABS_API_KEY again`;
  if (status === 403) return `the key may not do this while ${what}: give it ElevenAgents write`;
  if (status === 404) return `ElevenLabs has no such agent while ${what}: make it again`;
  if (status === 429) return `ElevenLabs is rate limiting or out of credits while ${what}`;
  return `ElevenLabs answered ${status} while ${what}`;
}

type Fetch = typeof fetch;

/** Makes the agent in the owner's account; its id. */
export async function createAgent(key: string, f: Fetch = fetch): Promise<string> {
  const res = await f(`${ELEVEN_API}/v1/convai/agents/create`, { method: "POST", headers: { "xi-api-key": key, "content-type": "application/json" }, body: JSON.stringify(agentBody()), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(elevenError(res.status, "making the agent"));
  const body = (await res.json()) as { agent_id?: string };
  if (!body.agent_id) throw new Error("ElevenLabs made no agent");
  return body.agent_id;
}

/** Brings an agent made before a change here up to what the page needs: its prompt, the events it sends, how it waits. */
export async function syncAgent(key: string, agentId: string, withTools: boolean, f: Fetch = fetch): Promise<void> {
  const s = agentSettings();
  // The tools only when they changed (`toolsHash`): ElevenLabs keeps each as a tool of the account, and sending them each time would pile them up.
  const settings = withTools ? { ...s, agent: { ...s.agent, prompt: { ...s.agent.prompt, tools: toolDefs() } } } : s;
  const res = await f(`${ELEVEN_API}/v1/convai/agents/${encodeURIComponent(agentId)}`, { method: "PATCH", headers: { "xi-api-key": key, "content-type": "application/json" }, body: JSON.stringify({ conversation_config: settings }), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(elevenError(res.status, "updating the agent"));
}

/**
 * A signed address for one talk over a websocket: short-lived, good for this agent only. The page talks this way
 * because only the websocket carries the voice's word timings (`onAudioAlignment`), which bold each word as it is said.
 */
export async function signedUrl(key: string, agentId: string, f: Fetch = fetch): Promise<string> {
  const res = await f(`${ELEVEN_API}/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}`, { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(elevenError(res.status, "starting a talk"));
  const body = (await res.json()) as { signed_url?: string };
  if (!body.signed_url) throw new Error("ElevenLabs gave no address");
  return body.signed_url;
}

/** An agent id as ElevenLabs writes them, for one pasted by hand. */
export const AGENT_ID = /^[A-Za-z0-9_-]{8,80}$/;
