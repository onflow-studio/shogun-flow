// A role's model set without copying its file (pure). Four places may name it, the nearest wins:
// the repository's own role file (`.shogun/roles/<name>.md` with a `model:` line), the project's
// config (`roles.overrides` in `shogun.config.json`), the machine's (`roles` in
// `~/.shogun/config.json`, for every project), then the built-in role file. No default changes:
// with nothing set a role runs the model its file names.
import type { Role } from "./roles.ts";

/** Where a role's model was set. */
export type ModelFrom = "role file" | "project config" | "machine config" | "built-in role file";

/** A role's settings by its name, as both configs write them: `{ "triage": { "model": "…" } }`. */
export type RoleSettings = Record<string, { model?: string | undefined } | undefined>;

export interface ModelSets {
  project?: RoleSettings | undefined;
  machine?: RoleSettings | undefined;
}

const named = (set: RoleSettings | undefined, role: string): string | null => set?.[role]?.model?.trim() || null;

/** The model a role runs and where it was set; `from` null when nothing names one (the configuration's `agent.model`, else the agent's own, decides). */
export function modelOf(role: Pick<Role, "name" | "model" | "source">, sets: ModelSets): { model: string | null; from: ModelFrom | null } {
  if (role.source === "repository" && role.model) return { model: role.model, from: "role file" };
  const project = named(sets.project, role.name);
  if (project) return { model: project, from: "project config" };
  const machine = named(sets.machine, role.name);
  if (machine) return { model: machine, from: "machine config" };
  return { model: role.model, from: role.model ? "built-in role file" : null };
}

/** The roles with each one's model as the configs set it (`Role.model`, `Role.modelFrom`). */
export function withModels(roles: Role[], sets: ModelSets): Role[] {
  for (const role of roles) {
    const { model, from } = modelOf(role, sets);
    role.model = model;
    role.modelFrom = from;
  }
  return roles;
}

/** Where the model comes from, for the role's page: `set for every project in ~/.shogun/config.json (roles.triage.model)`. */
export function modelFromWords(role: Pick<Role, "name" | "modelFrom">): string | null {
  switch (role.modelFrom) {
    case "role file":
      return "this repository's role file";
    case "project config":
      return `shogun.config.json (roles.overrides.${role.name}.model)`;
    case "machine config":
      return `~/.shogun/config.json (roles.${role.name}.model), for every project`;
    case "built-in role file":
      return "the built-in role file";
    default:
      return null;
  }
}

/** The names both configs set a model for that no role carries: a typo, said by `doctor`. */
export function unknownRoles(roles: Pick<Role, "name">[], sets: ModelSets): string[] {
  const known = new Set(roles.map((r) => r.name));
  return [...new Set([...Object.keys(sets.project ?? {}), ...Object.keys(sets.machine ?? {})])].filter((n) => !known.has(n)).sort();
}

/** `doctor`'s line: each role whose model a config sets, and where; a warning for a name no role has, or a setting a repository role file's own `model:` hides. */
export function roleModelsCheck(roles: Pick<Role, "name" | "model" | "modelFrom">[], sets: ModelSets): { name: string; ok: boolean; warn?: boolean; detail: string; fix?: string } {
  const name = "role models";
  const set = roles.filter((r) => r.modelFrom === "project config" || r.modelFrom === "machine config").map((r) => `${r.name}: ${r.model} (${r.modelFrom})`);
  const hidden = roles.filter((r) => r.modelFrom === "role file" && (named(sets.project, r.name) || named(sets.machine, r.name))).map((r) => r.name);
  const unknown = unknownRoles(roles, sets);
  const detail = set.length ? set.join(" · ") : "none set in a config: each role runs the model its file names";
  if (unknown.length) return { name, ok: true, warn: true, detail: `${detail} · no role is named ${unknown.join(", ")}`, fix: "check the names under roles in ~/.shogun/config.json and roles.overrides in shogun.config.json" };
  if (hidden.length) return { name, ok: true, warn: true, detail: `${detail} · ${hidden.join(", ")}: the repository's role file names its own model, which wins`, fix: "remove the model: line from the file in .shogun/roles/ to use the config's" };
  return { name, ok: true, detail };
}
