import { type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CHIPS, type ChipKind } from "./chips.ts";
import { openHelp } from "./help.ts";

/** How long a pointer rests on a chip before it explains itself, and how long it may take to reach the popover. */
export const OPEN_DELAY = 300;
const CLOSE_DELAY = 150;
const GAP = 6;
const MARGIN = 8;

type Box = { left: number; top: number; bottom: number };
type Size = { width: number; height: number };

/** Where the popover goes: under the chip, above it when there is no room below; never off the screen. */
export function placePopover(chip: Box, pop: Size, view: Size): { left: number; top: number } {
  const left = Math.max(MARGIN, Math.min(chip.left, view.width - pop.width - MARGIN));
  const below = chip.bottom + GAP;
  const above = chip.top - GAP - pop.height;
  const top = below + pop.height <= view.height - MARGIN || above < MARGIN ? below : above;
  return { left, top: Math.max(MARGIN, Math.min(top, view.height - pop.height - MARGIN)) };
}

/** The popover's words in one line, for screen readers: what it means, the facts, what's next. */
export function explainText(kind: ChipKind, facts: string[] = []): string {
  const c = CHIPS[kind];
  return [c.means, ...facts, c.next].join(" ");
}

export interface TriggerProps {
  ref: (el: HTMLElement | null) => void;
  "aria-describedby": string;
  "data-explain": ChipKind;
  onPointerEnter(e: PointerEvent): void;
  onPointerLeave(e: PointerEvent): void;
  onPointerDown(e: PointerEvent): void;
  onPointerCancel(): void;
  onClick(e: MouseEvent): void;
  onFocus(): void;
  onBlur(e: FocusEvent): void;
  onKeyDown(e: KeyboardEvent): void;
}

/**
 * A chip that explains itself: hovering it ~300 ms, focusing it or tapping it opens a small popover with what it means,
 * the facts behind this one and what happens next; leaving, blurring, Esc or a tap elsewhere close it. `props` go on the
 * trigger, `nodes` inside it (the description screen readers read, and the popover, in a portal). A tap on a link explains
 * first; a second tap follows it.
 */
export function useExplain(kind: ChipKind, facts: string[] = []): { props: TriggerProps; nodes: ReactNode; open: boolean } {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointer = useRef<string>("mouse");
  const tapping = useRef(false);
  const id = useId();
  const desc = `${id}-desc`;
  const popId = `${id}-pop`;

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const later = (fn: () => void, ms: number) => {
    clear();
    timer.current = setTimeout(fn, ms);
  };
  const show = () => (clear(), setOpen(true));
  const hide = () => (clear(), setOpen(false), setAt(null));
  useEffect(() => clear, []);

  useLayoutEffect(() => {
    if (!open || !trigger.current || !pop.current) return;
    const r = trigger.current.getBoundingClientRect();
    const p = pop.current.getBoundingClientRect();
    setAt(placePopover(r, { width: p.width, height: p.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [open]);

  // While open: Esc, a scroll, or a tap or click outside closes it.
  useEffect(() => {
    if (!open) return;
    const key = (e: globalThis.KeyboardEvent) => e.key === "Escape" && hide();
    const away = (e: Event) => {
      const t = e.target as Node | null;
      if (t && (trigger.current?.contains(t) || pop.current?.contains(t))) return;
      hide();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", away);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", hide);
    };
  }, [open]);

  const c = CHIPS[kind];
  const props: TriggerProps = {
    ref: (el) => void (trigger.current = el),
    "aria-describedby": desc,
    "data-explain": kind,
    onPointerEnter: (e) => e.pointerType !== "touch" && later(() => setOpen(true), OPEN_DELAY),
    onPointerLeave: (e) => e.pointerType !== "touch" && later(hide, CLOSE_DELAY),
    onPointerDown: (e) => {
      pointer.current = e.pointerType;
      // A tap focuses before it clicks: the click decides, so the focus it brings is let pass.
      tapping.current = e.pointerType === "touch";
    },
    onPointerCancel: () => void (tapping.current = false),
    onClick: (e) => {
      tapping.current = false;
      if (pointer.current !== "touch") return;
      // On a link or a button, or inside one, the first tap explains and the second does what it does.
      const inside = !!(e.currentTarget as HTMLElement).closest("a[href], button");
      if (open && inside) return;
      e.preventDefault();
      e.stopPropagation();
      if (open) hide();
      else show();
    },
    onFocus: () => {
      if (!tapping.current) show();
    },
    onBlur: (e) => {
      if (pop.current?.contains(e.relatedTarget as Node | null)) return;
      later(hide, CLOSE_DELAY);
    },
    onKeyDown: (e) => {
      if (e.key === "Escape" && open) {
        e.stopPropagation();
        hide();
      } else if (e.key === "Tab" && !e.shiftKey && open && pop.current) {
        // The popover sits in a portal: Tab steps into its help link before going on.
        const next = pop.current.querySelector<HTMLElement>("button");
        if (next) {
          e.preventDefault();
          next.focus();
        }
      }
    },
  };

  const nodes = (
    <>
      <span id={desc} hidden>
        {explainText(kind, facts)}
      </span>
      {open &&
        createPortal(
          <div
            ref={pop}
            id={popId}
            role="tooltip"
            className="explain"
            style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: "hidden" }}
            onPointerEnter={clear}
            onPointerLeave={(e) => e.pointerType !== "touch" && later(hide, CLOSE_DELAY)}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                hide();
                trigger.current?.focus();
              }
            }}
            onBlur={(e) => {
              if (e.relatedTarget && (pop.current?.contains(e.relatedTarget as Node) || trigger.current === e.relatedTarget)) return;
              hide();
            }}
            data-explains={kind}
          >
            <p className="text-13 text-text">{c.means}</p>
            {facts.length > 0 && (
              <ul className="mt-1.5 flex flex-col gap-0.5 text-12 text-muted">
                {facts.map((f, i) => (
                  <li key={i} className="verbatim wrap-words">
                    {f}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1.5 text-12 text-text">{c.next}</p>
            <button
              type="button"
              className="mt-1.5 text-12 text-accent hover:underline"
              onClick={() => {
                hide();
                openHelp(c.help);
              }}
            >
              how this works
            </button>
          </div>,
          document.body,
        )}
    </>
  );
  return { props, nodes, open };
}

/**
 * A chip, or any label, that explains itself in a popover (`useExplain`): focusable, so the keyboard reaches it too. Inside a
 * row that is itself a link or a button, `focusable={false}` keeps one stop per row; the row's open panel shows the same chip.
 */
export function Explain({ kind, facts, focusable = true, className, style, children, ...data }: { kind: ChipKind; facts?: string[]; focusable?: boolean; className?: string; style?: CSSProperties; children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  const { props, nodes } = useExplain(kind, facts);
  return (
    <span {...props} {...data} tabIndex={focusable ? 0 : undefined} className={`explains ${className ?? ""}`} style={style}>
      {children}
      {nodes}
    </span>
  );
}
