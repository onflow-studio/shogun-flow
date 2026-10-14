import { describe, expect, it } from "vitest";
import { type JarvisMood, LEVEL_SWELL, orbOf, paceOf, reachFor, smoothLevel, swellOf, tiltFor } from "../src/web/JarvisOrb.tsx";

describe("orbOf", () => {
  it("draws each mood as the state documented to mean it", () => {
    const states: Record<JarvisMood, string> = {
      off: "breathing",
      paused: "breathing",
      connecting: "connecting",
      listening: "listening",
      thinking: "thinking",
      looking: "searching",
      acting: "working",
      speaking: "composing",
    };
    for (const [mood, state] of Object.entries(states)) expect(orbOf(mood as JarvisMood).state, mood).toBe(state);
  });

  it("holds off still and faint, slows and dims paused, and runs the rest in full", () => {
    expect(orbOf("off")).toEqual({ state: "breathing", speed: 0, opacity: 0.4, still: true });
    expect(orbOf("paused")).toEqual({ state: "breathing", speed: 0.5, opacity: 0.75, still: false });
    for (const mood of ["connecting", "listening", "thinking", "looking", "acting", "speaking"] as const) {
      expect(orbOf(mood), mood).toMatchObject({ speed: 1, opacity: 1, still: false });
    }
  });
});

describe("the voice's level", () => {
  it("rises quickly and falls slowly", () => {
    const up = smoothLevel(0, 1, 0.05);
    const down = 1 - smoothLevel(1, 0, 0.05);
    expect(up).toBeGreaterThan(0.5);
    expect(down).toBeLessThan(0.25);
    expect(down).toBeGreaterThan(0);
  });

  it("settles on the level it is given, and never leaves 0..1", () => {
    let v = 0;
    for (let i = 0; i < 200; i++) v = smoothLevel(v, 0.4, 1 / 60);
    expect(v).toBeCloseTo(0.4, 3);
    expect(smoothLevel(0.5, 7, 10)).toBeCloseTo(1, 5);
    expect(smoothLevel(0.5, -3, 10)).toBeCloseTo(0, 5);
  });

  it("reads nonsense as silence and no time as no change", () => {
    expect(smoothLevel(0.5, Number.NaN, 10)).toBeCloseTo(0, 5);
    expect(smoothLevel(0.3, 1, 0)).toBe(0.3);
  });

  it("quickens a moving orb and never a still one", () => {
    expect(paceOf(orbOf("speaking"), 0)).toBe(1);
    expect(paceOf(orbOf("speaking"), 1)).toBeCloseTo(2.5);
    expect(paceOf(orbOf("paused"), 1)).toBeCloseTo(1.25);
    expect(paceOf(orbOf("off"), 1)).toBe(0);
  });

  it("swells the orb a little at most", () => {
    expect(swellOf(0)).toBe(1);
    expect(swellOf(1)).toBeCloseTo(1 + LEVEL_SWELL);
    expect(swellOf(5)).toBeCloseTo(1 + LEVEL_SWELL);
    expect(LEVEL_SWELL).toBeLessThanOrEqual(0.04);
  });
});

describe("the pointer", () => {
  it("is felt further around a larger orb, within bounds", () => {
    expect(reachFor(100)).toBe(90);
    expect(reachFor(400)).toBe(160);
    expect(reachFor(640)).toBe(256);
    expect(reachFor(2000)).toBe(260);
  });

  it("tilts the orb toward the pointer, fully at its edge, fading out past its reach", () => {
    const box = { left: 100, top: 100, width: 200, height: 200 };
    expect(tiltFor(200, 200, box, 100)).toEqual({ x: 0, y: 0 });
    expect(tiltFor(250, 200, box, 100)).toEqual({ x: 0.5, y: 0 });
    expect(tiltFor(300, 200, box, 100)).toEqual({ x: 1, y: 0 });
    expect(tiltFor(200, 350, box, 100)).toEqual({ x: 0, y: 0.5 });
    expect(tiltFor(400, 200, box, 100)).toEqual({ x: 0, y: 0 });
    expect(tiltFor(401, 200, box, 100)).toBeNull();
    expect(tiltFor(0, 0, { ...box, width: 0, height: 0 }, 100)).toBeNull();
  });
});
