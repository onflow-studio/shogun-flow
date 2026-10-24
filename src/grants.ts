// The machine's side of a grant (`Grants` in `src/core/types.ts`): which names a project's owner may
// grant to a blocked run, whether the project keeps a value for one, and the command a launch script
// reads the values from (`bin/shogun-grant.mjs`). The values are the project's own entries in the
// secret store (`<project>:<NAME>`), or its environment file's: shogun-flow's machine-wide secrets
// are never handed to a run, and a GitHub login (`LOGINS`) is never granted.
import { LOGINS, readEnvFile } from "../bin/shogun-env.mjs";
import { shq } from "./adapters/exec.ts";
import type { Grants } from "./core/types.ts";
import { envNameProblem, RESERVED } from "./envfile.ts";
import { GRANT_BIN } from "./paths.ts";
import type { SecretStore } from "./secrets.ts";

/** A project's grants: `envFile` is where its environment file resolves to, read at each ask, or null without one. */
export function projectGrants(store: SecretStore, project: string, envFile: () => string | null, node = shq(process.execPath)): Grants {
  // A store or a file that cannot be read keeps nothing: the card then asks for the value.
  const own = (name: string): string | undefined => {
    try {
      return store.getFor(project, name);
    } catch {
      return undefined;
    }
  };
  const fromFile = (): Map<string, string> => {
    const file = envFile();
    if (!file) return new Map();
    try {
      return new Map(Object.entries(readEnvFile(file, RESERVED).vars));
    } catch {
      return new Map();
    }
  };
  return {
    refusal: (name) => envNameProblem(name) ?? (LOGINS.includes(name) ? `${name} would give agents your GitHub login inside the sandbox: it is never granted` : null),
    kept: (name) => !!own(name) || !!fromFile().get(name),
    command: (names) => {
      const stored = names.filter((name) => !!own(name));
      return stored.length ? `${node} ${[GRANT_BIN, store.file, project, ...stored].map(shq).join(" ")}` : null;
    },
    values: (names) => {
      const file = fromFile();
      return names.flatMap((name) => {
        const value = own(name) ?? file.get(name);
        return value ? [{ name, value }] : [];
      });
    },
  };
}
