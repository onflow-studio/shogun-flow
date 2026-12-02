// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../src/config.ts";
import { type FilledAt, parseRole, PLACEHOLDERS, placeholdersIn, placeholderWarnings, PLACES } from "../src/core/roles.ts";
import { teamView } from "../src/team.ts";
import { RoleSetup } from "../src/web/Team.tsx";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

/** How the roles docs write where a placeholder is filled. */
function filledText(filled: readonly FilledAt[]): string {
  if (filled.length === PLACES.length + 3) return "everywhere";
  if (filled.length === PLACES.length + 1 && !filled.includes("every")) return "every place and `card`, not a schedule";
  return filled.map((f) => `\`${f}\``).join(", ");
}

describe("role placeholders", () => {
  it("the roles docs' table is the list the run manager fills", () => {
    const readme = read("../docs/roles.md");
    const rows = [...readme.matchAll(/^\| `\{\{(\w+)\}\}` \| (.*) \| (.*) \|$/gm)].map((m) => ({ name: m[1], holds: m[2], filled: m[3] }));
    expect(rows).toEqual(PLACEHOLDERS.map((p) => ({ name: p.name, holds: p.holds, filled: filledText(p.filled) })));
  });

  it("HR's prompt names every placeholder", () => {
    const line = read("../prompts/hr.md").split("\n").find((l) => l.startsWith("The prompt. It may use"))!;
    expect(placeholdersIn(line).sort()).toEqual(PLACEHOLDERS.map((p) => p.name).sort());
  });

  it("the built-in roles use only placeholders their trigger fills", () => {
    for (const name of ["builder", "reviewer", "ci-fixer", "planner", "triage", "gardener", "flaky-hunter", "dependency-updater"]) {
      const role = parseRole(`${name}.md`, read(`../roles/${name}.md`), "built-in");
      expect(placeholderWarnings(role.prompt, role.trigger), name).toEqual([]);
    }
  });

  it("no built-in role names gh issue list, view, create or comment", () => {
    for (const file of readdirSync("roles").filter((f) => f.endsWith(".md"))) {
      expect(read(`../roles/${file}`), file).not.toMatch(/gh issue (list|view|create|comment)/);
    }
  });

  it("the roles that read or file issues name shogun-issue and use only placeholders their trigger fills", () => {
    for (const name of ["gardener", "flaky-hunter", "dependency-updater", "product-manager"]) expect(read(`../roles/${name}.md`), name).toContain("shogun-issue");
    expect(read("../roles/builder.md")).toContain("shogun-issue comment {{number}}");
    for (const name of ["builder", "gardener", "flaky-hunter", "dependency-updater", "product-manager"]) {
      const role = parseRole(`${name}.md`, read(`../roles/${name}.md`), "built-in");
      expect(placeholderWarnings(role.prompt, role.trigger), name).toEqual([]);
    }
  });

  it("warns about a placeholder the trigger leaves empty, and one that does not exist", () => {
    const at = (on: string) => parseRole("x.md", `---\non: ${on}\n---\nPR {{pr}} of {{repo}} at {{url}} for {{who}}`, "repository").trigger;
    expect(placeholderWarnings("PR {{pr}} of {{repo}} at {{url}} for {{who}} {{pr}}", at("build"))).toEqual(["{{pr}} is empty at build", "{{who}} is not a placeholder: it stays as written"]);
    expect(placeholderWarnings("PR {{pr}} at {{url}}", at("after-build"))).toEqual([]);
    expect(placeholderWarnings("PR {{pr}} at {{url}}", at("every 1h"))).toEqual(["{{pr}} is empty on a schedule", "{{url}} is empty on a schedule"]);
    expect(placeholderWarnings("PR {{pr}}", null)).toEqual([]);
  });

  it("the Team page's role card carries what the prompt uses and the warnings", () => {
    const role = parseRole("builder.md", "---\nname: builder\n---\nWork on {{issue}}, then look at #{{pr}}", "repository");
    const card = teamView({ roles: [role], off: [], config: ConfigSchema.parse({}), stats: [] }).groups[0]!.roles[0]!;
    expect(card.placeholders).toEqual(["issue", "pr"]);
    expect(card.placeholderWarnings).toEqual(["{{pr}} is empty at build"]);
    const html = renderToStaticMarkup(h(RoleSetup, { role: card, project: "acme/widgets" }));
    expect(html).toContain("{{issue}} {{pr}}");
    expect(html).toContain("{{pr}} is empty at build");
  });
});
