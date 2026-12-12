// `shogun.config.json`, committed in the repository so a team shares one setup. Every field has
// a default except how agents may act: that one is asked, never assumed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { AGENT_CHOICES } from "./adapters/agents.ts";
import { MACHINE_LIMITS } from "./core/dispatcher.ts";
import { APART_MAX_MINUTES } from "./core/areas.ts";
import { CLAUDE_EFFORTS, CODEX_EFFORTS, DEFAULT_TIERS, TIERS, type TierTable } from "./core/tiers.ts";
import { repoPaths } from "./paths.ts";

/** A model's name as an agent's CLI takes it (`opus`, `claude-opus-5-5`, `gpt-5.3-codex`): one word, no shell in it. */
const ModelName = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/, "a model's name is one word of letters, digits, dots, dashes, colons and slashes");

/**
 * The tier table (`tiers`): per tier, the Claude model and `--effort`, the Codex model and
 * `model_reasoning_effort`, and the burn guess. Any field left out keeps its default (Codex's model:
 * none, so Codex starts on its own default; `null` sets it back); `null` or
 * left out as a whole, runs start on `agent.model` as before and no effort is passed.
 */
const TierRow = z.strictObject({
  claude: z.strictObject({ model: ModelName.optional(), bedrockModel: ModelName.optional(), effort: z.enum(CLAUDE_EFFORTS).optional() }).optional(),
  codex: z.strictObject({ model: ModelName.nullable().optional(), effort: z.enum(CODEX_EFFORTS).optional() }).optional(),
  /** The share of an account's five-hour window one run of the tier spends per hour, as a percentage. */
  burn: z.number().min(0).max(100).optional(),
});
const Tiers = z
  .strictObject(Object.fromEntries(TIERS.map((t) => [t, TierRow.optional()])) as Record<(typeof TIERS)[number], z.ZodOptional<typeof TierRow>>)
  .transform((given): TierTable => Object.fromEntries(TIERS.map((t) => [t, { claude: { ...DEFAULT_TIERS[t].claude, ...given[t]?.claude }, codex: { ...DEFAULT_TIERS[t].codex, ...given[t]?.codex }, burn: given[t]?.burn ?? DEFAULT_TIERS[t].burn }])) as TierTable);

/** An MCP server a session may use: a command it starts, or a URL it reaches. */
const McpServer = z.union([
  z.strictObject({ command: z.string().trim().min(1), args: z.array(z.string()).max(50).default([]) }),
  z.strictObject({ type: z.enum(["http", "sse"]), url: z.url() }),
]);

export const ConfigSchema = z.object({
  tracker: z
    .object({
      /** Where issues come from: GitHub Issues, or Linear (`LINEAR_API_KEY` from the environment). Pull requests stay on GitHub. */
      kind: z.enum(["github", "linear"]).default("github"),
      readyLabel: z.string().min(1).default("ready"),
      /** An issue carrying it starts a planner, which writes it up for a builder. */
      planLabel: z.string().min(1).default("shogun:plan"),
      workingLabel: z.string().min(1).default("shogun:working"),
      reviewLabel: z.string().min(1).default("shogun:review"),
      /** A pull request carrying it is never merged by the daemon. */
      holdLabel: z.string().min(1).default("shogun:hold"),
      /** An issue parked on something outside the repository carries it, off both queues, until its probe clears. */
      waitingLabel: z.string().min(1).default("shogun:waiting"),
      /** Whether a run's start and end are also written as comments on the issue. */
      comment: z.boolean().default(true),
      /** An issue carrying any of these never starts, to be built or planned: `blocked`, `on hold`. */
      skipLabels: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
      /** The label of the "next" list: issues the owner lined up to be pulled into the queue as it empties (`dispatch.pull`). */
      nextLabel: z.string().min(1).default("next"),
      /** The product manager's moves the owner accepted: an issue for a later batch, and one not to be done. */
      laterLabel: z.string().min(1).default("later"),
      wontDoLabel: z.string().min(1).default("wont-do"),
      /** Linear: the key of the team work comes from (`ENG`). */
      team: z.string().min(1).optional(),
      /** Linear: the workflow state that is the "next" list, instead of the next label. */
      nextState: z.string().min(1).optional(),
      /** Linear: the workflow state that means ready, instead of the ready label. */
      readyState: z.string().min(1).optional(),
      /** Linear: the state a claimed issue moves to; "In Progress" when unset. */
      workingState: z.string().min(1).optional(),
      /** Linear: the state an issue moves to when its pull request is handed over; "In Review" when unset. */
      reviewState: z.string().min(1).optional(),
      /** Linear: the state a parked issue moves to; the waiting label when unset. */
      waitingState: z.string().min(1).optional(),
      /** Linear: the states the product manager's accepted moves go to, instead of the later and won't-do labels. */
      laterState: z.string().min(1).optional(),
      wontDoState: z.string().min(1).optional(),
      /** Linear: the workflow state that queues an issue to be planned, instead of the plan label. */
      planState: z.string().min(1).optional(),
      /** Linear: the state an issue moves to when its planner ends `PLAN READY`; the ready state queues it to build at once, with no card. Unset: it stays where it is and a card asks. */
      plannedState: z.string().min(1).optional(),
      /** Linear: the state an issue moves to when its planner ends `PLAN BLOCKED`; the card opens all the same. */
      needsInputState: z.string().min(1).optional(),
    })
    .prefault({})
    .refine((t) => t.kind !== "linear" || !!t.team, { message: "a Linear tracker needs tracker.team, the team's key", path: ["team"] }),
  agent: z
    .object({
      /** The agent every role runs on, unless its frontmatter names another; `auto`: a builder takes an account of any agent, every other role Claude Code (`src/core/auto.ts`). */
      kind: z.enum(AGENT_CHOICES).default("claude"),
      model: z.string().nullable().default(null),
      /** "auto": prompts off behind the guard. "ask": every permission request becomes a card. */
      permissions: z.enum(["auto", "ask"]).optional(),
      /** A dotenv file, outside the repository, whose variables every session of this project starts with; `~` is the home directory. */
      envFile: z.string().trim().min(1).nullable().default(null),
      /** Hosts a session's shell commands may reach beyond GitHub and the package registries (`api.example.com`, `*.example.com`); never this machine. */
      hosts: z.array(z.string().trim().min(1).max(253)).max(100).default([]),
      /**
       * Whether the project's local stack is open to its runs: each run's shell may start the app on
       * ports of its own (`src/core/ports.ts`) and reach it on this machine, so its sandbox binds and
       * reaches every local port. Acts only once turned on on this machine too (`localStackHere`).
       * Docker stays closed: the owner keeps the project's services up.
       */
      localStack: z.boolean().default(false),
      /**
       * MCP servers a session may use, each named (`github`: `{ "command": "…", "args": […] }` or
       * `{ "type": "http", "url": "…" }`); none by default. Their tools run outside the sandbox and the
       * guard, with whatever login the server holds. Credentials come from the environment file, never here.
       */
      mcpServers: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "a server's name: letters, digits, - and _"), McpServer).default({}),
      /** What commits and pull request descriptions say about the agent (Claude Code's `attribution`; empty for none). Wins over the base branch's committed `.claude/settings.json`; unset, that file's keys apply. */
      attribution: z.object({ commit: z.string().max(2000).optional(), pr: z.string().max(2000).optional() }).optional(),
    })
    .prefault({}),
  workspace: z
    .object({
      kind: z.literal("worktree").default("worktree"),
      /** The branch runs start from and open pull requests against; unset = the repository's default. */
      baseBranch: z.string().trim().min(1).max(200).nullable().default(null),
    })
    .prefault({}),
  codeHost: z
    .object({
      /** The deploy workflow (its file name, `deploy.yml`, or its name) whose runs on the base branch say when a merge went live; unset = deploys are not followed. */
      deployWorkflow: z.string().trim().min(1).max(200).nullable().default(null),
      /** The commit status context (`deploy/production`) whose state on the base branch's commits says a deploy finished, for a deployer outside the repository's workflows; unset = deploys are not followed this way. Not with `deployWorkflow`. */
      deployStatus: z.string().trim().min(1).max(200).nullable().default(null),
    })
    .prefault({})
    .refine((c) => !(c.deployWorkflow && c.deployStatus), { message: "name a deploy workflow or a deploy status, not both", path: ["deployStatus"] }),
  dispatch: z
    .object({
      maxAgents: z.number().int().min(1).max(20).default(3),
      /** How often, in seconds, the dispatcher looks for ready issues: 15 s to 10 min. */
      intervalSec: z.number().int().min(15).max(600).default(60),
      /** New starts are held while the share of the CPU in use over the last minute, 0 to 1, is above this; 1 never holds. */
      maxCpuBusy: z.number().gt(0).max(1).default(MACHINE_LIMITS.maxCpuBusy),
      /** New starts are held while the 1-minute load average per core is above this, where the CPU's share cannot be read. */
      maxLoadPerCore: z.number().positive().default(MACHINE_LIMITS.maxLoadPerCore),
      /** New starts are held while free memory, as a share of the total, is below this. */
      minFreeMemory: z.number().min(0).max(1).default(MACHINE_LIMITS.minFreeMemory),
      /** How many workers a session's test runners may use at once (`workerEnv`): unset = the machine's working cores shared by its cap of agents, 0 = no limit set. */
      testWorkers: z.number().int().min(0).max(64).nullable().default(null),
      /** How many days a finished run's folder in `.shogun/runs/` is kept; the daily sweep removes older ones. Its row in the database stays. */
      keepRunsDays: z.number().int().min(1).max(3650).default(30),
      /** How many issues the pull keeps queued (to build or to plan) ahead of the builders; twice the cap when unset. */
      pull: z.number().int().min(1).max(50).nullable().default(null),
      /** Serial lanes: pull requests touching one of a lane's paths merge one at a time, and an issue whose plan names the lane (`lane: db`) waits while another holds it. */
      lanes: z
        .array(z.strictObject({ name: z.string().trim().min(1).max(40).regex(/^[a-z0-9][a-z0-9-]*$/i, "a lane's name is letters, digits and dashes"), paths: z.array(z.string().trim().min(1).max(200)).min(1).max(50) }))
        .max(20)
        .default([]),
      /** Builders kept apart (`src/core/areas.ts`): a ready issue in an area a live builder is in lets other ready work start first, for `maxWaitMinutes` at most. `on: false` turns it off. */
      apart: z.strictObject({ on: z.boolean().default(true), maxWaitMinutes: z.number().int().min(1).max(1440).default(APART_MAX_MINUTES) }).prefault({}),
    })
    .prefault({}),
  roles: z
    .object({
      /** Whether a reviewer reads each green pull request before it is handed to the owner. */
      review: z.boolean().default(true),
      /** Whether a ci-fixer takes a handed-over pull request that turns red or stops merging. */
      ciFixer: z.boolean().default(true),
      /** Whether an issue carrying the plan label starts a planner. */
      plan: z.boolean().default(true),
      /** Roles turned off in this project, by name: their trigger never starts them. */
      off: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
      /** Roles that are off unless turned on (`default: off` in their file: the maintenance roles, the security and UX reviewers), turned on here by name. */
      on: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
      /** A role's model set for this project without copying its file (`src/core/role-models.ts`): `{ "triage": { "model": "…" } }`. A role file in `.shogun/roles/` naming its own model wins; this wins over the machine's. */
      overrides: z.record(z.string().trim().min(1).max(100), z.strictObject({ model: z.string().trim().min(1).max(200) })).optional(),
    })
    .prefault({}),
  review: z
    .object({
      /** How many requests for changes send a pull request back to a builder before hand-over. */
      rounds: z.number().int().min(0).max(10).default(1),
    })
    .prefault({}),
  notify: z
    .object({
      /** Whether this project's cards that block a run reach the phone. The phone itself (its topic, server, on or off) is the machine's (`home.ts`). */
      ntfy: z
        .object({
          enabled: z.boolean().default(true),
        })
        .prefault({}),
    })
    .prefault({}),
  merge: z
    .object({
      /** Whether the daemon merges a reviewed, green pull request itself. Off unless the owner turns it on. */
      auto: z.boolean().default(false),
      method: z.enum(["squash", "merge", "rebase"]).default("squash"),
      /**
       * Agents' setup a pull request may change and still merge on its own: path patterns as in
       * `dispatch.lanes` (`*` within a segment, `**` across), say `[".claude/learnings/**", ".claude/rules/**"]`.
       * Empty keeps every setup change for the owner. A floor stays held whatever matches:
       * `shogun.config.json`, `.shogun/`, `.github/workflows/`, `.claude/settings*.json`,
       * `.claude/commands/`, `.claude/agents/`, `.claude/hooks/`, `.codex/*.toml` and any hook script.
       */
      allowSetup: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
      /**
       * Whether auto-merge waits while the project's last release went live and a check after it failed (a
       * smoke job after the deploy job): pull requests keep their place in the merge line until a later deploy
       * passes or the owner answers the failed deploy's card. Acts only where `merge.auto` is on and the
       * deploys are followed (`codeHost.deployWorkflow`); on unless turned off.
       */
      holdOnFailedDeploy: z.boolean().default(true),
      /**
       * The merge train (`src/core/train.ts`), off by default and only where auto-merge is on: reviewed
       * pull requests are merged together on a branch of the daemon's own (`shogun/train-<n>`), the
       * full checks run once on its pull request, and a green train merges them all in one merge.
       * `max`: the most one train carries; `waitMinutes`: how long a train that is not full waits for
       * more; `slow`: the checks the train owns, by name (`*` for any run of characters), which a
       * pull request neither waits for nor is red on; `reruns`: how often a red train's failed checks
       * are run again before it is split in two.
       */
      train: z
        .object({
          on: z.boolean().default(false),
          max: z.number().int().min(1).max(20).default(5),
          waitMinutes: z.number().min(0).max(120).default(3),
          slow: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
          reruns: z.number().int().min(0).max(3).default(1),
        })
        .prefault({}),
    })
    .prefault({}),
  /** The tier table (`src/core/tiers.ts`): with one, an issue's tier picks each run's model and effort; without, `agent.model` does. */
  tiers: Tiers.nullable().default(null),
});

export type Config = z.infer<typeof ConfigSchema>;

/** How the project follows its deploys: a workflow's runs or a commit status on the base branch; null when it does not. */
export function deploySource(config: Config): { kind: "workflow" | "status"; name: string } | null {
  if (config.codeHost.deployWorkflow) return { kind: "workflow", name: config.codeHost.deployWorkflow };
  if (config.codeHost.deployStatus) return { kind: "status", name: config.codeHost.deployStatus };
  return null;
}

/** The switches the built-in roles had before every role could be turned off by name. */
export const ROLE_SWITCHES = { reviewer: "review", planner: "plan", "ci-fixer": "ciFixer" } as const;

/**
 * Every role the project turned off, by name: those in `roles.off`, the built-in ones whose own
 * switch is off, and, given the roles, those off by default (`default: off`) the project did not turn on (`roles.on`).
 */
export function rolesOff(config: Config, roles: Array<{ name: string; defaultOff: boolean }> = []): string[] {
  return [
    ...config.roles.off,
    ...Object.entries(ROLE_SWITCHES).filter(([, key]) => !config.roles[key]).map(([name]) => name),
    ...roles.filter((r) => r.defaultOff && !config.roles.on.includes(r.name)).map((r) => r.name),
  ];
}

/** The config patch that turns a role on or off in this project, whichever way the role is switched: its own switch, `roles.on` for one that ships off, else `roles.off`. */
export function roleSwitchPatch(config: Config, role: { name: string; defaultOff: boolean }, on: boolean): Record<string, unknown> {
  const key = ROLE_SWITCHES[role.name as keyof typeof ROLE_SWITCHES];
  const offList = on ? config.roles.off.filter((n) => n !== role.name) : [...new Set([...config.roles.off, role.name])];
  if (key) return { roles: { [key]: on, off: config.roles.off.filter((n) => n !== role.name) } };
  if (role.defaultOff) return { roles: { on: on ? [...new Set([...config.roles.on, role.name])] : config.roles.on.filter((n) => n !== role.name), off: config.roles.off.filter((n) => n !== role.name) } };
  return { roles: { off: offList } };
}

export function loadConfig(repo: string): { config: Config; exists: boolean } {
  const file = repoPaths(repo).config;
  if (!existsSync(file)) return { config: ConfigSchema.parse({}), exists: false };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`shogun.config.json is not valid JSON: ${(e as Error).message}`);
  }
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`shogun.config.json: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return { config: parsed.data, exists: true };
}

export function saveConfig(repo: string, config: Config): void {
  writeFileSync(repoPaths(repo).config, `${JSON.stringify(config, null, 2)}\n`);
}

/** `.shogun/` holds local state; only the roles in it are meant to be committed. */
export function ensureDataDir(repo: string): void {
  const p = repoPaths(repo);
  mkdirSync(p.data, { recursive: true });
  if (!existsSync(p.gitignore)) writeFileSync(p.gitignore, "*\n!.gitignore\n!roles/\n!roles/**\n");
}
