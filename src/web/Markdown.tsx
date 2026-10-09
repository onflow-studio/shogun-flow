import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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

/** An inline's words without their marks, for a stacked cell's label. */
export function plain(xs: Inline[]): string {
  return xs.map((x) => (x.t === "text" || x.t === "code" ? x.text : plain(x.children))).join("");
}

/**
 * A table's box: it scrolls sideways when the table is wider, with a fade on the edge that hides
 * more. Below 360px of room the CSS stacks each row as label: value lines instead.
 */
function TableBox({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState<string | undefined>(undefined);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setFade(left && right ? "both" : left ? "left" : right ? "right" : undefined);
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", measure);
      ro?.disconnect();
    };
  }, []);
  return (
    <div ref={box} className="md-table" data-fade={fade}>
      {children}
    </div>
  );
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
        <TableBox key={i}>
          <table>
            <thead>
              <tr>{b.head.map((h, k) => <th key={k} style={{ textAlign: b.align[k] ?? undefined }}>{inlines(h)}</th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>{r.map((c, j) => <td key={j} data-label={plain(b.head[j] ?? [])} style={{ textAlign: b.align[j] ?? undefined }}>{inlines(c)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      );
    case "quote":
      return <blockquote key={i}>{b.children.map(block)}</blockquote>;
    case "hr":
      return <hr key={i} />;
  }
}

/** A message in markdown, rendered as React elements: no HTML from the text is ever parsed. */
export const Markdown = memo(function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(text).map(block), [text]);
  return <div className={`md verbatim ${className}`}>{blocks}</div>;
});
