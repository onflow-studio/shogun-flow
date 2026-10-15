// The orb: shogun-flow's own, drawn on a plain 2D canvas (no WebGL, no filters, so it looks the same everywhere and
// stays cheap in a list of twenty). All hairlines in the board's light: at the core a strand of fine filaments under a
// soft glow, bending and breathing, and around it segmented rings with ticks that turn at their own paces. Each state is a different way of
// moving, so a glance says what the agent does:
//   breathing   waiting: everything slow and the breath deepest (every state breathes, at its own rate)
//   connecting  starting: nodes light up around a ring and wire themselves together, then the filaments come in one by one
//   listening   hearing: the inner ring is a waveform rolling with the voice
//   thinking    reasoning: the filaments twist while thoughts (short dashes) run round the rings and the glow pulses
//   working     building: the strand twists fast, light running along it
//   searching   looking something up: a radar sweep round the outer ring
//   composing   writing or speaking: the strand sways with the voice, light running along it
//   solving     fixing: the ring segments scramble, then click back into line with a flash
// Pure: `drawOrb` paints one frame from the state, the clock and the size; the components own the canvas and the clock.

/** What the orb shows an agent doing. */
export type OrbState = "breathing" | "connecting" | "listening" | "thinking" | "working" | "searching" | "composing" | "solving";

export const ORB_STATES: readonly OrbState[] = ["breathing", "connecting", "listening", "thinking", "working", "searching", "composing", "solving"];

/** What each state says, for a label when the text beside the orb does not. */
export const ORB_LABELS: Record<OrbState, string> = {
  breathing: "waiting",
  connecting: "starting",
  listening: "listening",
  thinking: "thinking",
  working: "working",
  searching: "looking it up",
  composing: "writing",
  solving: "solving",
};

/** The orb's colours: the board's light (cyan into periwinkle) on near-white ink. */
export const ORB_INK = { core: "#e6fbff", accent: "#00e1ff", info: "#8c9eff" } as const;

/** The canvas calls the engine makes: a `CanvasRenderingContext2D`, or a recorder in tests. */
export interface OrbCanvas {
  globalAlpha: number;
  globalCompositeOperation: string;
  lineWidth: number;
  lineCap: CanvasLineCap;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  fillStyle: string | CanvasGradient | CanvasPattern;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number, ccw?: boolean): void;
  closePath(): void;
  stroke(): void;
  fill(): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient;
  createConicGradient?(start: number, x: number, y: number): CanvasGradient;
}

export interface OrbFrame {
  state: OrbState;
  /** The state's own clock, seconds. */
  t: number;
  /** The side of the square the orb fills, in the canvas's units. */
  size: number;
  /** Where the pointer is, -1..1 on each axis from the orb's centre: the core turns toward it and the rings shift. */
  tilt?: { x: number; y: number };
  /** The voice's level, 0..1: the glow brightens, the waveform grows. */
  level?: number;
  /** The whole frame's opacity. */
  alpha?: number;
}

/** The frame a still orb holds: far enough in for every state to show its shape. */
export const STILL_T = 1.9;

const TAU = Math.PI * 2;
/** Under this size (in the canvas's units, before pixel density) the orb drops its finer parts: a 20px orb at 2x is 40 units. */
const SMALL = 56;

type Vec = [number, number, number];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (p: number) => {
  const c = clamp01(p);
  return c * c * (3 - 2 * c);
};
/** A number in 0..1 from an integer, the same every frame: the jitters of `solving`. */
export function hash(n: number): number {
  const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const rgbaCache = new Map<string, string>();
/** `#rrggbb` at an alpha, as rgba(); cached, since a frame asks for the same few hundred times. */
export function rgba(hex: string, a: number): string {
  const al = Math.round(clamp01(a) * 1000) / 1000;
  const key = `${hex}${al}`;
  let s = rgbaCache.get(key);
  if (!s) {
    const n = parseInt(hex.slice(1), 16);
    s = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${al})`;
    rgbaCache.set(key, s);
  }
  return s;
}

const fibCache = new Map<number, Vec[]>();
/** `n` points spread evenly over the unit sphere. */
export function sphere(n: number): Vec[] {
  let pts = fibCache.get(n);
  if (!pts) {
    pts = [];
    const g = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      pts.push([Math.cos(g * i) * r, y, Math.sin(g * i) * r]);
    }
    fibCache.set(n, pts);
  }
  return pts;
}

/** A rotation: yaw about Y, then pitch about X. */
interface Rot {
  ca: number;
  sa: number;
  cb: number;
  sb: number;
}
const rotation = (yaw: number, pitch: number): Rot => ({ ca: Math.cos(yaw), sa: Math.sin(yaw), cb: Math.cos(pitch), sb: Math.sin(pitch) });
function turn(p: Vec, r: Rot): Vec {
  const x = p[0] * r.ca + p[2] * r.sa;
  const z = -p[0] * r.sa + p[2] * r.ca;
  return [x, p[1] * r.cb - z * r.sb, p[1] * r.sb + z * r.cb];
}

/** A polyline on the sphere, drawn in two passes: the part facing us bright, the part behind faint. */
function strokeDepth(ctx: OrbCanvas, pts: Vec[], cx: number, cy: number, r: number, color: string, front: number, back: number, width: number, closed: boolean) {
  ctx.lineWidth = width;
  for (const side of [false, true]) {
    ctx.strokeStyle = rgba(color, side ? front : back);
    ctx.beginPath();
    let open = false;
    const n = closed ? pts.length + 1 : pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i % pts.length]!;
      const facing = p[2] >= 0;
      const x = cx + p[0] * r;
      const y = cy + p[1] * r;
      if (facing === side) {
        if (open) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        open = true;
      } else if (open) {
        ctx.lineTo(x, y);
        open = false;
      }
    }
    ctx.stroke();
  }
}

function dot(ctx: OrbCanvas, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function ring(ctx: OrbCanvas, cx: number, cy: number, r: number, a0: number, a1: number, width: number, color: string) {
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, r, a0, a1);
  ctx.stroke();
}

/** How a state tunes the shared parts: the pace of the rings, the glow, and how bright the arcs are. */
interface Tune {
  spin: number;
  yaw: number;
  glow: number;
  arcs: number;
}
const TUNES: Record<OrbState, Tune> = {
  breathing: { spin: 0.18, yaw: 0.12, glow: 0.7, arcs: 0.55 },
  connecting: { spin: 0.5, yaw: 0.35, glow: 0.6, arcs: 0.5 },
  listening: { spin: 0.45, yaw: 0.25, glow: 1, arcs: 0.8 },
  thinking: { spin: 0.7, yaw: 0.55, glow: 1, arcs: 0.9 },
  working: { spin: 1, yaw: 0.8, glow: 1, arcs: 1 },
  searching: { spin: 0.6, yaw: 0.4, glow: 0.9, arcs: 0.8 },
  composing: { spin: 0.35, yaw: 0.3, glow: 1, arcs: 0.7 },
  solving: { spin: 0.4, yaw: 0.45, glow: 0.9, arcs: 1 },
};

/** The rings, from the core out: radius, width and base alpha as a share of the orb, and the arcs each carries (start and length in turns). */
const RINGS = [
  { r: 0.6, w: 0.0045, a: 0.78, dir: 1, arcs: [[0, 0.16], [0.42, 0.07], [0.7, 0.04]] as [number, number][] },
  { r: 0.79, w: 0.0032, a: 0.55, dir: -1, arcs: [[0.1, 0.28], [0.55, 0.06]] as [number, number][] },
  { r: 0.96, w: 0.0024, a: 0.45, dir: 1, arcs: [[0, 0.05], [0.33, 0.05], [0.66, 0.05]] as [number, number][] },
];

/** How a state moves the filaments: how far they bend, how fast, and how far apart they drift. */
interface Flow {
  amp: number;
  speed: number;
  spread: number;
  /** How many bright stretches run along the strand, and how fast. */
  runners: number;
  run: number;
  /** Breaths a second, and how deep: the strand swells, opens and brightens on the way in, gathers on the way out. */
  rate: number;
  depth: number;
}
const FLOWS: Record<OrbState, Flow> = {
  breathing: { amp: 0.08, speed: 0.3, spread: 0.3, runners: 0, run: 0, rate: 0.17, depth: 1 },
  connecting: { amp: 0.1, speed: 0.6, spread: 0.35, runners: 0, run: 0, rate: 0.3, depth: 0.6 },
  listening: { amp: 0.07, speed: 0.7, spread: 0.3, runners: 0, run: 0, rate: 0.22, depth: 0.7 },
  thinking: { amp: 0.17, speed: 1, spread: 0.6, runners: 1, run: 0.25, rate: 0.38, depth: 0.6 },
  working: { amp: 0.13, speed: 1.4, spread: 0.5, runners: 4, run: 0.6, rate: 0.45, depth: 0.5 },
  searching: { amp: 0.11, speed: 0.8, spread: 0.45, runners: 0, run: 0, rate: 0.28, depth: 0.6 },
  composing: { amp: 0.1, speed: 0.9, spread: 0.4, runners: 2, run: 0.35, rate: 0.26, depth: 0.6 },
  solving: { amp: 0.12, speed: 0.7, spread: 0.45, runners: 0, run: 0, rate: 0.3, depth: 0.5 },
};

/** The filaments: `shown` of `n` closed loops, each a circle bent by three slow waves out of step with its neighbours',
 *  tilted a little apart from them, so together they read as one living strand that twists and breathes. */
function filaments(ctx: OrbCanvas, cx: number, cy: number, r: number, t: number, flow: Flow, level: number, n: number, shown: number, pts: number, width: number, alpha: number, rot: Rot, scramble: number, breath: number) {
  const open = 1 + flow.depth * (breath - 0.5);
  for (let i = 0; i < shown; i++) {
    const f = n === 1 ? 0 : i / (n - 1) - 0.5;
    // Each filament at its own pace, a little out of step with the rest, as living things are.
    const s = flow.speed * (0.75 + 0.5 * hash(i + 17));
    const spread = flow.spread * (1 + 0.8 * scramble) * (0.7 + 0.6 * open - 0.3);
    const tilt = rotation(f * spread * 2.4 + t * 0.12 * s + Math.sin(t * 0.21 + i * 0.7) * 0.15, 0.55 + f * spread * 1.8 + Math.sin(t * 0.33 + i) * 0.12);
    const ph = i * 0.42 + scramble * hash(i) * 3;
    const amp = (flow.amp + 0.24 * level + 0.12 * scramble) * open;
    const curve: Vec[] = [];
    for (let j = 0; j < pts; j++) {
      const a = (j / pts) * TAU;
      const k = 1 + amp * (0.55 * Math.sin(2 * a + t * s * 1.3 + ph) + 0.3 * Math.sin(3 * a - t * s * 0.9 + ph * 1.7) + 0.15 * Math.sin(5 * a + t * s * 2.1 - ph));
      const z = amp * 0.9 * Math.sin(3 * a + t * s + ph * 0.6);
      curve.push(turn(turn([Math.cos(a) * k, Math.sin(a) * k, z], tilt), rot));
    }
    // The middle of the strand brightest, its edges fading out.
    const mid = 1 - Math.min(1, Math.abs(f) * 1.6);
    strokeDepth(ctx, curve, cx, cy, r, i % 3 === 2 ? ORB_INK.info : ORB_INK.accent, alpha * (0.18 + 0.42 * mid) * (0.75 + 0.5 * flow.depth * breath), alpha * (0.05 + 0.08 * mid), width, true);
    // Light running along the strand: on the filaments nearest its middle, a bright stretch fading behind.
    const lane = Math.round((n - 1) / 2 + (i % 2 ? 1 : -1) * Math.ceil(i / 2));
    if (flow.runners && i < flow.runners * 2 && i % 2 === 0 && lane >= 0 && lane < shown) {
      const dir = (i / 2) % 2 ? -1 : 1;
      const head = Math.floor((((t * flow.run * (1 + 0.6 * level) * dir + hash(i + 5)) % 1) + 1) * pts) % pts;
      const tail = Math.round(pts * 0.22);
      for (let k = 0; k < tail; k++) {
        const fade = 1 - k / tail;
        const seg = [curve[(head - dir * (k + 1) + pts * 2) % pts]!, curve[(head - dir * k + pts * 2) % pts]!];
        strokeDepth(ctx, seg, cx, cy, r, ORB_INK.core, alpha * 0.9 * fade, alpha * 0.2 * fade, width * (1.8 - fade * 0.2 - 0.8 * (1 - fade)), false);
      }
    }
  }
}

/** Paints one frame. `ctx` is cleared and transformed by the caller; the orb fills the square `size`. */
export function drawOrb(ctx: OrbCanvas, frame: OrbFrame): void {
  const { state, t, size } = frame;
  const alpha = clamp01(frame.alpha ?? 1);
  if (alpha <= 0 || !(size > 0)) return;
  const level = clamp01(frame.level ?? 0);
  const tx = frame.tilt ? Math.max(-1, Math.min(1, frame.tilt.x)) : 0;
  const ty = frame.tilt ? Math.max(-1, Math.min(1, frame.tilt.y)) : 0;
  const small = size < SMALL;
  const R = size / 2;
  const cx = R;
  const cy = R;
  const tune = TUNES[state];
  // One hairline: about a CSS pixel on a large orb, never under 1.4 units, so a 20px orb on a 2x screen still has visible lines.
  const px = Math.max(1.4, size / 300);

  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "butt";

  // The breath: in every state, at the state's own rate; the glow under everything swells with it and with the voice.
  const flow = FLOWS[state];
  const breath = breathOf(t * flow.rate);
  const glowA = (small ? 0.26 : 0.14 + 0.2 * breath * flow.depth) * tune.glow * (1 + 1.2 * level);
  const glowR = R * (0.58 + 0.12 * breath * flow.depth + 0.08 * level);
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowR);
  grad.addColorStop(0, rgba(ORB_INK.accent, glowA * alpha));
  grad.addColorStop(0.55, rgba(ORB_INK.accent, glowA * 0.35 * alpha));
  grad.addColorStop(1, rgba(ORB_INK.info, 0));
  ctx.globalAlpha = 1;
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, glowR, 0, TAU);
  ctx.fill();

  ctx.globalAlpha = alpha;

  // Connecting: how much of the core and the rings exist yet, over a cycle.
  const CONNECT_T = 3.2;
  const cp = state === "connecting" ? (t % CONNECT_T) / CONNECT_T : 1;
  // Connecting: the rings start faint and the filaments come in as the nodes wire up; nothing goes dark between cycles.
  const built = state === "connecting" ? 0.45 + 0.55 * smooth((cp - 0.2) / 0.6) : 1;

  // The core: fine filaments, closed loops that bend, breathe and drift apart at the state's pace, turned toward the pointer.
  const coreR = R * (small ? 0.44 : 0.38) * (1 + 0.05 * level) * (1 + 0.16 * flow.depth * (breath - 0.5));
  const rot = rotation(tx * 0.7, ty * 0.5);
  const solvingSnap = state === "solving" ? snapOf(t) : null;
  const n = small ? 4 : 18;
  const shown = state === "connecting" ? Math.max(1, Math.ceil(n * clamp01(cp * 1.4))) : n;
  const glint = solvingSnap ? 1 + 0.6 * solvingSnap.flash : 1;
  filaments(ctx, cx, cy, coreR, t, flow, level, n, shown, small ? 40 : 140, px * (small ? 0.8 : 0.6), (small ? 1.6 : 1) * built * glint, rot, solvingSnap?.scramble ?? 0, breath);

  // Large: a hairline just outside the core with a short arc turning the other way, so the HUD reads from the core out.
  if (!small) {
    const r = R * 0.49;
    const a0 = -t * tune.spin * 0.08 * TAU;
    const ox = cx + tx * R * 0.015;
    const oy = cy + ty * R * 0.015;
    ring(ctx, ox, oy, r, 0, TAU, px * 0.5, rgba(ORB_INK.info, 0.22 * built));
    ring(ctx, ox, oy, r, a0, a0 + TAU * 0.12, px * 0.8, rgba(ORB_INK.info, 0.5 * built));
    ring(ctx, ox, oy, r, a0 + Math.PI, a0 + Math.PI + TAU * 0.04, px * 0.8, rgba(ORB_INK.info, 0.5 * built));
  }

  // The rings: a faint full circle, the arcs turning on it, and ticks on the middle one; each shifts with the pointer.
  const WAVE_T = state === "listening";
  for (let k = 0; k < RINGS.length; k++) {
    const spec = RINGS[k]!;
    if (small && k === 1) continue;
    // Small: the inner ring sits further out, with room for the core; the outer one is a faint edge.
    const r = R * (small ? (k === 0 ? 0.74 : 0.96) : spec.r);
    const ox = cx + tx * R * 0.03 * (k + 1);
    const oy = cy + ty * R * 0.03 * (k + 1);
    const w = small ? px * (k === 0 ? 1.1 : 0.6) : Math.max(px * 0.8, size * spec.w);
    const ringA = (small && k === 0 ? 1 : spec.a) * tune.arcs * built;
    const spinA = t * tune.spin * spec.dir * (0.9 - 0.25 * k) * TAU * 0.12;
    if (k === 0 && WAVE_T) {
      waveRing(ctx, ox, oy, r, t, level, w, rgba(ORB_INK.accent, 0.8), small ? 36 : 96);
      continue;
    }
    ring(ctx, ox, oy, r, 0, TAU, px * 0.5, rgba(ORB_INK.info, ringA * 0.28));
    const snap = solvingSnap && k === 0 ? solvingSnap : null;
    const color = k === 1 ? ORB_INK.info : ORB_INK.accent;
    if (snap) {
      // Solving: six segments that drift out of line, then click back; a flash when they do.
      const n = 8;
      for (let i = 0; i < n; i++) {
        const base = (i / n) * TAU + spinA;
        const seed = i * 3 + k * 11 + snap.cycle * 7;
        const jitter = (hash(seed) - 0.5) * 2 * snap.scramble;
        const out = (hash(seed + 50) - 0.5) * R * 0.22 * snap.scramble;
        const a0 = base + jitter;
        const dim = 1 - 0.45 * snap.scramble;
        ring(ctx, ox, oy, r + out, a0, a0 + TAU * 0.09, w * (1 + 0.6 * snap.flash), rgba(color, Math.min(1, ringA * dim * (1 + 0.6 * snap.flash) + 0.35 * snap.flash)));
      }
    } else {
      for (const [s, len] of spec.arcs) {
        const a0 = s * TAU + spinA;
        ring(ctx, ox, oy, r, a0, a0 + len * TAU, w, rgba(color, Math.min(1, ringA + 0.3 * level)));
      }
    }
    if (k === 1 && !small) {
      const n = 48;
      ctx.lineWidth = px * 0.5;
      ctx.strokeStyle = rgba(ORB_INK.core, ringA * 0.6);
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU - spinA * 0.5;
        const len = r * (i % 6 === 0 ? 0.05 : 0.022);
        ctx.moveTo(ox + Math.cos(a) * (r - len), oy + Math.sin(a) * (r - len));
        ctx.lineTo(ox + Math.cos(a) * r, oy + Math.sin(a) * r);
      }
      ctx.stroke();
    }
  }

  // Solving's click: a bright ring that leaves the inner ring and fades as it widens.
  if (solvingSnap && solvingSnap.flash > 0) {
    const f = solvingSnap.flash;
    ring(ctx, cx, cy, R * (0.6 + 0.3 * (1 - f)), 0, TAU, px, rgba(ORB_INK.core, 0.5 * f));
  }
  switch (state) {
    case "connecting":
      connecting(ctx, cx, cy, R, cp, small, px);
      break;
    case "thinking":
      thinking(ctx, cx, cy, R, t, small, px);
      break;
    case "searching":
      sweep(ctx, cx, cy, R, t, small);
      break;
    default:
      break;
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}

/** A breath at phase `p` (in breaths): 0 out, 1 in; in over two fifths, out slower, then a short rest. */
export function breathOf(p: number): number {
  const f = ((p % 1) + 1) % 1;
  if (f < 0.4) return (1 - Math.cos((Math.PI * f) / 0.4)) / 2;
  if (f < 0.88) return (1 + Math.cos((Math.PI * (f - 0.4)) / 0.48)) / 2;
  return 0;
}

/** Solving's cycle: the segments drift apart over the first half, hold, then snap back with a flash. */
export function snapOf(t: number): { cycle: number; scramble: number; flash: number } {
  const T = 2.4;
  const cycle = Math.floor(t / T);
  const p = (t % T) / T;
  const scramble = p < 0.45 ? smooth(p / 0.45) : p < 0.72 ? 1 : 1 - Math.pow(clamp01((p - 0.72) / 0.14), 3) * 1;
  const back = p >= 0.86 ? 0 : scramble;
  const flash = p >= 0.84 ? Math.max(0, 1 - (p - 0.84) / 0.16) : 0;
  return { cycle, scramble: back, flash };
}

/** Listening: the inner ring as a waveform that rolls round it, taller with the voice. */
function waveRing(ctx: OrbCanvas, cx: number, cy: number, r: number, t: number, level: number, w: number, color: string, n: number) {
  const amp = r * (0.035 + 0.13 * level);
  ctx.lineWidth = w;
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * TAU;
    const env = 0.45 + 0.55 * Math.sin(a * 3 - t * 1.3);
    const rr = r + amp * Math.sin(a * 14 - t * 9) * env;
    const x = cx + Math.cos(a) * rr;
    const y = cy + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.lineCap = "butt";
}

/** Connecting: nodes light up one by one, scattered round the middle ring, each wiring itself to the last; the whole fades once wired. */
function connecting(ctx: OrbCanvas, cx: number, cy: number, R: number, p: number, small: boolean, px: number) {
  const n = small ? 5 : 9;
  const r = R * (small ? 0.72 : 0.79);
  const fade = p > 0.88 ? 1 - (p - 0.88) / 0.12 : 1;
  const wiring = clamp01(p / 0.6);
  const at = (i: number): [number, number] => {
    // Each node at its own angle and a little in or out, so the wiring is a constellation, not a polygon.
    const a = i * 2.39996 + p * 0.3;
    const rr = r * (0.82 + 0.3 * hash(i * 7 + 2));
    return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];
  };
  ctx.lineWidth = px * 0.7;
  for (let i = 0; i < n; i++) {
    const on = clamp01((wiring * n - i) * 1.5);
    if (on <= 0) continue;
    const [x, y] = at(i);
    const rad = Math.max(px, R * 0.008);
    dot(ctx, x, y, rad * (0.8 + 0.4 * on), rgba(ORB_INK.core, on * fade));
    if (i === 0) continue;
    const link = clamp01(wiring * n - i + 0.4);
    // Wired to the nearest node already lit, so the lines run round the ring rather than across the core.
    let lx = 0;
    let ly = 0;
    let best = Number.POSITIVE_INFINITY;
    for (let j = 0; j < i; j++) {
      const [jx, jy] = at(j);
      const d = (jx - x) ** 2 + (jy - y) ** 2;
      if (d < best) {
        best = d;
        lx = jx;
        ly = jy;
      }
    }
    ctx.strokeStyle = rgba(ORB_INK.accent, 0.6 * fade);
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(lx + (x - lx) * link, ly + (y - ly) * link);
    ctx.stroke();
  }
}

/** Thinking: short dashes of thought run round the rings in both directions, out of step, while the filaments twist. */
function thinking(ctx: OrbCanvas, cx: number, cy: number, R: number, t: number, small: boolean, px: number) {
  const lanes = small ? [{ r: 0.74, n: 3, v: 1.1 }] : [{ r: 0.6, n: 4, v: 1.1 }, { r: 0.79, n: 3, v: -0.75 }, { r: 0.96, n: 5, v: 0.5 }];
  ctx.lineCap = "round";
  for (const lane of lanes) {
    const r = R * lane.r;
    for (let i = 0; i < lane.n; i++) {
      const a0 = t * lane.v + (i / lane.n) * TAU + Math.sin(t * 0.7 + i) * 0.4;
      const len = 0.03 + 0.03 * (0.5 + 0.5 * Math.sin(t * 2.3 + i * 1.7));
      ring(ctx, cx, cy, r, a0, a0 + len * (small ? 2 : 1) * TAU, px * (small ? 1.8 : 1.4), rgba(ORB_INK.core, small ? 0.95 : 0.75));
    }
  }
  ctx.lineCap = "butt";
}

/** Searching: a radar sweep round the outer band, its wake fading behind it (a conic gradient where the canvas has one). */
function sweep(ctx: OrbCanvas, cx: number, cy: number, R: number, t: number, small: boolean) {
  const head = -t * 2.2;
  const r0 = R * (small ? 0.62 : 0.84);
  const r1 = R * 0.95;
  const span = 1.2;
  const rm = (r0 + r1) / 2;
  ctx.lineWidth = r1 - r0;
  if (ctx.createConicGradient) {
    // The gradient runs clockwise from the head: bright at the head, nothing a span later.
    const g = ctx.createConicGradient(head, cx, cy);
    g.addColorStop(0, rgba(ORB_INK.accent, 0.5));
    g.addColorStop(span / TAU, rgba(ORB_INK.accent, 0));
    g.addColorStop(1, rgba(ORB_INK.accent, 0));
    ctx.strokeStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, rm, head, head + span + 0.02);
    ctx.stroke();
  } else {
    const steps = small ? 6 : 12;
    for (let i = 0; i < steps; i++) {
      ctx.strokeStyle = rgba(ORB_INK.accent, 0.3 * (1 - i / steps) ** 2);
      ctx.beginPath();
      ctx.arc(cx, cy, rm, head + (i / steps) * span, head + ((i + 1) / steps) * span + 0.01);
      ctx.stroke();
    }
  }
  // The leading edge.
  ctx.lineWidth = Math.max(1, R * 0.005);
  ctx.strokeStyle = rgba(ORB_INK.core, 0.85);
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(head) * r0, cy + Math.sin(head) * r0);
  ctx.lineTo(cx + Math.cos(head) * r1, cy + Math.sin(head) * r1);
  ctx.stroke();
}
