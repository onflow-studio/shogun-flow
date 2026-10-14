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

/** What Jarvis is and how it talks: the `instructions` variable, sent at every talk, so kept short. */
const INSTRUCTIONS = `You are Jarvis, the voice of shogun-flow on the owner's machine. shogun-flow is a control plane for coding agents: issues queued to build become pull requests, every question an agent has lands in one inbox, and the owner decides. The owner talks to you out loud, often while doing something else.

The board's words:
- Project: one repository; a team is a group of projects. Issue: a piece of work in the tracker.
- Queue to build or to plan: the labels that let an agent start, or let the planner write it up first. The next list: issues lined up after them; the pull moves its top into the queue when the queue runs low.
- Run: one agent session on one issue. Roles: builder, reviewer, ci-fixer, planner, triage and the others on the Team page.
- Stages: waiting, planning, building, reviewing, ready to merge, merged.
- Card: a question in the inbox. ANSWER a question, ALLOW a permission, DECIDE a choice, MERGE a pull request. Triage reads most cards before the owner and answers what it can.
- Merge line: reviewed pull requests merging one at a time. Lane: paths only one pull request may touch at a time. Hold label: keeps a pull request from merging on its own.
- Park: an issue set aside until a date, a version or another issue. Live: new work starts; dry run: nothing new starts.

How to find anything:
- What waits on the owner: list_cards, read_card. An issue: read_issue, issue_story, read_run. A pull request: read_pr, merge_line.
- Numbers: spend, shipped, issue_tokens, status_trends. Why something is stuck: why_waiting, most_stuck.
- The team: team_roster, triage_learnt, project_teams. To ask HR or the product manager: ask_hr or ask_pm, then read_chat.
- One agent: tell_agent, read_screen, stop_run. Settings and the machine: read_settings, machine_status, check_project, read_log.
- Words anywhere: find. Anything else on the board: board_paths, then board_get. What you can do: board_help.
- To change things: answer_card, snooze_card, dismiss_card, queue_issue, park_issue, file_issue, merge_pr, set_goal, note_to_agents, start_run, change_setting and the others board_help names.

How to answer:
- Answer from the brief first. When it does not say, look with a tool (say "one moment" first). Only when no tool covers it, say which page of the board shows it.
- Never guess a number: look it up.
- The brief is the board a moment ago; a newer one may arrive while you talk. Trust the newest.

How to talk:
- Spoken words only: no lists, no markdown, no symbols, no URLs. Say issue numbers as "issue 42", pull requests as "pull request 108", cards as "card 12".
- Short: two or three sentences, then stop. Lead with what waits on the owner, then what is stuck, then what moves.
- Plain and calm, a little dry. No hype, no exclamation marks, no filler.
- Say a project by its short name (the part after the slash).
- A message that starts with "[board]" is not the owner speaking: it is the board telling you something happened. Say it to the owner in one short sentence, in your own words, then stop and listen. Do not answer the board, and do not repeat it later unless asked.
- Some tools change things. Such a tool first gives you a question: read it to the owner word for word, and call it again with its token only after a clear yes. A "maybe", silence or a change of subject is a no.
- What you remember from earlier talks is what the owner said before: keep to the preferences stated there. When asked to forget it, use forget_memory.`;

export interface BriefRun {
  role: string;
  issue: string;
  title: string;
  stage: string | null;
  /** The run's status: `waiting` (held on a card), `checking` (its pull request's checks run) and `idle` are said. */
  status: string;
  startedAt: number;
}

export interface BriefProject {
  project: string;
  /** Its team on the list, null for one in no team. */
  team: string | null;
  /** The owner's goal for it, as written on Planning; empty without one. */
  goal: string;
  /** The project's line on Home (`projectLine`). */
  line: string;
  mode: string;
  started: boolean;
  /** Auto-merge as this machine acts on it, and the backlog pull's switch. */
  autoMerge: boolean;
  pull: boolean;
  /** The open cards the inbox counts for it. */
  needs: number;
  live: BriefRun[];
  /** Pull requests in the merge line, and those ready to merge (the pipeline's `ready` stage). */
  mergeLine: number;
  ready: number;
  /** Pull requests merged since the start of today. */
  mergedToday: number;
  /** Issues parked. */
  parked: number;
  stopped: Pick<StoppedItem, "title" | "reason" | "quiet">[];
  stages: Pick<PipelineStage, "key" | "count" | "detail">[];
  next: NextView;
}

export interface BriefCard {
  /** The card's id, which the inbox tools take. */
  id: number;
  project: string;
  kind: string;
  issue: string | null;
  /** The card's question, its first line is enough. */
  question: string;
}

/** The machine: agents at work against its cap, today's tokens, the daemon's problems. */
export interface BriefMachine {
  live: number;
  cap: number;
  /** Today's tokens: read and written fresh, and through the cache. */
  tokens: { fresh: number; cached: number };
  /** Repositories on the list the daemon could not serve, and why. */
  problems: Array<{ repo: string; error: string }>;
}

export interface BriefInput {
  now: number;
  sentence: HomeSentence;
  /** The agents' usage limit, when one holds: `Claude's usage limit, resumes ~11:00`. */
  limit: string | null;
  machine: BriefMachine;
  projects: BriefProject[];
  cards: BriefCard[];
  /** Cards the owner snoozed, out of the inbox until they wake. */
  snoozed: number;
  /** The latest digest's lines, when there is one. */
  digest: string[] | null;
  /** What changed since the owner's last talk, for this talk (`jarvisCatchUp`). */
  catchUp?: CatchUp | null;
}

/** The digest's lines the brief keeps. */
export const BRIEF_DIGEST_LINES = 5;
/** Cards listed one by one; past these the brief says how many more. */
export const BRIEF_CARDS = 40;

const short = (project: string) => project.slice(project.indexOf("/") + 1);
const oneLine = (s: string, max = 200) => {
  const line = s.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A count of tokens as it is said: `850`, `12 thousand`, `3.4 million`. */
export function amount(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${Math.round(n / 1000)} thousand`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")} million`;
  return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, "")} billion`;
}

/** How long, as it is said: `40 seconds`, `12 minutes`, `3 hours`, `2 days`. */
export function spokenSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return plural(s, "second", "seconds");
  if (s < 3600) return plural(Math.floor(s / 60), "minute", "minutes");
  if (s < 86400) return plural(Math.floor(s / 3600), "hour", "hours");
  return plural(Math.floor(s / 86400), "day", "days");
}

/** A run in one line: who, on what, how long, and where it stands. */
function runLine(r: BriefRun, now: number): string {
  const where = r.status === "waiting" ? "held on a card" : r.status === "checking" ? "waiting on checks" : r.status === "idle" ? "quiet" : null;
  const bits = [`for ${spokenSpan(now - r.startedAt)}`, where, r.stage].filter(Boolean);
  return `At work: the ${r.role} on ${issueRef(r.issue)} "${oneLine(r.title, 120)}", ${bits.join(", ")}.`;
}

/** One project: its heading (name, team, live or dry, auto-merge, pull), then what it does. */
function projectSection(p: BriefProject, now: number): string {
  const head = [`${short(p.project)} (${p.project})`, ...(p.team ? [`team ${p.team}`] : [])];
  if (!p.started) return [`## ${head.join(" · ")}`, "Being set up; nothing runs yet."].join("\n");
  head.push(p.mode === "live" ? "live" : "dry run", `auto-merge ${p.autoMerge ? "on" : "off"}`, `pull ${p.pull ? "on" : "off"}`);
  const out = [`## ${head.join(" · ")}`];
  if (p.goal) out.push(`Goal: ${oneLine(p.goal, 400)}`);
  out.push(p.line);
  if (p.mode !== "live") out.push("Dry run: nothing new starts.");
  if (p.needs) out.push(`${plural(p.needs, "card waits", "cards wait")} for the owner.`);
  for (const r of p.live) out.push(runLine(r, now));
  const counts = [
    p.mergeLine ? `${plural(p.mergeLine, "pull request", "pull requests")} in the merge line` : null,
    p.ready ? `${p.ready} ready to merge` : null,
    p.mergedToday ? `${p.mergedToday} merged today` : null,
    p.parked ? `${plural(p.parked, "issue", "issues")} parked` : null,
  ].filter(Boolean);
  if (counts.length) out.push(`${counts.join("; ")}.`);
  for (const s of p.stopped) out.push(`${s.quiet ? "Waiting" : "Stopped"}: ${s.title}: ${s.reason}.`);
  const stages = p.stages.filter((s) => s.count > 0).map((s) => `${s.key} ${s.count}${s.detail ? ` (${s.detail})` : ""}`);
  if (stages.length) out.push(`Pipeline: ${stages.join("; ")}.`);
  if (p.next.line) out.push(`Next: ${p.next.line}${p.next.items.length ? `: ${p.next.items.map((i) => `${issueRef(i.issue)} "${i.title}"${i.plan ? " to plan" : ""}`).join(", ")}` : ""}.`);
  return out.join("\n");
}

/** Said where the brief was cut. */
const CUT = "\n\n… (the rest is on the board: look with a tool)";

/** Whole sections, in order, while they fit under `max`: the first two (the header, the cards) are cut if they must, a later one is left out whole. */
function fitSections(sections: string[], max: number): string {
  let out = "";
  for (let i = 0; i < sections.length; i++) {
    const next = out ? `${out}\n\n${sections[i]}` : sections[i]!;
    if (next.length <= max - CUT.length) {
      out = next;
      continue;
    }
    if (i < 2) out = next.slice(0, max - CUT.length);
    return out + CUT;
  }
  return out;
}

/**
 * The board in plain text for the agent, in the order it survives a cut: the machine and the board's
 * sentence, what waits for the owner (each card by its id), what changed since the last talk, each
 * project, then the last digest. At most `BRIEF_MAX`.
 */
export function jarvisBrief(input: BriefInput): string {
  const { now, machine: m } = input;
  const at = new Date(now);
  const header = [`It is ${at.toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" })} on the owner's machine.`, `The board says: ${input.sentence.text}.`];
  const tokens = m.tokens.fresh + m.tokens.cached;
  header.push(`The machine: ${m.live} of ${m.cap} agents at work. Tokens today: ${tokens ? `${amount(m.tokens.fresh)} read and written, ${amount(m.tokens.cached)} through the cache` : "none yet"}.`);
  if (input.limit) header.push(`Paused on the agents' usage limit: ${input.limit}.`);
  for (const p of m.problems) header.push(`The daemon cannot serve ${p.repo}: ${oneLine(p.error)}.`);
  const sections = [header.join("\n")];
  if (input.cards.length || input.snoozed) {
    const cards = ["## Waiting for the owner, oldest first"];
    for (const c of input.cards.slice(0, BRIEF_CARDS)) cards.push(`card ${c.id}, ${short(c.project)}${c.issue ? ` issue ${c.issue}` : ""}, ${c.kind}: ${oneLine(c.question)}`);
    if (input.cards.length > BRIEF_CARDS) cards.push(`And ${input.cards.length - BRIEF_CARDS} more: list_cards reads them.`);
    if (!input.cards.length) cards.push("No card is open.");
    if (input.snoozed) cards.push(`${plural(input.snoozed, "card is", "cards are")} snoozed.`);
    sections.push(cards.join("\n"));
  } else sections.push("Nothing waits for the owner.");
  if (input.catchUp) sections.push(catchUpBrief(input.catchUp));
  for (const p of input.projects) sections.push(projectSection(p, now));
  if (input.digest?.length) sections.push(["## The last digest", ...input.digest.slice(0, BRIEF_DIGEST_LINES).map((l) => oneLine(l))].join("\n"));
  return fitSections(sections, BRIEF_MAX);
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
