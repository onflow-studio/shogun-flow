import { describe, expect, it } from "vitest";
import { arrowSprite, isMac, type JarvisMood, LEVEL_SWELL, MAC_ARROW, orbOf, paceOf, reachFor, smoothLevel, swellOf } from "../src/web/JarvisOrb.tsx";

describe("orbOf", () => {
  it("draws each mood as the state documented to mean it", () => {
    const states: Record<JarvisMood, string> = {
      off: "breathing",
      paused: "breathing",
      connecting: "connecting",
      listening: "listening",
      thinking: "breathing",
      looking: "searching",
      acting: "working",
      speaking: "composing",
    };
    for (const [mood, state] of Object.entries(states)) expect(orbOf(mood as JarvisMood).state, mood).toBe(state);
  });

  it("holds off still and faint, slows and dims paused, and runs the rest in full", () => {
    expect(orbOf("off")).toEqual({ state: "breathing", speed: 0, opacity: 0.3, still: true });
    expect(orbOf("paused")).toEqual({ state: "breathing", speed: 0.5, opacity: 0.6, still: false });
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

describe("gravity", () => {
  it("is felt further around a larger orb, within bounds", () => {
    expect(reachFor(100)).toBe(90);
    expect(reachFor(400)).toBe(160);
    expect(reachFor(640)).toBe(256);
    expect(reachFor(2000)).toBe(260);
  });

  it("shows the arrow on a Mac only", () => {
    expect(isMac({ platform: "MacIntel", maxTouchPoints: 0 })).toBe(true);
    expect(isMac({ userAgentData: { platform: "macOS" } })).toBe(true);
    expect(isMac({ platform: "MacIntel", maxTouchPoints: 5 })).toBe(false);
    expect(isMac({ platform: "Win32" })).toBe(false);
    expect(isMac({ userAgentData: { platform: "Linux" }, platform: "MacIntel" })).toBe(false);
    expect(isMac(undefined)).toBe(false);
  });

  it("draws the arrow at the screen's density, clicking where the system's does", () => {
    const sprite = arrowSprite(2);
    expect(sprite).toMatchObject({ width: MAC_ARROW.width, height: MAC_ARROW.height, hotX: 5, hotY: 5 });
    const svg = decodeURIComponent(sprite.src.replace("data:image/svg+xml,", ""));
    expect(svg).toContain(`width="${MAC_ARROW.width * 2}"`);
    expect(svg).toContain(`viewBox="0 0 ${MAC_ARROW.width} ${MAC_ARROW.height}"`);
    expect(decodeURIComponent(arrowSprite(5).src)).toContain(`width="${MAC_ARROW.width * 3}"`);
    // The arrow's tip is the click point.
    expect(MAC_ARROW.path.startsWith(`M${MAC_ARROW.hotX} `)).toBe(true);
  });
});
