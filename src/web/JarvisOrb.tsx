// Jarvis's orb: the library's 64 design (`thinking-orbs/engine`) painted into a canvas whose pixels follow its size on
// screen, so it stays sharp however large the page lays it out. Each mood of the talk is one of the library's states;
// a change of mood cross-fades, the voice's level quickens it (and swells it a little), and on a Mac with a fine
// pointer the orb pulls the pointer in (the library's gravity, with a raster of the system's arrow drawn here).
// Under reduced motion it holds one still frame and nothing moves with the voice.
import { useEffect, useRef, useState } from "react";
import { attachGravity, type CursorSprite, type OrbState, setGravitySprite } from "thinking-orbs";
import { MODE_DRAWS, resolvePreset } from "thinking-orbs/engine";

/** Where the talk stands, as the orb shows it. */
export type JarvisMood = "off" | "paused" | "connecting" | "listening" | "thinking" | "looking" | "acting" | "speaking";

/** How a mood is drawn: the library's state, its pace on top of the preset's, the canvas's opacity, and whether it holds one frame. */
export interface OrbLook {
  state: OrbState;
  speed: number;
  opacity: number;
  still: boolean;
}

/**
 * Each mood as the state documented to mean it: the owner finished and the agent has not spoken yet is `breathing`,
 * a read-only tool call `searching` (a scan sweeps the globe), an action after the owner's yes `working`, the voice
 * `composing`. Paused breathes at half pace, dimmed; off is one faint still frame.
 */
export function orbOf(mood: JarvisMood): OrbLook {
  switch (mood) {
    case "off":
      return { state: "breathing", speed: 0, opacity: 0.3, still: true };
    case "paused":
      return { state: "breathing", speed: 0.5, opacity: 0.6, still: false };
    case "connecting":
      return { state: "connecting", speed: 1, opacity: 1, still: false };
    case "listening":
      return { state: "listening", speed: 1, opacity: 1, still: false };
    case "thinking":
      return { state: "breathing", speed: 1, opacity: 1, still: false };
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

/** How far outside the orb's edge the pointer feels the pull, by the orb's size on screen (CSS px). */
export function reachFor(size: number): number {
  return Math.round(Math.min(260, Math.max(90, size * 0.4)));
}

/**
 * The macOS arrow, drawn by hand to the system's own (measured against `NSCursor.arrow` at 10x): a black arrow
 * with a 1px white outline and a soft shadow below, in a box whose click point is 5,5 from its corner, as the system's.
 */
export const MAC_ARROW = {
  width: 20,
  height: 26,
  hotX: 5,
  hotY: 5,
  path: "M5 4.95 L12.85 12.8 Q13.65 13.6 12.6 13.75 L9.95 14.1 L11.6 18.45 Q11.95 19.35 11.1 19.6 Q10.35 19.8 10.05 19.15 L8 14.9 L5.75 16.2 Q5 16.6 5 15.75 Z",
} as const;

/** The arrow as an SVG whose pixels are the screen's (`dpr`, three at most), for gravity's raster. */
export function arrowSprite(dpr: number): CursorSprite {
  const { width, height, hotX, hotY, path } = MAC_ARROW;
  const k = Math.min(3, Math.max(1, dpr || 1));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width * k}" height="${height * k}" viewBox="0 0 ${width} ${height}">` +
    `<defs><filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur in="SourceAlpha" stdDeviation="0.9"/><feOffset dy="0.9"/>` +
    `<feComponentTransfer><feFuncA type="linear" slope="0.4"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>` +
    `<g filter="url(#s)"><path d="${path}" fill="#fff" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></g>` +
    `<path d="${path}" fill="#000" stroke="#000" stroke-width="0.35" stroke-linejoin="round"/></svg>`;
  return { src: `data:image/svg+xml,${encodeURIComponent(svg)}`, width, height, hotX, hotY };
}

interface Platform {
  platform?: string;
  maxTouchPoints?: number;
  userAgentData?: { platform?: string };
}

/** Whether the pointer is the macOS arrow: a Mac, and not an iPad (which says Mac but takes touch). Elsewhere gravity stays off rather than show a wrong pointer. */
export function isMac(nav: Platform | undefined): boolean {
  if (!nav) return false;
  const name = nav.userAgentData?.platform ?? nav.platform ?? "";
  return /^mac/i.test(name) && !(nav.maxTouchPoints && nav.maxTouchPoints > 0);
}

/** One sprite for the page's life: setting a new one restarts gravity's loading. */
let sprite: CursorSprite | null = null;
function macSprite(): CursorSprite | null {
  if (typeof navigator === "undefined" || !isMac(navigator as Platform)) return null;
  sprite ??= arrowSprite(devicePixelRatio || 1);
  return sprite;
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

/** One state being drawn: its draw function, options and own clock, so a cross-fade keeps each moving at its pace. */
interface Layer {
  state: OrbState;
  draw: (typeof MODE_DRAWS)[keyof typeof MODE_DRAWS];
  opts: ReturnType<typeof resolvePreset>["opts"];
  base: number;
  t: number;
}
function layerOf(state: OrbState, t = 0): Layer {
  const { mode, speed, opts } = resolvePreset(state, 64);
  return { state, draw: MODE_DRAWS[mode], opts, base: speed, t };
}
/** The frame a still orb holds (the page's earlier one). */
const STILL_T = 0.6;
/** The most pixels a side of the canvas holds. */
const MAX_PX = 2048;

export function JarvisOrb({
  mood,
  level,
  label,
  onClick,
  disabled,
  gravity = true,
  className = "",
}: {
  mood: JarvisMood;
  /** The voice's level, 0..1, read every frame. */
  level?: () => number;
  label: string;
  onClick?(): void;
  disabled?: boolean;
  /** The pull on the pointer (on by default; it runs only where it can show the real arrow). */
  gravity?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useStill();
  const look = orbOf(mood);
  // What the loop reads each frame, kept current without restarting it.
  const live = useRef({ look, level, reduced, wake: () => {} });
  live.current.look = look;
  live.current.level = level;
  live.current.reduced = reduced;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    let now = live.current.look;
    let layer = layerOf(now.state, STILL_T);
    let fading: { from: Layer; start: number } | null = null;
    let pace = paceOf(now, 0);
    let heard = 0;
    let last = performance.now();
    const frozen = () => live.current.reduced || live.current.look.still;

    const paint = (at: number) => {
      const k = canvas.width / 64;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.clearRect(0, 0, 64, 64);
      const still = frozen();
      const mix = fading ? Math.min(1, (at - fading.start) / FADE_MS) : 1;
      if (fading && mix < 1) {
        ctx.globalAlpha = 1 - mix;
        fading.from.draw(ctx, 64, still ? STILL_T : fading.from.t, true, fading.from.opts);
      } else fading = null;
      ctx.globalAlpha = mix;
      layer.draw(ctx, 64, still ? STILL_T : layer.t, true, layer.opts);
      ctx.globalAlpha = 1;
    };
    // A change of mood: a new state cross-fades in on its own clock; the same state only changes pace (eased below).
    const follow = (at: number) => {
      const next = live.current.look;
      if (next === now) return;
      if (next.state !== layer.state) {
        // Under reduced motion the new state is simply there.
        fading = live.current.reduced ? null : { from: layer, start: at };
        layer = layerOf(next.state, layer.t);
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
      layer.t += dt * pace * layer.base;
      if (fading) fading.from.t += dt * pace * fading.from.base;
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

  // Gravity: on a Mac with a fine pointer, the orb pulls the pointer in; the library keeps it off where it cannot
  // show the real arrow (reduced motion, forced colours, zoom, anything but the plain arrow under the pointer).
  useEffect(() => {
    const el = ref.current;
    if (!gravity || !el || typeof matchMedia === "undefined" || !matchMedia("(pointer: fine)").matches) return;
    const arrow = macSprite();
    if (!arrow) return;
    setGravitySprite(arrow);
    let reach = reachFor(el.clientWidth);
    let detach = attachGravity(el, { reach });
    // The pull is felt by the orb's size: a much larger or smaller orb attaches again with its own reach.
    const sized = new ResizeObserver(() => {
      const next = reachFor(el.clientWidth);
      if (Math.abs(next - reach) < 16) return;
      reach = next;
      detach();
      detach = attachGravity(el, { reach });
    });
    sized.observe(el);
    return () => {
      sized.disconnect();
      detach();
    };
  }, [gravity]);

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
