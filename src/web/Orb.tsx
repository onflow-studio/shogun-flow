// The orb on a page: a canvas painted by `drawOrb` (`orb.ts`) off one clock shared by every orb on the page, so
// twenty run rows cost one animation frame, not twenty. Each paints only while on screen and the tab is visible;
// under reduced motion each holds one still frame and the clock never starts.
import { type CSSProperties, useEffect, useRef } from "react";
import { drawOrb, type OrbState, STILL_T } from "./orb.ts";

interface Entry {
  canvas: HTMLCanvasElement;
  state: OrbState;
  speed: number;
  /** Its own clock, seconds. */
  t: number;
  /** On screen, per the intersection observer. */
  seen: boolean;
}

const entries = new Set<Entry>();
let frame = 0;
let last = 0;
let watcher: IntersectionObserver | null = null;
const byCanvas = new WeakMap<Element, Entry>();

/** The most pixels a side of a canvas holds: twice the CSS size at most. */
const DPR_CAP = 2;

function paint(e: Entry) {
  const ctx = e.canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, e.canvas.width, e.canvas.height);
  drawOrb(ctx, { state: e.state, t: e.t, size: e.canvas.width });
}

function tick(at: number) {
  const dt = Math.min(0.1, Math.max(0, (at - last) / 1000));
  last = at;
  let any = false;
  for (const e of entries) {
    if (!e.seen) continue;
    any = true;
    e.t += dt * e.speed;
    paint(e);
  }
  frame = any ? requestAnimationFrame(tick) : 0;
}

function wake() {
  if (frame || typeof document === "undefined" || document.visibilityState === "hidden") return;
  for (const e of entries) {
    if (!e.seen) continue;
    last = performance.now();
    frame = requestAnimationFrame(tick);
    return;
  }
}

function halt() {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
}

let listening = false;
function listen() {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", () => (document.visibilityState === "hidden" ? halt() : wake()));
}

function watch(e: Entry) {
  if (typeof IntersectionObserver === "undefined") {
    e.seen = true;
    return;
  }
  watcher ??= new IntersectionObserver((hits) => {
    for (const h of hits) {
      const entry = byCanvas.get(h.target);
      if (!entry) continue;
      entry.seen = h.isIntersecting;
    }
    wake();
  });
  byCanvas.set(e.canvas, e);
  watcher.observe(e.canvas);
}

function reducedMotion(): boolean {
  return typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * An agent at work, as the board's orb. `size` is the side in CSS px; the canvas holds up to twice that in pixels.
 * A canvas with `role="img"`: read as its label; without one, the text beside it says the same, and it is hidden.
 */
export function Orb({ state, size = 20, speed = 1, label, className = "", style }: { state: OrbState; size?: number; speed?: number; label?: string; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const entry = useRef<Entry | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const px = Math.round(size * Math.min(DPR_CAP, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1));
    canvas.width = px;
    canvas.height = px;
    const e: Entry = { canvas, state, speed, t: STILL_T, seen: false };
    entry.current = e;
    if (reducedMotion()) {
      e.seen = true;
      paint(e);
      return () => {
        entry.current = null;
      };
    }
    listen();
    entries.add(e);
    watch(e);
    paint(e);
    return () => {
      entries.delete(e);
      watcher?.unobserve(canvas);
      byCanvas.delete(canvas);
      entry.current = null;
      if (entries.size === 0) halt();
    };
  }, [size]);

  // A new state or pace takes effect on the next frame, on the same clock, with no restart.
  useEffect(() => {
    const e = entry.current;
    if (!e) return;
    e.state = state;
    e.speed = speed;
    if (reducedMotion()) paint(e);
    else wake();
  }, [state, speed]);

  return (
    <canvas
      ref={ref}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-state={state}
      className={`flex-none ${className}`}
      style={{ width: size, height: size, ...style }}
    />
  );
}
