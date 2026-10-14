// Jarvis's orb: the board's own (`orb.ts`) painted into a canvas whose pixels follow its size on screen, so it stays
// sharp however large the page lays it out. Each mood of the talk is one of the orb's states; a change of mood
// cross-fades, the voice's level quickens it (and swells it a little), and with a fine pointer the globe turns toward
// the pointer and the rings shift with it (a tilt, within `reachFor` of the orb's edge). Under reduced motion it
// holds one still frame and nothing moves with the voice.
import { useEffect, useRef, useState } from "react";
import { drawOrb, type OrbState, STILL_T } from "./orb.ts";

/** Where the talk stands, as the orb shows it. */
export type JarvisMood = "off" | "paused" | "connecting" | "listening" | "thinking" | "looking" | "acting" | "speaking";

/** How a mood is drawn: the orb's state, its pace, the canvas's opacity, and whether it holds one frame. */
export interface OrbLook {
  state: OrbState;
  speed: number;
  opacity: number;
  still: boolean;
}

/**
 * Each mood as the state that means it: waiting to be spoken to is `breathing`, the owner finished and the agent
 * has not spoken yet is `thinking`, a read-only tool call `searching`, an action after the owner's yes `working`,
 * the voice `composing`. Paused breathes at half pace, dimmed; off is one faint still frame.
 */
export function orbOf(mood: JarvisMood): OrbLook {
  switch (mood) {
    case "off":
      return { state: "breathing", speed: 0, opacity: 0.4, still: true };
    case "paused":
      return { state: "breathing", speed: 0.5, opacity: 0.75, still: false };
    case "connecting":
      return { state: "connecting", speed: 1, opacity: 1, still: false };
    case "listening":
      return { state: "listening", speed: 1, opacity: 1, still: false };
    case "thinking":
      return { state: "thinking", speed: 1, opacity: 1, still: false };
    case "looking":
      return { state: "searching", speed: 1, opacity: 1, still: false };
    case "acting":
      return { state: "working", speed: 1, opacity: 1, still: false };
    case "speaking":
      return { state: "composing", speed: 1, opacity: 1, still: false };
  }
}

/** How fast the smoothed level follows the voice up, and lets it go, in seconds. */
const LEVEL_RISE = 0.06;
const LEVEL_FALL = 0.25;
/** How much the voice quickens the orb at full level, and how much it swells it. */
export const LEVEL_PACE = 1.5;
export const LEVEL_SWELL = 0.04;
/** How long a change of mood cross-fades, ms. */
const FADE_MS = 450;
/** How quickly the pace follows a change of mood, seconds: a new speed eases in, so the drawing never jumps. */
const PACE_EASE = 0.3;
/** How quickly the tilt follows the pointer, seconds. */
const TILT_EASE = 0.18;

/** The level read off the voice (0..1, anything else as 0), smoothed over `dt` seconds: quick to rise, slow to fall. */
export function smoothLevel(prev: number, raw: number, dt: number): number {
  const next = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0;
  if (!(dt > 0)) return prev;
  const tau = next > prev ? LEVEL_RISE : LEVEL_FALL;
  return prev + (next - prev) * (1 - Math.exp(-dt / tau));
}

/** The pace a look runs at with the voice at `level`. */
export function paceOf(look: OrbLook, level: number): number {
  return look.still ? 0 : look.speed * (1 + LEVEL_PACE * level);
}

/** The orb's scale with the voice at `level`: at most `LEVEL_SWELL` larger. */
export function swellOf(level: number): number {
  return 1 + LEVEL_SWELL * Math.min(1, Math.max(0, level));
}

/** How far outside the orb's edge the pointer is felt, by the orb's size on screen (CSS px). */
export function reachFor(size: number): number {
  return Math.round(Math.min(260, Math.max(90, size * 0.4)));
}

/**
 * How the orb tilts toward a pointer at `(x, y)` (page coordinates) given its box: -1..1 on each axis at the
 * orb's edge, fading to nothing `reach` px beyond it; `null` when the pointer is further than that.
 */
export function tiltFor(x: number, y: number, box: { left: number; top: number; width: number; height: number }, reach: number): { x: number; y: number } | null {
  const r = Math.min(box.width, box.height) / 2;
  if (!(r > 0)) return null;
  const dx = x - (box.left + box.width / 2);
  const dy = y - (box.top + box.height / 2);
  const d = Math.hypot(dx, dy);
  if (d > r + reach) return null;
  const fade = d <= r ? 1 : 1 - (d - r) / reach;
  const k = Math.min(1, d / r) * fade;
  return d === 0 ? { x: 0, y: 0 } : { x: (dx / d) * k, y: (dy / d) * k };
}

/** Whether the owner asked for less motion: the orb then holds one still frame. */
function useStill(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [still, setStill] = useState(() => typeof matchMedia !== "undefined" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const q = matchMedia(query);
    const on = (e: MediaQueryListEvent) => setStill(e.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return still;
}

/** One state being drawn, on its own clock, so a cross-fade keeps each moving at its pace. */
interface Layer {
  state: OrbState;
  t: number;
}
/** The most pixels a side of the canvas holds. */
const MAX_PX = 2048;

export function JarvisOrb({
  mood,
  level,
  label,
  onClick,
  disabled,
  tilt = true,
  className = "",
}: {
  mood: JarvisMood;
  /** The voice's level, 0..1, read every frame. */
  level?: () => number;
  label: string;
  onClick?(): void;
  disabled?: boolean;
  /** Whether the orb turns toward the pointer (on by default; only with a fine pointer). */
  tilt?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useStill();
  const look = orbOf(mood);
  // What the loop reads each frame, kept current without restarting it.
  const live = useRef({ look, level, reduced, wake: () => {}, pointer: null as { x: number; y: number } | null });
  live.current.look = look;
  live.current.level = level;
  live.current.reduced = reduced;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let now = live.current.look;
    let layer: Layer = { state: now.state, t: STILL_T };
    let fading: { from: Layer; start: number } | null = null;
    let pace = paceOf(now, 0);
    let heard = 0;
    const lean = { x: 0, y: 0 };
    let last = performance.now();
    const frozen = () => live.current.reduced || live.current.look.still;

    const paint = (at: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const still = frozen();
      const size = canvas.width;
      const tiltNow = still ? undefined : lean;
      const mix = fading ? Math.min(1, (at - fading.start) / FADE_MS) : 1;
      if (fading && mix < 1) {
        drawOrb(ctx, { state: fading.from.state, t: still ? STILL_T : fading.from.t, size, tilt: tiltNow, level: heard, alpha: 1 - mix });
      } else fading = null;
      drawOrb(ctx, { state: layer.state, t: still ? STILL_T : layer.t, size, tilt: tiltNow, level: still ? 0 : heard, alpha: mix });
    };
    // A change of mood: a new state cross-fades in on its own clock; the same state only changes pace (eased below).
    const follow = (at: number) => {
      const next = live.current.look;
      if (next === now) return;
      if (next.state !== layer.state) {
        // Under reduced motion the new state is simply there.
        fading = live.current.reduced ? null : { from: layer, start: at };
        layer = { state: next.state, t: layer.t };
      }
      if (now.still && !next.still) pace = 0;
      now = next;
    };
    const swell = (s: number) => {
      canvas.style.transform = s === 1 ? "" : `scale(${s.toFixed(4)})`;
    };

    let frame = 0;
    let running = false;
    const tick = (at: number) => {
      const dt = Math.min(0.1, Math.max(0, (at - last) / 1000));
      last = at;
      follow(at);
      const quiet = live.current.reduced || !live.current.level;
      heard = quiet ? 0 : smoothLevel(heard, live.current.level!(), dt);
      pace += (paceOf(now, heard) - pace) * (1 - Math.exp(-dt / PACE_EASE));
      const want = live.current.pointer ?? { x: 0, y: 0 };
      const k = 1 - Math.exp(-dt / TILT_EASE);
      lean.x += (want.x - lean.x) * k;
      lean.y += (want.y - lean.y) * k;
      layer.t += dt * pace;
      if (fading) fading.from.t += dt * pace;
      swell(quiet ? 1 : swellOf(heard));
      paint(at);
      if (frozen() && !fading) running = false;
      if (running) frame = requestAnimationFrame(tick);
    };
    const run = () => {
      if (running || document.visibilityState === "hidden") return;
      if (frozen() && !fading) {
        swell(1);
        paint(performance.now());
        return;
      }
      running = true;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const halt = () => {
      running = false;
      cancelAnimationFrame(frame);
    };
    live.current.wake = () => {
      follow(performance.now());
      run();
    };
    // The canvas's pixels follow its size on screen and the screen's density (three at most), within `MAX_PX`
    // (its size is set by its box, never by its pixels, so a box without a size cannot make it grow).
    const fit = () => {
      const px = Math.min(MAX_PX, Math.max(64, Math.round(canvas.clientWidth * Math.min(3, devicePixelRatio || 1))));
      if (canvas.width !== px) {
        canvas.width = px;
        canvas.height = px;
      }
      paint(performance.now());
    };
    const sized = new ResizeObserver(fit);
    sized.observe(canvas);
    fit();
    run();
    const seen = () => (document.visibilityState === "hidden" ? halt() : run());
    document.addEventListener("visibilitychange", seen);
    return () => {
      halt();
      live.current.wake = () => {};
      sized.disconnect();
      document.removeEventListener("visibilitychange", seen);
    };
  }, []);

  // A new mood, or the owner's motion setting, wakes the loop (it sleeps on a still frame).
  useEffect(() => live.current.wake(), [mood, reduced]);

  // The pointer: with a fine pointer the orb turns toward it while it is within reach, and settles back when it leaves.
  useEffect(() => {
    const el = ref.current;
    if (!tilt || !el || typeof matchMedia === "undefined" || !matchMedia("(pointer: fine)").matches) return;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const box = el.getBoundingClientRect();
      live.current.pointer = tiltFor(e.clientX, e.clientY, box, reachFor(box.width));
    };
    const leave = () => {
      live.current.pointer = null;
    };
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", leave);
    window.addEventListener("blur", leave);
    return () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", leave);
      live.current.pointer = null;
    };
  }, [tilt]);

  const canvas = (
    <canvas
      ref={ref}
      role={onClick ? undefined : "img"}
      aria-label={onClick ? undefined : label}
      aria-hidden={onClick ? true : undefined}
      className="block transition-opacity duration-700 motion-reduce:transition-none"
      style={{ width: "100%", height: "100%", opacity: look.opacity }}
    />
  );
  return onClick ? (
    <button type="button" className={`block cursor-default rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent ${className}`} onClick={onClick} disabled={disabled} aria-label={label}>
      {canvas}
    </button>
  ) : (
    <div className={className}>{canvas}</div>
  );
}
