// A role is a markdown file: frontmatter (name, title, description, model, agent) and the prompt a
// session starts with. The built-in ones ship in the package; a file of the same name in the
// repository's `.shogun/roles/` replaces one, and any other file there adds a role.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Role {
  name: string;
  title: string;
  description: string;
  model: string | null;
  /** The agent the role runs on; null = the one in the configuration. */
  agent: string | null;
  prompt: string;
  /** Hash of the file's content: a changed prompt is a new version. */
  version: string;
  source: "built-in" | "repository";
}

export function parseRole(file: string, text: string, source: Role["source"]): Role {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  for (const line of (m?.[1] ?? "").split("\n")) {
    const kv = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (kv) meta[kv[1]!] = kv[2]!.trim().replace(/^["']|["']$/g, "");
  }
  const name = meta.name || file.replace(/\.md$/, "");
  return {
    name,
    title: meta.title || name,
    description: meta.description || "",
    model: meta.model || null,
    agent: meta.agent || null,
    prompt: (m ? m[2]! : text).trim(),
    version: createHash("sha256").update(text).digest("hex").slice(0, 8),
    source,
  };
}

export function loadRoles(builtInDir: string, repoDir: string): Role[] {
  const roles = new Map<string, Role>();
  for (const [dir, source] of [
    [builtInDir, "built-in"],
    [repoDir, "repository"],
  ] as const) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
      const role = parseRole(f, readFileSync(join(dir, f), "utf8"), source);
      roles.set(role.name, role);
    }
  }
  return [...roles.values()];
}

/** Fills `{{name}}` placeholders; an unknown one is left as written. */
export function fillPrompt(prompt: string, vars: Record<string, string | number>): string {
  return prompt.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole));
}
