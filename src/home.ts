// The user-level home, `~/.shogun/` (or `$SHOGUN_HOME`): the one daemon (its port and pid, the
// database) and the list of repositories it serves. Each repository keeps its own
// `shogun.config.json`; `config.json` here holds only what is the machine's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { BALANCE, type Balance } from "./core/accounts.ts";

export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.SHOGUN_HOME || join(homedir(), ".shogun"));
}

export function homePaths(home = homeDir()) {
  return {
    home,
    config: join(home, "config.json"),
    db: join(home, "shogun.db"),
    /** The running daemon's port, pid and token, mode 600; no session reads it. */
    daemon: join(home, "daemon.json"),
    /** The running daemon's port alone: what a session's hook forwarder reads. */
    port: join(home, "port.json"),
    /** The daemon's token, made once, mode 600 (`token.ts`). */
    token: join(home, "token"),
    /** Secrets set on the board, mode 600 (`secrets.ts`). */
    secrets: join(home, "secrets.json"),
    /** Where an added account's login lives when the owner gave no folder: `accounts/<name>/`. */
    accounts: join(home, "accounts"),
    /** The daemon's log (`log.ts`): what each pass decided, one line each; the service's output goes there too. */
    log: join(home, "daemon.log"),
  };
}

export const HomeConfigSchema = z.object({
  /** How many agents may work at once on this machine, over every project. */
  maxAgents: z.number().int().min(1).max(50).default(3),
  /** The board's port; the next free one is taken when it is in use. */
  port: z.number().int().min(1024).max(65535).default(4700),
  /** The repositories the daemon serves, by path, in the order the board shows them. */
  projects: z.array(z.string().min(1)).default([]),
  /** Each repository's hue, by path: picked once when it is first served (`hues.ts`), never by its place in the list. */
  hues: z.record(z.string(), z.number().int().min(0)).default({}),
  /** Each repository's team, by path: the owner's grouping on the board (`teams.ts`); a repository without one is in no team. */
  teams: z.record(z.string(), z.string().min(1).max(40)).default({}),
  /**
   * The agents' accounts on this machine (`src/core/accounts.ts`): a name, the agent's kind and where the
   * login lives (a config folder for Claude Code, a home for Codex), never a token. None configured: each
   * agent runs on the owner's own login, as always. With several, a run takes the one with the most
   * headroom and moves to another when it hits its usage limit.
   */
  accounts: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "a name of letters, digits and dashes"),
        agent: z.enum(["claude", "codex"]),
        provider: z.literal("bedrock").optional(),
        aws: z.object({ profile: z.string().min(1), region: z.string().regex(/^[a-z]{2}-[a-z]+-\d$/) }).optional(),
        budget: z.object({ credit: z.number().positive(), expires: z.iso.date() }).optional(),
        configDir: z.string().min(1).optional(),
        home: z.string().min(1).optional(),
        pinned: z.boolean().optional(),
        /** Scales how many live runs the account takes at once (`balance.busyAt` × weight); 1 unless said. */
        weight: z.number().min(0.5).max(10).optional(),
      }).refine((a) => a.provider !== "bedrock" || (a.agent === "claude" && !!a.aws && !!a.budget && !a.configDir && !a.home), { message: "Bedrock needs a Claude account, AWS profile, region, credit and expiry, without a login folder" }),
    )
    .default([])
    .refine((list) => new Set(list.map((a) => a.name)).size === list.length, { message: "two accounts share a name" }),
  /**
   * The constants of the pick between accounts (`src/core/accounts.ts`, `BALANCE`): the burn one run
   * spends per hour by tier until measured, how far ahead the five-hour window is projected, from what
   * an account is full, pacing or busy, what each live run adds to the score, and what an unmeasured
   * window counts as. Left out, the defaults.
   */
  balance: z
    .object({
      burn: z.object({ low: z.number().min(0).max(100), medium: z.number().min(0).max(100), high: z.number().min(0).max(100), xhigh: z.number().min(0).max(100) }).partial().optional(),
      horizonHours: z.number().min(0.25).max(24).optional(),
      full5: z.number().min(1).max(100).optional(),
      full7: z.number().min(1).max(100).optional(),
      pacing: z.number().min(0).max(100).optional(),
      busyAt: z.number().min(1).max(50).optional(),
      livePenalty: z.number().min(0).max(100).optional(),
      unknownUsed: z.number().min(0).max(100).optional(),
    })
    .optional(),
  /**
   * Remote access over a private network (`src/remote.ts`): the daemon still listens on 127.0.0.1
   * only; a proxy the owner runs (a mesh VPN's serve, an SSH tunnel) brings requests in, and the
   * guard takes one from a host on the list with an allowed identity in the proxy's header.
   */
  remote: z
    .object({
      on: z.boolean().default(false),
      hosts: z.array(z.string().trim().min(1).max(253)).max(20).default([]),
      header: z
        .string()
        .trim()
        .regex(/^[a-z0-9-]{1,64}$/i, "a header name")
        .default("x-forwarded-user"),
      allow: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
    })
    .prefault({}),
  /** The digest (`src/digest.ts`): off by default; `at` is times of day as a role's `at` (`08:30, 18:30`), the machine's local time. */
  digest: z
    .object({
      on: z.boolean().default(false),
      at: z.string().trim().min(1).default("08:30, 18:30"),
    })
    .prefault({}),
  /**
   * The CTO (`src/core/cto.ts`): a second reader above triage, for every project on the machine. Off
   * by default. On, a card that would reach the owner is read once more and decided when it may be;
   * `digest` sends the day's decisions to the phone once a day, whether or not the full digest is on.
   */
  /** A role's model for every project on this machine (`src/core/role-models.ts`): `{ "triage": { "model": "…" } }`. A project's own role file or config wins. */
  roles: z.record(z.string().trim().min(1).max(100), z.strictObject({ model: z.string().trim().min(1).max(200) })).optional(),
  cto: z
    .object({
      on: z.boolean().default(false),
      digest: z.boolean().default(true),
    })
    .optional(),
  /** Jarvis (`src/jarvis.ts`): a voice on the board to talk about every project, through an ElevenLabs agent. Off by default; the key is a secret (`ELEVENLABS_API_KEY`), never in this file. */
  jarvis: z
    .object({
      on: z.boolean().default(false),
      /** The agent in the owner's ElevenLabs account: made by the daemon, or pasted. */
      agentId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/).optional(),
      /** What Jarvis calls the owner, on this machine only; none, it names no one. */
      name: z.string().trim().min(1).max(40).optional(),
      /** The fingerprint of the tools the agent was last given (`toolsHash`): sent again when it changes. */
      tools: z.string().max(64).optional(),
      /** Whether Jarvis speaks up in a live talk when something needs the owner (`src/jarvis-alerts.ts`); on unless false. */
      interrupt: z.boolean().optional(),
      /** Whether Radio Flow pauses while the owner talks to Jarvis on this machine (`src/music.ts`); on unless false. */
      music: z.boolean().optional(),
    })
    .prefault({}),
  /** Model for the board's speech-to-text button; the API key stays in the secret store. */
  transcribe: z.object({ model: z.string().trim().min(1).default("gpt-4o-transcribe") }).prefault({}),
  /** The phone, one for every project: off here, no project's cards reach it. The topic is a secret (`SHOGUN_NTFY_TOPIC`), never in this file. */
  phone: z
    .object({
      on: z.boolean().default(true),
      /** The ntfy server the phone subscribes on: the public one or your own. */
      server: z.url({ protocol: /^https?$/ }).default("https://ntfy.sh"),
    })
    .prefault({}),
});

/** The machine's CTO as everything reads it: off unless turned on, its daily list on unless turned off. */
export function ctoOf(home: { cto?: { on?: boolean; digest?: boolean } | undefined }): { on: boolean; digest: boolean } {
  return { on: home.cto?.on === true, digest: home.cto?.digest !== false };
}

export type HomeConfig = Omit<z.infer<typeof HomeConfigSchema>, "transcribe"> & { transcribe?: { model: string } };

/** The pick's constants as the machine sets them: `BALANCE` with what `balance` in the config overrides. */
export function balanceOf(config: Pick<HomeConfig, "balance">): Balance {
  const { burn, ...rest } = config.balance ?? {};
  const set = Object.fromEntries(Object.entries(rest).filter(([, v]) => v != null));
  return { ...BALANCE, ...set, burn: { ...BALANCE.burn, ...Object.fromEntries(Object.entries(burn ?? {}).filter(([, v]) => v != null)) } };
}

export function loadHome(home = homeDir()): HomeConfig {
  const file = homePaths(home).config;
  if (!existsSync(file)) return HomeConfigSchema.parse({});
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  const parsed = HomeConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return parsed.data;
}

export function saveHome(config: HomeConfig, home = homeDir()): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(homePaths(home).config, `${JSON.stringify(config, null, 2)}\n`);
}

/** Adds a repository to the list; false when it was there already. */
export function addProject(repo: string, home = homeDir()): boolean {
  const config = loadHome(home);
  const path = resolve(repo);
  if (config.projects.includes(path)) return false;
  config.projects.push(path);
  saveHome(config, home);
  return true;
}

/** Takes a repository off the list; false when it was not on it. */
export function removeProject(repo: string, home = homeDir()): boolean {
  const config = loadHome(home);
  const path = resolve(repo);
  if (!config.projects.includes(path)) return false;
  config.projects = config.projects.filter((p) => p !== path);
  delete config.hues[path];
  delete config.teams[path];
  saveHome(config, home);
  return true;
}

/**
 * The list with the given repositories in the given order, in the places they held between them; a repository
 * on the list but not in `order` (one that could not be served) keeps its place. Null when `order` names one
 * not on the list, or one twice.
 */
export function reorderProjects(list: string[], order: string[]): string[] | null {
  if (new Set(order).size !== order.length || order.some((r) => !list.includes(r))) return null;
  const next = [...order];
  return list.map((r) => (order.includes(r) ? next.shift()! : r));
}

/** A folder on this machine an account's login may live in, as the add form suggests it. */
export interface LoginFolder {
  /** The folder, with `~` for the home directory. */
  dir: string;
  /** The absolute path, what the form sends. */
  path: string;
  agent: "claude" | "codex";
  /** Whether a login file is there (`.credentials.json`, Codex's `auth.json`): the one fact read of the folder. */
  login: boolean;
  /** The account on the list that uses it already; null when free. */
  inUse: string | null;
}

/** Claude Code's login file in a config folder, and Codex's in its home: their presence is all the daemon ever reads of a folder. */
export const LOGIN_FILES = { claude: ".credentials.json", codex: "auth.json" } as const;

/**
 * The folders found on the machine where an agent's login may live, for the add form: `~/.claude` and `~/.codex`
 * (the owner's own, always offered), every `~/.claude-*` or `~/.codex-*` that holds a login or the agent's own
 * config (`.claude.json`, `config.toml`), and the folders under `~/.shogun/accounts/`. Nothing is read inside
 * them but whether those files exist; the view names the account that uses each one already.
 */
export function loginFolders(userHome: string, accounts: Array<{ name: string; configDir?: string; home?: string }>, fs: { list(dir: string): string[]; exists(path: string): boolean }, accountsDir = join(userHome, ".shogun", "accounts")): LoginFolder[] {
  const tilde = (path: string) => (path.startsWith(`${userHome}/`) ? `~${path.slice(userHome.length)}` : path);
  const using = (path: string) => accounts.find((a) => (a.configDir ?? a.home) === path)?.name ?? null;
  const one = (path: string, agent: "claude" | "codex"): LoginFolder => ({ dir: tilde(path), path, agent, login: fs.exists(join(path, LOGIN_FILES[agent])), inUse: using(path) });
  const out: LoginFolder[] = [];
  const names = fs.list(userHome).sort();
  for (const agent of ["claude", "codex"] as const) {
    const own = join(userHome, `.${agent}`);
    if (fs.exists(own)) out.push(one(own, agent));
    const config = agent === "claude" ? ".claude.json" : "config.toml";
    for (const name of names.filter((n) => n.startsWith(`.${agent}-`))) {
      const path = join(userHome, name);
      const folder = one(path, agent);
      if (folder.login || fs.exists(join(path, config))) out.push(folder);
    }
  }
  if (fs.exists(accountsDir)) {
    for (const name of fs.list(accountsDir).sort()) {
      const path = join(accountsDir, name);
      const agent = fs.exists(join(path, LOGIN_FILES.codex)) || fs.exists(join(path, "config.toml")) ? "codex" : "claude";
      out.push(one(path, agent));
    }
  }
  return out;
}

/** A daemon file's port, pid and token (an older daemon's file has none), when its process is alive. */
export function aliveDaemon(file: string): { port: number; pid: number; token?: string } | null {
  if (!existsSync(file)) return null;
  try {
    const d = JSON.parse(readFileSync(file, "utf8")) as { port: number; pid: number; token?: string };
    process.kill(d.pid, 0);
    return d;
  } catch {
    return null;
  }
}
