import { describe, expect, it } from "vitest";
import { breathOf, drawOrb, hash, ORB_LABELS, ORB_STATES, type OrbCanvas, rgba, snapOf, sphere, STILL_T } from "../src/web/orb.ts";

/** A canvas that counts what a frame asks of it. */
function recorder() {
  const calls = { stroke: 0, fill: 0, arc: 0, lineTo: 0 };
  const ctx: OrbCanvas = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    lineWidth: 1,
    lineCap: "butt",
    strokeStyle: "",
    fillStyle: "",
    beginPath() {},
    moveTo() {},
    lineTo() {
      calls.lineTo++;
    },
    arc() {
      calls.arc++;
    },
    closePath() {},
    stroke() {
      calls.stroke++;
    },
    fill() {
      calls.fill++;
    },
    createRadialGradient: () => ({ addColorStop() {} }) as unknown as CanvasGradient,
  };
  return { ctx, calls };
}

describe("the orb", () => {
  it("paints every state at every size the board uses, and leaves the canvas as it found it", () => {
    for (const state of ORB_STATES) {
      for (const size of [28, 40, 96, 128, 320, 1280]) {
        const { ctx, calls } = recorder();
        drawOrb(ctx, { state, t: STILL_T, size });
        expect(calls.stroke + calls.fill, `${state} at ${size}`).toBeGreaterThan(10);
        expect(ctx.globalAlpha).toBe(1);
        expect(ctx.globalCompositeOperation).toBe("source-over");
      }
    }
  });

  it("draws nothing at no size or no opacity", () => {
    for (const frame of [{ size: 0 }, { size: 128, alpha: 0 }]) {
      const { ctx, calls } = recorder();
      drawOrb(ctx, { state: "working", t: 1, ...frame });
      expect(calls.stroke + calls.fill).toBe(0);
    }
  });

  it("does less at a small size than a large one", () => {
    const small = recorder();
    const large = recorder();
    drawOrb(small.ctx, { state: "composing", t: 2, size: 40 });
    drawOrb(large.ctx, { state: "composing", t: 2, size: 320 });
    expect(small.calls.lineTo).toBeLessThan(large.calls.lineTo / 2);
  });

  it("takes a tilt and a level out of range without complaint", () => {
    const { ctx, calls } = recorder();
    drawOrb(ctx, { state: "listening", t: 3, size: 128, tilt: { x: 9, y: -9 }, level: 4 });
    expect(calls.stroke).toBeGreaterThan(0);
  });

  it("names every state", () => {
    for (const state of ORB_STATES) expect(ORB_LABELS[state]).toBeTruthy();
  });
});

describe("the pieces", () => {
  it("spreads points over the sphere, and keeps them", () => {
    const pts = sphere(50);
    expect(pts).toHaveLength(50);
    for (const [x, y, z] of pts) expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
    expect(sphere(50)).toBe(pts);
  });

  it("writes a colour at an alpha, clamped", () => {
    expect(rgba("#00e1ff", 0.5)).toBe("rgba(0,225,255,0.5)");
    expect(rgba("#ffffff", 2)).toBe("rgba(255,255,255,1)");
    expect(rgba("#000000", -1)).toBe("rgba(0,0,0,0)");
  });

  it("hashes to 0..1, the same each time", () => {
    for (let i = 0; i < 100; i++) {
      const h = hash(i);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(1);
      expect(hash(i)).toBe(h);
    }
  });

  it("breathes in, out more slowly, then rests", () => {
    expect(breathOf(0)).toBe(0);
    expect(breathOf(0.4)).toBeCloseTo(1, 6);
    expect(breathOf(0.2)).toBeCloseTo(0.5, 6);
    expect(breathOf(0.64)).toBeCloseTo(0.5, 6);
    expect(breathOf(0.95)).toBe(0);
    expect(breathOf(1.4)).toBeCloseTo(1, 6);
    expect(breathOf(-0.6)).toBeCloseTo(1, 6);
  });

  it("solving scrambles, holds, then snaps back with a flash", () => {
    expect(snapOf(0).scramble).toBe(0);
    expect(snapOf(1.4).scramble).toBe(1);
    expect(snapOf(1.4).flash).toBe(0);
    expect(snapOf(2.1).scramble).toBe(0);
    expect(snapOf(2.1).flash).toBeGreaterThan(0);
    expect(snapOf(2.5).cycle).toBe(1);
  });
});
