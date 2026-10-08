import type { ReactNode } from "react";
import { type Block, type Inline, parseMarkdown } from "./markdown.ts";

function inlines(xs: Inline[]): ReactNode[] {
  return xs.map((x, i) => {
    switch (x.t) {
      case "text":
        return x.text;
      case "code":
        return <code key={i}>{x.text}</code>;
      case "strong":
        return <strong key={i}>{inlines(x.children)}</strong>;
      case "em":
        return <em key={i}>{inlines(x.children)}</em>;
      case "link":
        return (
          <a key={i} href={x.href} target="_blank" rel="noopener noreferrer">
            {inlines(x.children)}
          </a>
        );
    }
  });
}

function block(b: Block, i: number): ReactNode {
  switch (b.t) {
    case "p":
      return <p key={i}>{inlines(b.children)}</p>;
    case "heading":
      return <p key={i} className="md-heading">{inlines(b.children)}</p>;
    case "code":
      return <pre key={i}><code>{b.text}</code></pre>;
    case "list": {
      const items = b.items.map((it, k) => <li key={k}>{inlines(it)}</li>);
      return b.ordered ? <ol key={i} start={b.start}>{items}</ol> : <ul key={i}>{items}</ul>;
    }
    case "table":
      return (
        <div key={i} className="md-table">
          <table>
            <thead>
              <tr>{b.head.map((h, k) => <th key={k} style={{ textAlign: b.align[k] ?? undefined }}>{inlines(h)}</th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>{r.map((c, j) => <td key={j} style={{ textAlign: b.align[j] ?? undefined }}>{inlines(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "quote":
      return <blockquote key={i}>{b.children.map(block)}</blockquote>;
    case "hr":
      return <hr key={i} />;
  }
}

/** A message in markdown, rendered as React elements: no HTML from the text is ever parsed. */
export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  return <div className={`md verbatim ${className}`}>{parseMarkdown(text).map(block)}</div>;
}
