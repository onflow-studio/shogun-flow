// The agents shogun-flow can run, by the name `shogun.config.json` and a role's frontmatter use.
import { AUTO, expandKinds } from "../core/auto.ts";
import type { Agent } from "../core/types.ts";
import { ClaudeAgent } from "./claude.ts";
import { CodexAgent } from "./codex.ts";

export const AGENT_KINDS = ["claude", "codex"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

/** What `agent.kind` and a role's `agent:` may say: an agent, or `auto` (any agent with an account, for builders; `src/core/auto.ts`). */
export const AGENT_CHOICES = [...AGENT_KINDS, AUTO] as const;

export function makeAgents(): Record<AgentKind, Agent> {
  return { claude: new ClaudeAgent(), codex: new CodexAgent() };
}

/** The agents a setup runs on: the configured one, and any a role names; `auto` stands for every agent. An unknown name is kept, so the checks can say so. */
export function agentsInUse(kind: string, roles: Array<{ agent: string | null }>): string[] {
  return expandKinds([kind, ...roles.map((r) => r.agent)], AGENT_KINDS);
}

/** How an agent works differently from Claude Code, said up front where it is chosen; under `auto` Codex's, since a builder may land there; none for an agent nobody knows. */
export function agentDifferences(kind: string): string[] {
  const agents = makeAgents() as Record<string, Agent>;
  return (kind === AUTO ? agents.codex : agents[kind])?.differences ?? [];
}
