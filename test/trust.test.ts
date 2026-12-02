import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BOUNDARY, LOCAL_STACK, permissionsPrompt, PROMPTS_OFF, PROMPTS_ON, SECOND_CHANGES, TRUST, TRUST_BREAKS } from "../src/trust.ts";
import { Help } from "../src/web/Help.tsx";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
/** The README and the docs as prose: no backticks, lower case, one space. */
const DOCS = ["../README.md", ...["getting-started", "how-it-works", "security", "configuration", "roles", "merging"].map((f) => `../docs/${f}.md`)];
const readme = flat(DOCS.map(read).join("\n").replace(/`/g, "").toLowerCase());

describe("one trust text", () => {
  it("the terminal's setup question says what the board says", () => {
    const cli = flat(permissionsPrompt());
    for (const text of [PROMPTS_OFF, PROMPTS_ON, TRUST, TRUST_BREAKS, BOUNDARY]) expect(cli).toContain(text);
    expect(cli).not.toMatch(/not a sandbox|without its sandbox/);
    for (const line of permissionsPrompt().split("\n")) expect(line.length, line).toBeLessThanOrEqual(80);
  });

  it("the help, Settings → Agent and so the setup page's agent step use the same words", () => {
    const html = renderToStaticMarkup(h(Help, { many: false, ready: "ready", hold: "hold", onClose: () => {} })).replace(/&#x27;/g, "'");
    for (const text of [TRUST, TRUST_BREAKS, BOUNDARY]) expect(html).toContain(text);
    const settings = read("../src/web/Settings.tsx");
    for (const used of ["text: PROMPTS_OFF", "text: PROMPTS_ON", "{TRUST}", "{TRUST_BREAKS}", "{BOUNDARY}", "{LOCAL_STACK}"]) expect(settings).toContain(used);
    // The trade beside the stack's switch, and on the setup page when the shared config turns it on.
    expect(read("../src/web/Setup.tsx")).toContain("{LOCAL_STACK}");
    expect(TRUST_BREAKS).toContain(LOCAL_STACK);
    // The setup page's agent step is Settings' agent section.
    expect(read("../src/web/Setup.tsx")).toMatch(/<Settings\b/);
  });

  it("the security docs open How agents may act with them, in two minutes", () => {
    for (const text of [PROMPTS_OFF.split(". ")[0]!, PROMPTS_ON, TRUST, TRUST_BREAKS, BOUNDARY.replace(/\.$/, "")]) expect(readme).toContain(text.toLowerCase());
    const section = read("../docs/security.md").split("### What you trust\n")[1]!.split("\n### ")[0]!;
    // Five things that break the boundary, the local stack the longest: under two minutes at an ordinary pace.
    expect(section.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(380);
    expect(read("../docs/how-it-works.md")).toContain("## How it was checked");
  });

  it("says the merge rule once each in the docs, Roles settings and the inbox", () => {
    const rule = SECOND_CHANGES.toLowerCase();
    expect(readme.split(rule)).toHaveLength(2);
    expect(read("../src/web/Settings.tsx").split("{SECOND_CHANGES}")).toHaveLength(2);
    expect(read("../src/inbox.ts").split("${SECOND_CHANGES}")).toHaveLength(2);
  });
});
