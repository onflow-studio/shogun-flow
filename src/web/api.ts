import { useEffect, useState } from "react";
import type { DispatchPlan, Machine, MachineLimits, Mode } from "../core/dispatcher.ts";
import type { Role } from "../core/roles.ts";
import type { Card, EventRow, FinishedRun, Run, TokenStats, TouchStats } from "../core/types.ts";

export type { Card, EventRow, FinishedRun, Mode, Role, Run, TokenStats, TouchStats };
export { issueRef } from "../core/outcome.ts";

export interface Settings {
  maxAgents: number;
  readyLabel: string;
  model: string | null;
  permissions: "auto" | "ask" | null;
  comment: boolean;
  holdLabel: string;
  autoMerge: boolean;
  mergeMethod: "squash" | "merge" | "rebase";
}

export interface State {
  project: string;
  baseBranch: string;
  mode: Mode;
  settings: Settings;
  machine: Machine & { limits: MachineLimits };
  plan: (DispatchPlan & { at: number; error: string | null }) | null;
  runs: Run[];
  recent: FinishedRun[];
  touches: TouchStats[];
  tokens: TokenStats[];
  cards: Array<Card & { run: Run | null }>;
}

export interface RunDetail {
  run: Run;
  events: EventRow[];
  cards: Card[];
  screen: string;
  attach: string;
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

/** The project the board shows: the first one the daemon serves, until the overview brings a switcher. */
let current: string | null = null;

/** A path of the API scoped to the board's project. */
export function scoped(path: string): string {
  return `/api/p/${encodeURIComponent(current ?? "")}${path}`;
}

export async function get<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const body = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new Error(body.error ?? r.statusText);
  return body;
}

export async function post<T = unknown>(path: string, body: unknown = {}): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(out.error ?? r.statusText);
  return out;
}

/** The board's state, refetched whenever the daemon says something changed. `tick` moves with it. */
export function useBoard(): { state: State | null; offline: boolean; empty: boolean; tick: number } {
  const [state, setState] = useState<State | null>(null);
  const [offline, setOffline] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const { projects } = await get<{ projects: Array<{ project: string }> }>("/api/projects");
        if (!projects.some((p) => p.project === current)) current = projects[0]?.project ?? null;
        if (!alive) return;
        setEmpty(!current);
        setOffline(false);
        if (!current) return setState(null);
        const s = await get<State>(scoped("/state"));
        if (!alive) return;
        setState(s);
        setTick((t) => t + 1);
      } catch {
        if (alive) setOffline(true);
      }
    };
    const source = new EventSource("/api/events");
    source.addEventListener("changed", () => void load());
    source.onerror = () => setOffline(true);
    source.onopen = () => setOffline(false);
    return () => {
      alive = false;
      source.close();
    };
  }, []);
  return { state, offline, empty, tick };
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d`;
}

/** A token count in a few characters: 950, 12.3k, 4.1M. */
export function tokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const [v, unit] = n < 1e6 ? [n / 1e3, "k"] : n < 1e9 ? [n / 1e6, "M"] : [n / 1e9, "B"];
  return `${v < 100 ? Number(v.toFixed(1)) : Math.round(v)}${unit}`;
}

/** A clock that re-renders every `ms`, so elapsed times move. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
