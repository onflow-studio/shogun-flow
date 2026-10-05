import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { Run } from "./api.ts";

/** Role identity is a hue, in the order roles are defined (DESIGN.md). */
const HUES = ["#39FF9E", "#EDE95C", "#C792EA", "#A6E22E", "#F5A97F", "#FF9CC2", "#D8C8A0", "#A9B8C2"];

export function RoleSquare({ index }: { index: number }) {
  return <span className="inline-block size-2 flex-none" style={{ background: HUES[Math.max(0, index) % HUES.length] }} />;
}

export function Button({ variant = "secondary", shortcut, children, className = "", ...rest }: { variant?: "secondary" | "primary" | "ghost" | "danger"; shortcut?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const kind = variant === "primary" ? "btn-primary" : variant === "ghost" ? "btn-ghost" : variant === "danger" ? "btn-danger" : "";
  return (
    <button type="button" className={`btn ${kind} ${className}`} {...rest}>
      <span className="label">{children}</span>
      {shortcut && <span className="key max-md:hidden">{shortcut}</span>}
    </button>
  );
}

const DOT: Record<Run["status"], { color: string; ring?: boolean; label: string }> = {
  starting: { color: "var(--color-accent)", label: "starting" },
  working: { color: "var(--color-accent)", label: "working" },
  checking: { color: "var(--color-info)", label: "waiting on checks" },
  waiting: { color: "var(--color-signal)", label: "needs you" },
  idle: { color: "var(--color-warning)", label: "idle" },
  done: { color: "var(--color-dim)", ring: true, label: "done" },
  stopped: { color: "var(--color-dim)", ring: true, label: "stopped" },
  failed: { color: "var(--color-danger)", label: "failed" },
};

export function statusLabel(run: Run): string {
  return DOT[run.status].label;
}

export function StatusDot({ status }: { status: Run["status"] }) {
  const d = DOT[status];
  return <span className="dot" title={d.label} style={d.ring ? { boxShadow: `inset 0 0 0 1px ${d.color}` } : { background: d.color }} />;
}

export function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-6">
      <div className="flex h-8 items-center justify-between border-b border-border px-3">
        <span className="label-caps">{title}</span>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="px-3 py-8 text-center">
      <div className="text-muted">{title}</div>
      {hint && <div className="mt-1 text-12 text-dim">{hint}</div>}
    </div>
  );
}

/** True while the user is typing somewhere: single-letter shortcuts stand down. */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable) || e.metaKey || e.ctrlKey || e.altKey;
}
