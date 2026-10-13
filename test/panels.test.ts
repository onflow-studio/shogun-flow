import { describe, expect, it } from "vitest";
import { clampWidth, nudgeWidth, PANEL_STEP, parsePanelWidth } from "../src/web/panels.ts";

const bounds = { min: 300, max: 720 };

describe("resizable panels", () => {
  it("clamps a dragged width to the panel's bounds, in whole pixels", () => {
    expect(clampWidth(410.6, bounds)).toBe(411);
    expect(clampWidth(100, bounds)).toBe(300);
    expect(clampWidth(5000, bounds)).toBe(720);
  });

  it("reads a kept width back only when it is a number inside the bounds; anything else is the panel's default", () => {
    expect(parsePanelWidth("480", bounds)).toBe(480);
    expect(parsePanelWidth("480.4", bounds)).toBe(480);
    expect(parsePanelWidth(null, bounds)).toBeNull();
    expect(parsePanelWidth("", bounds)).toBeNull();
    expect(parsePanelWidth("abc", bounds)).toBeNull();
    expect(parsePanelWidth("10", bounds)).toBeNull();
    expect(parsePanelWidth("9000", bounds)).toBeNull();
  });

  it("nudges a step from the kept width, or from the default when nothing is kept, and stops at the bounds", () => {
    expect(nudgeWidth(400, 1, bounds, 420)).toBe(400 + PANEL_STEP);
    expect(nudgeWidth(400, -1, bounds, 420)).toBe(400 - PANEL_STEP);
    expect(nudgeWidth(null, 1, bounds, 420)).toBe(420 + PANEL_STEP);
    expect(nudgeWidth(710, 1, bounds, 420)).toBe(720);
    expect(nudgeWidth(305, -1, bounds, 420)).toBe(300);
  });
});
