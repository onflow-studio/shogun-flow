import { Children, isValidElement, type ButtonHTMLAttributes, type CSSProperties, type PointerEvent, type ReactNode, useRef, useState } from "react";
import { clampWidth, nudgeWidth, type PanelBounds, readPanelWidth, writePanelWidth } from "./panels.ts";
import { type OrbState, ThinkingOrb } from "thinking-orbs";
import type { ChipKind } from "./chips.ts";
import { Explain } from "./Explain.tsx";
import { docs, type HelpSection, openHelp } from "./help.ts";
import { ago, elapsed, projectIndex, type Run, useNow } from "./api.ts";

/** Role identity is a hue, in the order roles are defined (DESIGN.md). */
export const HUES = ["#39FF9E", "#EDE95C", "#C792EA", "#A6E22E", "#F5A97F", "#FF9CC2", "#D8C8A0", "#A9B8C2"];

/** The mark: a ninja hood whose eye slit is the >_, the knot's tails flying off the side (DESIGN.md). */
export function Ninja({ className = "size-5" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" className={className}>
      <defs>
        <linearGradient id="ninja-light" x1="0" y1="0" x2="64" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--color-accent)" />
          <stop offset="1" stopColor="var(--color-info)" />
        </linearGradient>
        <mask id="ninja-slit">
          <rect width="64" height="64" fill="#fff" />
          <rect x="13" y="24.5" width="38" height="13" rx="6.5" fill="#000" />
        </mask>
      </defs>
      <g fill="url(#ninja-light)">
        <path d="M32 7 C46.5 7 55 16.5 55 30 L55 46 C55 53.5 49.5 58 42 58 L22 58 C14.5 58 9 53.5 9 46 L9 30 C9 16.5 17.5 7 32 7 Z" mask="url(#ninja-slit)" />
        <path d="M50.6 19.5 A3.4 3.4 0 1 0 57.4 19.5 A3.4 3.4 0 1 0 50.6 19.5 Z M55.5 16.8 C59.5 14.5 61.5 10.5 63.5 6 C63 11.5 60.5 16.5 57 19.8 Z M56.8 21 C60.5 22 62.5 25.5 63.5 31 C60.5 27.8 58.5 25.2 55.6 23.6 Z" />
      </g>
      <path d="M20 27.5 L25.5 31 L20 34.5" fill="none" stroke="var(--color-text)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <rect className="cursor" x="30" y="32.2" width="10" height="3.4" rx="0.6" fill="var(--color-accent)" />
    </svg>
  );
}

/** A role's (or a project's) hue, by its index in the order roles are defined. */
export function roleHue(index: number): string {
  return HUES[Math.max(0, index) % HUES.length]!;
}

/** A hue's square: it always sits beside the name it marks, so it is hidden from the accessibility tree. */
export function RoleSquare({ index }: { index: number }) {
  return <span aria-hidden="true" className="inline-block size-2 flex-none" style={{ background: roleHue(index) }} />;
}

/** A project's identity: a square in its hue before its name. */
/** A project's square in its hue and its slug, or `name` when shorter is wanted (the rail). */
export function ProjectName({ project, name = project, className = "" }: { project: string; name?: string; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-2 ${className}`}>
      <RoleSquare index={projectIndex(project)} />
      <span className="verbatim truncate">{name}</span>
    </span>
  );
}

/** The text a node reads as, children and all: a control's accessible name. */
export function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode; "aria-hidden"?: unknown }>(node)) return node.props["aria-hidden"] ? "" : Children.toArray(node.props.children).map(textOf).join("");
  return "";
}

/** A button named by its label (never by its shortcut, which is `aria-keyshortcuts`), so the accessibility tree always reads it. */
export function Button({ variant = "secondary", shortcut, children, className = "", ...rest }: { variant?: "secondary" | "primary" | "ghost" | "danger"; shortcut?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const kind = variant === "primary" ? "btn-primary" : variant === "ghost" ? "btn-ghost" : variant === "danger" ? "btn-danger" : "";
  const name = textOf(children).replace(/\s+/g, " ").trim() || undefined;
  return (
    <button type="button" className={`btn ${kind} ${className}`} aria-label={name} aria-keyshortcuts={shortcut} {...rest}>
      <span className="label">{children}</span>
      {shortcut && (
        <span className="key max-md:hidden" aria-hidden="true">
          {shortcut}
        </span>
      )}
    </button>
  );
}

export const DOT: Record<Run["status"], { color: string; ring?: boolean; label: string }> = {
  starting: { color: "var(--color-accent)", label: "starting" },
  working: { color: "var(--color-accent)", label: "working" },
  checking: { color: "var(--color-info)", label: "waiting on checks" },
  waiting: { color: "var(--color-signal)", label: "needs you" },
  idle: { color: "var(--color-warning)", label: "idle" },
  done: { color: "var(--color-dim)", ring: true, label: "done" },
  stopped: { color: "var(--color-dim)", ring: true, label: "stopped" },
  failed: { color: "var(--color-danger)", label: "failed" },
};

export function statusLabel(run: Pick<Run, "status">): string {
  return DOT[run.status].label;
}

export function StatusDot({ status }: { status: Run["status"] }) {
  const d = DOT[status];
  return <span className="dot" role="img" aria-label={d.label} title={d.label} style={d.ring ? { boxShadow: `inset 0 0 0 1px ${d.color}` } : { background: d.color }} />;
}

export function Section({ id, title, right, children }: { id?: string; title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="mb-6 scroll-mt-2">
      <div className="flex h-8 items-center justify-between border-b border-border px-page">
        <span className="label-caps">{title}</span>
        {right}
      </div>
      {children}
    </section>
  );
}

/** Whether a fold is open, kept in this browser by its name; closed until opened. */
function readFold(name: string): boolean {
  try {
    return localStorage.getItem(`shogun.fold.${name}`) === "open";
  } catch {
    return false;
  }
}

/**
 * What a surface keeps behind `more`: folded by default, opened by a click and remembered in this browser
 * by `name`. `open` forces it open (the page shows something inside it). Its label is a word, never a number.
 */
export function Fold({ name, label = "more", open: forced = false, children }: { name: string; label?: string; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(() => readFold(name));
  const shown = open || forced;
  const toggle = () => {
    const next = !shown;
    setOpen(next);
    try {
      localStorage.setItem(`shogun.fold.${name}`, next ? "open" : "closed");
    } catch {}
  };
  return (
    <section className="mt-6" data-fold={name} data-open={shown || undefined}>
      <button type="button" className="fold-row" aria-expanded={shown} aria-controls={`fold-${name}`} onClick={toggle}>
        <span className="w-4 text-center text-11 text-muted" aria-hidden="true">{shown ? "▾" : "▸"}</span>
        <span className="label-caps">{label}</span>
      </button>
      {shown && <div id={`fold-${name}`}>{children}</div>}
    </section>
  );
}

/** An agent at work, as a dotted orb (thinking-orbs): light ink, since the board is dark only. */
export function Orb({ state, size = 20, label, className = "" }: { state: OrbState; size?: 14 | 20 | 48 | 64 | 160; label?: string; className?: string }) {
  // A canvas with `role="img"`: read as its label; without one, the text beside it says the same, and it is hidden.
  // The library tunes 20 and 64 only: the empty inbox's 160 is the 64 drawn larger (its canvas holds twice the pixels),
  // the floor's 48 the 64 drawn smaller, and the header's 14 the 20 drawn smaller.
  const tuned = size === 160 || size === 48 ? 64 : size === 14 ? 20 : size;
  const drawn = tuned === size ? undefined : { width: size, height: size };
  return <ThinkingOrb state={state} size={tuned} theme="dark" aria-label={label} aria-hidden={label ? undefined : true} className={`flex-none ${className}`} style={drawn} />;
}

/** How a role thinks while it works, as an orb: each role in its own way. */
export function roleOrb(role: string): OrbState {
  return ({ reviewer: "searching", planner: "composing", "ci-fixer": "solving" } as Record<string, OrbState>)[role] ?? "working";
}

/** What a live run is doing, as an orb. Null when the run is not at work. */
export function runOrb(run: Pick<Run, "status" | "role">): OrbState | null {
  if (run.status === "starting") return "connecting";
  if (run.status === "checking") return "breathing";
  return run.status === "working" ? roleOrb(run.role) : null;
}

/** A run's status: its orb while it works, else its dot. */
export function RunMark({ run }: { run: Pick<Run, "status" | "role"> }) {
  const orb = runOrb(run);
  return orb ? <Orb state={orb} label={statusLabel(run)} /> : <StatusDot status={run.status} />;
}

/** An orb at work, a size up and glowing in its hue (`--hue`, from where it sits or `hue`). */
export function LitOrb({ state, hue, label }: { state: OrbState; hue?: string; label?: string }) {
  return (
    <span className="orb-lit" style={hue ? ({ "--hue": hue } as CSSProperties) : undefined}>
      <Orb state={state} label={label} />
    </span>
  );
}

/**
 * Anything at work, in its hue: the moving edge (left of a row, top of a pane), a soft glow, and its orb, lit,
 * before what it holds. When `orb` is null it is at rest: no edge, no glow, no orb. Under reduced motion the light holds still.
 */
export function Live({ hue, orb, label, edge = "left", className = "", style, children }: { hue: string; orb: OrbState | null; label?: string; edge?: "left" | "top"; className?: string; style?: CSSProperties; children: ReactNode }) {
  const live = orb !== null;
  const lit = live ? `flow-edge glow ${edge === "top" ? "flow-edge-top" : ""}` : "";
  return (
    <div className={`${lit} ${className}`} style={{ ...style, ["--hue" as string]: hue }} data-live={live || undefined}>
      {live && <LitOrb state={orb} label={label} />}
      {children}
    </div>
  );
}

/** A state in its hue (checks, an outcome) as a small bordered chip; a pending one has a moving border. It explains itself in a popover: `kind` in the chips' dictionary, `facts` the ones behind this one. */
export function Pill({ hue, moving, kind, facts, focusable, children }: { hue: string; moving?: boolean; kind: ChipKind; facts?: string[]; focusable?: boolean; children: ReactNode }) {
  return (
    <Explain kind={kind} facts={facts} focusable={focusable} className={`pill ${moving ? "flow-border" : ""}`} style={{ "--hue": hue } as CSSProperties}>
      {children}
    </Explain>
  );
}

/** What an empty page is for: the help at its section, on the board (offline, or a private fork, still reads it), then the README. */
export function DocsLink({ section }: { section: HelpSection }) {
  return (
    <span className="text-12">
      <button type="button" className="text-accent hover:underline" onClick={() => openHelp(section)}>
        how this works
      </button>
      <span className="text-muted"> · </span>
      <a href={docs(section)} target="_blank" rel="noreferrer" className="text-muted">
        README
      </a>
    </span>
  );
}

/** A line with `inline code` in backticks: each one as code, the backticks gone. */
export function Ticks({ text, chip }: { text: string; chip?: (part: string, before: string) => ChipKind | undefined }) {
  const parts = text.split(/`([^`]+)`/);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) => {
        if (!(i % 2)) return part;
        const kind = chip?.(part, parts[i - 1]!);
        return kind ? (
          <Explain key={i} kind={kind} className="tick">
            {part}
          </Explain>
        ) : (
          <code key={i} className="tick">
            {part}
          </code>
        );
      })}
    </>
  );
}

/** A line with https links in it: each one a link that opens in a new tab. */
export function Links({ text }: { text: string }) {
  const parts = text.split(/(https:\/\/\S+)/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          <a key={i} href={part} target="_blank" rel="noreferrer" className="text-accent underline">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** A node as given, but a string has its `inline code` rendered as code. */
const ticked = (node: ReactNode) => (typeof node === "string" ? <Ticks text={node} /> : node);

export function Empty({ title, hint, orb, docs }: { title: string; hint?: ReactNode; orb?: OrbState; docs?: HelpSection }) {
  return (
    <div className="flex flex-col items-center px-page py-8 text-center">
      {orb && (
        <div className="mb-3">
          <Orb state={orb} size={64} />
        </div>
      )}
      <div className="text-muted">{ticked(title)}</div>
      {hint && <div className="mt-1 text-12 text-muted">{ticked(hint)}</div>}
      {docs && (
        <div className="mt-2">
          <DocsLink section={docs} />
        </div>
      )}
    </div>
  );
}

/** True while the user is typing somewhere: single-letter shortcuts stand down. */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable) || e.metaKey || e.ctrlKey || e.altKey;
}

/** How long ago `ts` was, moving on its own: every second for its first minute, every 30 s after, so the page around it never re-renders for it. `now` fixes the clock (tests, a page that already has one); the hook still runs, since hooks cannot be conditional, but a 30 s tick of a span is nothing. */
export function Ago({ ts, now }: { ts: number; now?: number }) {
  useNow(now === undefined && Date.now() - ts < 60_000 ? 1000 : 30_000);
  return <>{ago(ts, now)}</>;
}

/** How long something has run, to the second, moving on its own. */
export function Elapsed({ since }: { since: number }) {
  useNow();
  return <>{elapsed(Date.now() - since)}</>;
}

// ---- resizable panels: a width kept per browser under a name, and the edge that drags it ----

/**
 * A panel's width as this browser keeps it: null until the owner drags it (the panel's own default
 * applies), then the number. `set` keeps it, `reset` forgets it.
 */
export function usePanelWidth(name: string, bounds: PanelBounds): { width: number | null; set(w: number): void; reset(): void } {
  const [width, setWidth] = useState<number | null>(() => readPanelWidth(name, bounds));
  return {
    width,
    set(w) {
      const next = clampWidth(w, bounds);
      setWidth(next);
      writePanelWidth(name, next);
    },
    reset() {
      setWidth(null);
      writePanelWidth(name, null);
    },
  };
}

/**
 * A panel's edge, dragged to resize it as the rail's is: on the panel's left or right side (`side`: which
 * way a drag to the right grows it), a double click back to the default, `[` `]` and the arrows a step,
 * `Home` the narrowest, `End` the widest. The width is set at once on each move (the panel is one
 * element, so a render is cheap). Hidden under `lg`, where the panel takes the width anyway.
 */
export function PanelEdge({ side, label, width, fallback, bounds, onWidth, onReset }: { side: "left" | "right"; label: string; width: number | null; fallback: number; bounds: PanelBounds; onWidth(w: number): void; onReset(): void }) {
  const drag = useRef<{ x: number; from: number } | null>(null);
  const sign = side === "right" ? 1 : -1;
  const now = width ?? fallback;
  const end = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    e.currentTarget.removeAttribute("data-dragging");
    document.documentElement.removeAttribute("data-rail-dragging");
  };
  return (
    <div
      className={`rail-edge max-lg:hidden ${side === "left" ? "panel-edge-left" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={now}
      tabIndex={0}
      title="drag to resize, double-click to reset"
      data-panel-edge={side}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.setAttribute("data-dragging", "");
        document.documentElement.setAttribute("data-rail-dragging", "");
        drag.current = { x: e.clientX, from: now };
      }}
      onPointerMove={(e) => drag.current && onWidth(drag.current.from + sign * (e.clientX - drag.current.x))}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const dir = e.key === "]" || e.key === "ArrowRight" ? 1 : e.key === "[" || e.key === "ArrowLeft" ? -1 : null;
        if (dir !== null) onWidth(nudgeWidth(width, (dir * sign) as -1 | 1, bounds, fallback));
        else if (e.key === "Home") onWidth(bounds.min);
        else if (e.key === "End") onWidth(bounds.max);
        else return;
        // The keys are the edge's: `[` `]` would otherwise switch the project.
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );
}

