import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, safeHref } from "../src/web/markdown.ts";
import { Markdown } from "../src/web/Markdown.tsx";

const REPLY = `Here is the team after the change:

| role | on | model |
| --- | :---: | ---: |
| \`builder\` | build | sonnet |
| security-reviewer | after-build | opus |

What I did:

- wrote \`.shogun/roles/security-reviewer.md\`
- set **maxAgents** to 3
- left the files uncommitted

1. review it
2. commit it

See [the docs](https://example.com/docs).`;

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("HR's replies in markdown", () => {
  it("reads a table, a list and inline code", () => {
    const blocks = parseMarkdown(REPLY);
    expect(blocks.map((b) => b.t)).toEqual(["p", "table", "p", "list", "list", "p"]);
    const table = blocks[1];
    if (table?.t !== "table") throw new Error("no table");
    expect(table.align).toEqual([null, "center", "right"]);
    expect(table.head).toEqual([[{ t: "text", text: "role" }], [{ t: "text", text: "on" }], [{ t: "text", text: "model" }]]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]?.[0]).toEqual([{ t: "code", text: "builder" }]);
    const list = blocks[3];
    if (list?.t !== "list") throw new Error("no list");
    expect(list.ordered).toBe(false);
    expect(list.items[0]).toEqual([{ t: "text", text: "wrote " }, { t: "code", text: ".shogun/roles/security-reviewer.md" }]);
    expect(list.items[1]).toEqual([{ t: "text", text: "set " }, { t: "strong", children: [{ t: "text", text: "maxAgents" }] }, { t: "text", text: " to 3" }]);
    expect(blocks[4]).toMatchObject({ t: "list", ordered: true, start: 1 });
  });

  it("renders them as a table, lists and code, the table in a pane that scrolls sideways", () => {
    const out = html(REPLY);
    expect(out).toContain('<div class="md-table"><table><thead><tr><th>role</th>');
    expect(out).toContain('<td data-label="role"><code>builder</code></td>');
    expect(out).toContain("<ul><li>wrote <code>.shogun/roles/security-reviewer.md</code></li>");
    expect(out).toContain("<strong>maxAgents</strong>");
    expect(out).toContain('<ol start="1"><li>review it</li>');
    expect(out).not.toContain("| ---");
  });

  it("labels every cell with its column, so a narrow panel can stack a row as label: value lines", () => {
    const out = html("| role | **when** it runs | agent | model |\n| --- | --- | --- | --- |\n| reviewer | after-build | claude | opus |");
    expect(out).toContain('<td data-label="role">reviewer</td>');
    expect(out).toContain('<td data-label="when it runs">after-build</td>');
    expect(out).toContain('<td data-label="model">opus</td>');
  });

  it("opens links in a new tab, and only http, https and mailto ones", () => {
    expect(html("[the docs](https://example.com/docs)")).toContain('<a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">the docs</a>');
    expect(html("[click](javascript:alert(1))")).not.toContain("<a");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("mailto:alex@example.com")).toBe("mailto:alex@example.com");
    expect(parseInline("see https://example.com/a.")).toEqual([{ t: "text", text: "see " }, { t: "link", href: "https://example.com/a", children: [{ t: "text", text: "https://example.com/a" }] }, { t: "text", text: "." }]);
  });

  it("shows raw HTML as text", () => {
    const out = html('<script>alert("hi")</script> and <b>bold</b>');
    expect(out).not.toContain("<script>");
    expect(out).not.toContain("<b>");
    expect(out).toContain("&lt;script&gt;alert(&quot;hi&quot;)&lt;/script&gt; and &lt;b&gt;bold&lt;/b&gt;");
    expect(html("```\n<script>x</script>\n```")).toContain("<pre><code>&lt;script&gt;x&lt;/script&gt;</code></pre>");
  });

  it("leaves snake_case and lone marks alone", () => {
    expect(parseInline("set max_agents to 2 * 3")).toEqual([{ t: "text", text: "set max_agents to 2 * 3" }]);
    expect(parseInline("*on* and _off_")).toEqual([{ t: "em", children: [{ t: "text", text: "on" }] }, { t: "text", text: " and " }, { t: "em", children: [{ t: "text", text: "off" }] }]);
  });
});
