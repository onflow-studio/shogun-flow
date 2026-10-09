// `shogun.config.json`, committed in the repository so a team shares one setup. Every field has
// a default except how agents may act: that one is asked, never assumed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { AGENT_KINDS } from "./adapters/agents.ts";
import { MACHINE_LIMITS } from "./core/dispatcher.ts";
import { repoPaths } from "./paths.ts";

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
      /** Whether a run's start and end are also written as comments on the issue. */
      comment: z.boolean().default(true),
      /** An issue carrying any of these never starts, to be built or planned: `blocked`, `on hold`. */
      skipLabels: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
      /** Linear: the key of the team work comes from (`ENG`). */
      team: z.string().min(1).optional(),
      /** Linear: the workflow state that means ready, instead of the ready label. */
      readyState: z.string().min(1).optional(),
      /** Linear: the state a claimed issue moves to; "In Progress" when unset. */
      workingState: z.string().min(1).optional(),
      /** Linear: the state an issue moves to when its pull request is handed over; "In Review" when unset. */
      reviewState: z.string().min(1).optional(),
    })
    .prefault({})
    .refine((t) => t.kind !== "linear" || !!t.team, { message: "a Linear tracker needs tracker.team, the team's key", path: ["team"] }),
  agent: z
    .object({
      /** The agent every role runs on, unless its frontmatter names another. */
      kind: z.enum(AGENT_KINDS).default("claude"),
      model: z.string().nullable().default(null),
      /** "auto": prompts off behind the guard. "ask": every permission request becomes a card. */
      permissions: z.enum(["auto", "ask"]).optional(),
      /** A dotenv file, outside the repository, whose variables every session of this project starts with; `~` is the home directory. */
      envFile: z.string().trim().min(1).nullable().default(null),
      /** Hosts a session's shell commands may reach beyond GitHub and the package registries (`api.example.com`, `*.example.com`); never this machine. */
      hosts: z.array(z.string().trim().min(1).max(253)).max(100).default([]),
    })
    .prefault({}),
  workspace: z
    .object({
      kind: z.literal("worktree").default("worktree"),
      /** The branch runs start from and open pull requests against; unset = the repository's default. */
      baseBranch: z.string().trim().min(1).max(200).nullable().default(null),
    })
    .prefault({}),
  dispatch: z
    .object({
      maxAgents: z.number().int().min(1).max(20).default(3),
      /** How often, in seconds, the dispatcher looks for ready issues: 15 s to 10 min. */
      intervalSec: z.number().int().min(15).max(600).default(60),
      /** New starts are held while the 1-minute load average per core is above this. */
      maxLoadPerCore: z.number().positive().default(MACHINE_LIMITS.maxLoadPerCore),
      /** New starts are held while free memory, as a share of the total, is below this. */
      minFreeMemory: z.number().min(0).max(1).default(MACHINE_LIMITS.minFreeMemory),
      /** How many days a finished run's folder in `.shogun/runs/` is kept; the daily sweep removes older ones. Its row in the database stays. */
      keepRunsDays: z.number().int().min(1).max(3650).default(30),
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
    })
    .prefault({}),
  notify: z
    .object({
      /** Phone notifications for cards that block a run. The topic is a secret: it comes from SHOGUN_NTFY_TOPIC, never from this file. */
      ntfy: z
        .object({
          enabled: z.boolean().default(true),
          server: z.url({ protocol: /^https?$/ }).default("https://ntfy.sh"),
        })
        .prefault({}),
    })
    .prefault({}),
  merge: z
    .object({
      /** Whether the daemon merges a reviewed, green pull request itself. Off unless the owner turns it on. */
      auto: z.boolean().default(false),
      method: z.enum(["squash", "merge", "rebase"]).default("squash"),
    })
    .prefault({}),
});

export type Config = z.infer<typeof ConfigSchema>;

/** The switches the built-in roles had before every role could be turned off by name. */
export const ROLE_SWITCHES = { reviewer: "review", planner: "plan", "ci-fixer": "ciFixer" } as const;

/** Every role the project turned off, by name: those in `roles.off`, and the built-in ones whose own switch is off. */
export function rolesOff(config: Config): string[] {
  return [...config.roles.off, ...Object.entries(ROLE_SWITCHES).filter(([, key]) => !config.roles[key]).map(([name]) => name)];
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
