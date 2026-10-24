// Secrets: API keys and the like, set on the board or exported in the shell. The store is
// `secrets.json` in the home (`~/.shogun/`), readable by its owner only, and never in a
// repository or in `shogun.config.json`. What uses a secret asks `get`: an exported variable
// first, so nothing changes for whoever exports it, then the store. Values never leave this
// module but through `get`: the board sees where a secret comes from and its last 4 characters.
// A project's own secrets, the ones its owner grants to a blocked run (`src/grants.ts`), are in the
// same file under `<project>:<NAME>`; `getFor` reads them alone, never the environment.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { homeDir, homePaths } from "./home.ts";

/** Every secret shogun-flow knows, with what it is for. */
export const SECRETS = [
  { name: "LINEAR_API_KEY", what: "Linear's personal API key, for issues from Linear" },
  { name: "SHOGUN_NTFY_TOPIC", what: "the ntfy topic phone notifications go to; anyone who knows it can read them" },
  { name: "OPENAI_API_KEY", what: "OpenAI's API key, for board transcription and Codex when it runs on an API key rather than a login" },
  { name: "ELEVENLABS_API_KEY", what: "ElevenLabs' API key, for Jarvis's voice: restricted to ElevenAgents write" },
] as const;

export type SecretName = (typeof SECRETS)[number]["name"];

export const SECRET_NAMES = SECRETS.map((s) => s.name) as SecretName[];

export function isSecretName(name: string): name is SecretName {
  return (SECRET_NAMES as string[]).includes(name);
}

/** Where a secret comes from, as the board shows it. Never its value. */
export interface SecretView {
  name: SecretName;
  what: string;
  source: "env" | "board" | null;
  /** The last 4 characters of a secret set on the board; none for a short one, which they would give away. */
  last4: string | null;
  /** Why the store could not be read. */
  error: string | null;
}

/** What a secret's user needs: its value, or undefined. */
export interface Secrets {
  get(name: SecretName): string | undefined;
}

/** Refuses a file anyone but its owner may read or write. */
function readStore(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const mode = statSync(file).mode & 0o777;
  if (mode & 0o077) throw new Error(`${file} can be read by others (mode ${mode.toString(8)}): run chmod 600 ${file}, then retry`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file} is not valid JSON: fix it or remove it, then set the secrets again`);
  }
  const out: Record<string, string> = {};
  if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw)) if (typeof v === "string" && v) out[k] = v;
  return out;
}

/** A project's own secret's name: an environment variable's. */
const PROJECT_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Where a project's own secret is kept in the store: `acme/widgets:STRIPE_API_KEY`. */
const projectKey = (project: string, name: string) => `${project}:${name}`;

export class SecretStore implements Secrets {
  constructor(
    readonly file: string,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  /** The environment first, then the store. A store that is refused throws, unless the environment has it. */
  get(name: SecretName): string | undefined {
    const fromEnv = this.env[name]?.trim();
    if (fromEnv) return fromEnv;
    return readStore(this.file)[name];
  }

  /** Sets a secret in the store, or clears it with null. The file is written with mode 600, then renamed into place. */
  set(name: SecretName, value: string | null): void {
    this.write(name, value);
  }

  /** A project's own secret (`<project>:<NAME>`): its entry in the store, never the environment nor a machine-wide one. A store that is refused throws. */
  getFor(project: string, name: string): string | undefined {
    return readStore(this.file)[projectKey(project, name)];
  }

  /** Sets a project's own secret, or clears it with null. */
  setFor(project: string, name: string, value: string | null): void {
    this.write(projectKey(project, name), value);
  }

  /** The names a project keeps its own secrets under, in the store's order. A store that is refused throws. */
  keptFor(project: string): string[] {
    const prefix = `${project}:`;
    return Object.keys(readStore(this.file)).flatMap((key) => (key.startsWith(prefix) && PROJECT_NAME.test(key.slice(prefix.length)) ? [key.slice(prefix.length)] : []));
  }

  private write(key: string, value: string | null): void {
    const store = readStore(this.file);
    if (value === null) delete store[key];
    else store[key] = value;
    const dir = dirname(this.file);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    // The umask can take bits away from the mode, never add them, but a reused tmp keeps its own.
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  view(): SecretView[] {
    let store: Record<string, string> = {};
    let error: string | null = null;
    try {
      store = readStore(this.file);
    } catch (e) {
      error = (e as Error).message;
    }
    return SECRETS.map((s) => {
      if (this.env[s.name]?.trim()) return { name: s.name, what: s.what, source: "env", last4: null, error: null };
      const value = store[s.name];
      return { name: s.name, what: s.what, source: value ? "board" : null, last4: value && value.length > 8 ? value.slice(-4) : null, error };
    });
  }
}

/** The machine's store, under `$SHOGUN_HOME` when it is set. */
export function secretStore(env: Record<string, string | undefined> = process.env, home = homeDir(env as NodeJS.ProcessEnv)): SecretStore {
  return new SecretStore(homePaths(home).secrets, env);
}
