// The example roles the package ships (`examples/roles/*.md`): roles that belong to one product, not
// to the package (a watch over production, a tester after each deploy, a release-notes writer). The
// owner copies one into the repository's `.shogun/roles/` and fills in its setup section; from then
// on it is the repository's own role, loaded and listed like any other.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRole, triggerText, type Role } from "./core/roles.ts";

/** One example as the board and the terminal list it. */
export interface ExampleRole {
  name: string;
  title: string;
  description: string;
  /** Its trigger as the file writes it. */
  when: string;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The examples in `dir`, by name. */
export function listExamples(dir: string): ExampleRole[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => parseRole(f, readFileSync(join(dir, f), "utf8"), "repository"))
    .map((r: Role) => ({ name: r.name, title: r.title, description: r.description, when: triggerText(r.trigger) }));
}

/**
 * Copies the example into the repository's roles folder, as `<name>.md`. Refused when there is no such
 * example, or the repository already has a role file of that name (the owner's own is never
 * overwritten). Returns the file written.
 */
export function addExample(dir: string, name: string, rolesDir: string): string {
  if (!NAME.test(name)) throw new Error(`"${name.slice(0, 64)}" is not a role name: lowercase letters, digits and dashes`);
  const from = join(dir, `${name}.md`);
  if (!existsSync(from)) {
    const known = listExamples(dir).map((e) => e.name);
    throw new Error(`there is no example role ${name}${known.length ? `: the examples are ${known.join(", ")}` : ""}`);
  }
  const to = join(rolesDir, `${name}.md`);
  if (existsSync(to)) throw new Error(`.shogun/roles/${name}.md exists already: edit it, or remove it first`);
  mkdirSync(rolesDir, { recursive: true });
  copyFileSync(from, to);
  return to;
}
