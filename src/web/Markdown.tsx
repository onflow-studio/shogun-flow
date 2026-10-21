import { Fragment, memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { IssueRef, refOfCode, withRefs } from "./IssueHover.tsx";
import { type Block, type Inline, parseMarkdown } from "./markdown.ts";

/**
 * The project the text is about, for its references: Linear keys are hoverable anywhere, `#123` and `PR #123` only
 * where the project is known. Set while one message renders (rendering is synchronous), never across messages.
 */
let refProject: string | null = null;

function inlines(xs: Inline[], refs = true): ReactNode[] {
  return xs.map((x, i) => {
    switch (x.t) {
      case "text":
        return refs ? <Fragment key={i}>{withRefs(x.text, refProject)}</Fragment> : x.text;
      case "code": {
        const ref = refs ? refOfCode(x.text, refProject) : null;
        return ref ? <IssueRef key={i} project={ref.project} issue={ref.issue} pr={ref.pr} label={<code>{x.text}</code>} /> : <code key={i}>{x.text}</code>;
      }
      case "strong":
        return <strong key={i}>{inlines(x.children, refs)}</strong>;
      case "em":
        return <em key={i}>{inlines(x.children, refs)}</em>;
      case "link":
        return (
          <a key={i} href={x.href} target="_blank" rel="noopener noreferrer">
            {inlines(x.children, false)}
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

/**
 * A message in markdown, rendered as React elements: no HTML from the text is ever parsed. Issue references in it are
 * hoverable (`IssueHover.tsx`): Linear keys anywhere, `#123` and `PR #123` when `project` names the project it is about.
 */
export const Markdown = memo(function Markdown({ text, className = "", project = null }: { text: string; className?: string; project?: string | null }) {
  const blocks = useMemo(() => {
    refProject = project;
    try {
      return parseMarkdown(text).map(block);
    } finally {
      refProject = null;
    }
  }, [text, project]);
  return <div className={`md verbatim ${className}`}>{blocks}</div>;
});
