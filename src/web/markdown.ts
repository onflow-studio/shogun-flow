/**
 * A small markdown reader for HR's replies: paragraphs, headings, lists, tables, fenced code,
 * quotes and rules; inline code, bold, italics and links. It returns a tree of plain strings, never
 * HTML, so the board renders every character of a message as text and nothing in it runs.
 */

export type Inline =
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "strong"; children: Inline[] }
  | { t: "em"; children: Inline[] }
  | { t: "link"; href: string; children: Inline[] };

export type Align = "left" | "center" | "right" | null;

export type Block =
  | { t: "p"; children: Inline[] }
  | { t: "heading"; level: number; children: Inline[] }
  | { t: "code"; lang: string; text: string }
  | { t: "list"; ordered: boolean; start: number; items: Inline[][] }
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "quote"; children: Block[] }
  | { t: "hr" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^\s{0,3}([-*+]|(\d{1,9})[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A link's address, if it is one the board may open: http, https or mailto. */
export function safeHref(href: string): string | null {
  const h = href.trim();
  return /^(https?:\/\/|mailto:)/i.test(h) ? h : null;
}

function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = "";
  let tick = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === "\\" && s.charAt(i + 1) === "|") {
      cur += "|";
      i++;
    } else if (c === "`") {
      tick = !tick;
      cur += c;
    } else if (c === "|" && !tick) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function alignOf(cell: string): Align {
  const c = cell.trim();
  const l = c.startsWith(":");
  const r = c.endsWith(":");
  return l && r ? "center" : r ? "right" : l ? "left" : null;
}

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || ITEM.test(line) || QUOTE.test(line) || (line.includes("|") && next !== undefined && DIVIDER.test(next) && next.includes("-"));
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const line_ = (k: number) => lines[k] ?? "";
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = line_(i);
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1] ?? "```";
      const body: string[] = [];
      i++;
      while (i < lines.length && !line_(i).trim().startsWith(mark)) body.push(line_(i++));
      i++;
      blocks.push({ t: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ t: "heading", level: (heading[1] ?? "#").length, children: parseInline(heading[2] ?? "") });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && DIVIDER.test(line_(i + 1)) && line_(i + 1).includes("-")) {
      const head = cells(line);
      const align = cells(line_(i + 1)).map(alignOf);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && line_(i).trim() && line_(i).includes("|")) {
        const row = cells(line_(i++));
        rows.push(head.map((_, k) => parseInline(row[k] ?? "")));
      }
      blocks.push({ t: "table", align: head.map((_, k) => align[k] ?? null), head: head.map((h) => parseInline(h)), rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(line_(i))) body.push(QUOTE.exec(line_(i++))![1] ?? "");
      blocks.push({ t: "quote", children: parseMarkdown(body.join("\n")) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const ordered = item[2] !== undefined;
      const start = ordered ? Number(item[2]) : 1;
      const items: string[] = [];
      while (i < lines.length) {
        const m = ITEM.exec(line_(i));
        if (m && (m[2] !== undefined) === ordered) {
          items.push(m[3] ?? "");
          i++;
        } else if (line_(i).trim() && /^\s{2,}/.test(line_(i)) && items.length) {
          // a continuation or a nested item: kept on its item's line
          const nested = ITEM.exec(line_(i));
          if (nested) items.push(nested[3] ?? "");
          else items[items.length - 1] += " " + line_(i).trim();
          i++;
        } else break;
      }
      blocks.push({ t: "list", ordered, start, items: items.map((s) => parseInline(s)) });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && line_(i).trim() && (para.length === 0 || !startsBlock(line_(i), line_(i + 1)))) para.push(line_(i++));
    blocks.push({ t: "p", children: parseInline(para.join("\n")) });
  }
  return blocks;
}

function pushText(out: Inline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last?.t === "text") last.text += text;
  else out.push({ t: "text", text });
}

/** The closing run of `mark` from `from`, not right after a space. */
function closing(s: string, mark: string, from: number): number {
  let j = s.indexOf(mark, from);
  while (j !== -1 && /\s/.test(s.charAt(j - 1))) j = s.indexOf(mark, j + 1);
  return j;
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s.charAt(i);
    if (c === "\\" && i + 1 < s.length && /[\\`*_[\]()#|>~-]/.test(s.charAt(i + 1))) {
      pushText(out, s.charAt(i + 1));
      i += 2;
      continue;
    }
    if (c === "`") {
      let n = 1;
      while (s.charAt(i + n) === "`") n++;
      const ticks = "`".repeat(n);
      const end = s.indexOf(ticks, i + n);
      if (end !== -1) {
        out.push({ t: "code", text: s.slice(i + n, end).replace(/^ (.+) $/, "$1") });
        i = end + n;
        continue;
      }
      pushText(out, ticks);
      i += n;
      continue;
    }
    if ((c === "*" || c === "_") && s.charAt(i + 1) === c && s.charAt(i + 2) && !/\s/.test(s.charAt(i + 2))) {
      const end = closing(s, c + c, i + 2);
      if (end !== -1) {
        out.push({ t: "strong", children: parseInline(s.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    // single `_` only at a word's edge, so snake_case stays as it is
    if ((c === "*" || (c === "_" && !/\w/.test(s.charAt(i - 1)))) && s.charAt(i + 1) && !/[\s*_]/.test(s.charAt(i + 1))) {
      let end = closing(s, c, i + 1);
      while (end !== -1 && (s.charAt(end + 1) === c || (c === "_" && /\w/.test(s.charAt(end + 1))))) end = closing(s, c, end + 2);
      if (end !== -1) {
        out.push({ t: "em", children: parseInline(s.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    if (c === "[") {
      const m = /^\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/.exec(s.slice(i));
      if (m) {
        const href = safeHref(m[2] ?? "");
        const children = parseInline(m[1] ?? "");
        if (href) out.push({ t: "link", href, children });
        else for (const ch of children) ch.t === "text" ? pushText(out, ch.text) : out.push(ch);
        i += m[0].length;
        continue;
      }
    }
    if ((c === "h" || c === "H") && !/\w/.test(s.charAt(i - 1))) {
      const m = /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*_]/i.exec(s.slice(i));
      if (m) {
        out.push({ t: "link", href: m[0], children: [{ t: "text", text: m[0] }] });
        i += m[0].length;
        continue;
      }
    }
    pushText(out, c);
    i++;
  }
  return out;
}
