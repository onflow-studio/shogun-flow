// The mixed pool, pure: `agent: auto` (the project's `agent.kind`, or a role's `agent:`) lets a run
// take an account of any agent's kind, and the score (`src/core/accounts.ts`) picks across them.
// Only a role at the `build` place may land on another agent than the base one: every other place
// (`before-build`, `after-build`, `red`, `plan`, the role on cards, the roles on a clock or an
// event, and the chats) filters to Claude Code, whatever `auto` says. A role may still name
// `agent: codex` outright. Nothing here reads a login or starts a process.
import type { Place, Role } from "./roles.ts";

/** The kind that means "any agent with an account": the project's `agent.kind` or a role's `agent:`. */
export const AUTO = "auto";

/** The agent an `auto` run lands on when the pool has nothing to pick (the owner's own login), and the only one every place but `build` runs on. */
export const BASE_AGENT = "claude";

/** The places whose roles may land on another agent than the base one under `auto`: the builder's. */
export const MIXED_PLACES: readonly Place[] = ["build"];

export const isAuto = (kind: string | null | undefined): boolean => kind === AUTO;

/** The agent kind `auto` stands for where one agent must be named: the base one. Any other kind is itself. */
export function baseAgent(kind: string): string {
  return isAuto(kind) ? BASE_AGENT : kind;
}

/**
 * The agent kinds a run of a role may take, in the pool's order: the one it names (the role's
 * `agent:`, else the project's `agent.kind`); under `auto`, every known kind at a `MIXED_PLACES`
 * place, the base agent alone anywhere else. `known` is the agents the daemon runs, the base one first.
 */
export function agentKinds(wanted: string | null | undefined, place: Place | null, known: readonly string[]): string[] {
  if (!isAuto(wanted)) return [wanted ?? BASE_AGENT];
  if (place && MIXED_PLACES.includes(place) && known.length) return [...known];
  return [BASE_AGENT];
}

/** The agents a configuration runs on: `auto` stands for every known kind. */
export function expandKinds(kinds: readonly (string | null)[], known: readonly string[]): string[] {
  return [...new Set(kinds.flatMap((k) => (!k ? [] : isAuto(k) ? [...known] : [k])))];
}

/** The heading that opens a role file's Codex section: the prompt a Codex session gets in place of the body before it. */
const CODEX_HEADING = /^##\s+codex\s*$/im;

/**
 * A role file's body split at its `## codex` heading: `prompt` is what comes before it, the prompt
 * every other agent gets; `codexPrompt` what follows, to the end of the file, the one a Codex session
 * gets instead (it may carry its own `##` headings). Null without the heading.
 */
export function splitCodex(body: string): { prompt: string; codexPrompt: string | null } {
  const m = CODEX_HEADING.exec(body);
  if (!m) return { prompt: body.trim(), codexPrompt: null };
  return { prompt: body.slice(0, m.index).trim(), codexPrompt: body.slice(m.index + m[0].length).trim() };
}

/** The prompt a run of the role gets on an agent of `kind`: the Codex section on Codex, when the file has one; the body otherwise. */
export function promptFor(role: Pick<Role, "prompt" | "codexPrompt">, kind: string): string {
  return kind === "codex" && role.codexPrompt ? role.codexPrompt : role.prompt;
}

/** How long a repository's Codex check (its config loads, a session can commit) holds before it is run again. */
export const AGENT_READY_MS = 10 * 60_000;

/** The `run.warn` line when a Codex builder goes on the base agent instead: why Codex cannot work there (its config, a commit). */
export function notReadyLine(kind: string, reason: string): string {
  return `${kind} cannot work in this repository (${reason}): the run goes on ${BASE_AGENT} instead`;
}
