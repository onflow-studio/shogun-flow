// The redesign's card surface (SPEC "Visual language"), shared by Now, Next, Inbox and Done. Its CSS is in `index.css`
// under "issue cards"; every value comes from DESIGN.md's tokens.
//
// - `IssueCard`: `--surface`, radius 10, no border; a meta line (ref, project at the right), the title (two lines at
//   most), an optional summary (two lines at most) and its state lines as children.
//   `live`: the light running round its border while an agent works on it (still under reduced motion).
//   `needs`: the straight magenta left edge, square left corners, when it needs the owner.
//   `quiet`: a muted title. `selected`: the raised surface.
// - `StateLine`: one line under the title, `needs` in magenta, `accent` in cyan, else muted, with an icon before it.
// - `RoleChip`: the role's hue square, its name and what it does (`builder · at work`).
// - `SectionLabel`: the small caps label over a group.
// - `ProjectTag`: the project's square and short name.

import type { KeyboardEvent, ReactNode } from "react";
import { projectIndex } from "./api.ts";
import { IssueRef } from "./IssueHover.tsx";
import { HUES, roleHue } from "./ui.tsx";

/** A title's area prefix (`[Billing] Retry the charge`) apart from the rest. */
export function splitArea(title: string): { area: string | null; title: string } {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(title);
  return m ? { area: m[1]!, title: m[2]! } : { area: null, title };
}

/** A project's short name: the repository without its owner. */
export function shortProject(project: string): string {
  return project.slice(project.indexOf("/") + 1);
}

/** A project's hue. */
export function projectHue(project: string): string {
  return HUES[projectIndex(project) % HUES.length]!;
}

/** The project's square in its hue and its short name; the full slug in its title. */
export function ProjectTag({ project, className = "" }: { project: string; className?: string }) {
  return (
    <span className={`project-tag ${className}`} title={project}>
      <span className="sq" aria-hidden="true" style={{ background: projectHue(project) }} />
      <span className="name">{shortProject(project)}</span>
    </span>
  );
}

/** The built-in roles' hues, by name, for a view that has no list of the project's roles at hand. */
const ROLE_HUES: Record<string, string> = { builder: "#39FF9E", "ci-fixer": "#EDE95C", reviewer: "#A9B8C2", planner: "#FF9CC2", "security-reviewer": "#A6E22E", "ux-reviewer": "#C792EA", triage: "#D8C8A0", "product-manager": "#8C9EFF" };

/** A role's name in words: `ci fixer`, `security reviewer`. */
export function roleWords(role: string): string {
  return role.replace(/-/g, " ");
}

/** A role: its hue square, its name, and what it does (`· at work`). `index` is its place in the project's roles, when known. */
export function RoleChip({ role, doing, index }: { role: string; doing?: string; index?: number }) {
  const hue = index !== undefined ? roleHue(index) : (ROLE_HUES[role] ?? HUES[HUES.length - 1]!);
  return (
    <span className="role-chip">
      <span className="sq" aria-hidden="true" style={{ background: hue }} />
      <span className="role">{roleWords(role)}</span>
      {doing && <span className="doing">· {doing}</span>}
    </span>
  );
}

/** One line under a card's title: what it waits for or what the owner must do. */
export function StateLine({ tone = "muted", icon, children }: { tone?: "muted" | "needs" | "accent"; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="ic-state" data-tone={tone}>
      {icon && <span className="ic" aria-hidden="true">{icon}</span>}
      <span className="min-w-0">{children}</span>
    </div>
  );
}

/** The small caps label over a group of cards or rows. */
export function SectionLabel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`section-label ${className}`}>{children}</div>;
}

export interface IssueCardProps {
  project: string;
  issue: string;
  title: string;
  /** Show the project at the meta line's right: in the views across every project. */
  showProject?: boolean;
  /** Something before the ref on the meta line, or after it (an area, an age). */
  meta?: ReactNode;
  /** At most two lines under the title. */
  summary?: ReactNode;
  /** An agent works on it: the light round its border. */
  live?: boolean;
  /** It needs the owner: the magenta left edge. */
  needs?: boolean;
  /** Muted title: work that is not the agents' (a parent, a task for the owner). */
  quiet?: boolean;
  selected?: boolean;
  onOpen?(): void;
  /** The state lines: `RoleChip`, `StateLine`. */
  children?: ReactNode;
  className?: string;
}

/** An issue as a card. With `onOpen` it is a button-like article (Enter and Space open it too). */
export function IssueCard({ project, issue, title, showProject, meta, summary, live, needs, quiet, selected, onOpen, children, className = "" }: IssueCardProps) {
  const key = (e: KeyboardEvent<HTMLElement>) => {
    if (onOpen && (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
      e.preventDefault();
      onOpen();
    }
  };
  return (
    <article
      className={`issue-card ${className}`}
      data-live={live || undefined}
      data-needs={needs || undefined}
      data-quiet={quiet || undefined}
      aria-selected={selected || undefined}
      data-k={`${project}|${issue}`}
      tabIndex={onOpen ? 0 : undefined}
      role={onOpen ? "button" : undefined}
      aria-label={onOpen ? `${title}` : undefined}
      onClick={onOpen}
      onKeyDown={key}
    >
      <div className="ic-meta">
        <IssueRef project={project} issue={issue} />
        {meta}
        {showProject && <ProjectTag project={project} className="right" />}
      </div>
      <div className="ic-title">{splitArea(title).title}</div>
      {summary && <div className="ic-sum">{summary}</div>}
      {children}
    </article>
  );
}
