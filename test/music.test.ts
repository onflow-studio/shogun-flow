import { describe, expect, it } from "vitest";
import { holdMusic, type MusicDeps } from "../src/music.ts";

function mac(running: boolean) {
  const opened: string[] = [];
  const deps: MusicDeps = { running: async (name) => running && name === "Radio Flow", open: async (link) => void opened.push(link) };
  return { deps, opened };
}

describe("the music held for a talk", () => {
  it("holds Radio Flow at a talk's start and lets it go at its end", async () => {
    const m = mac(true);
    expect(await holdMusic(true, m.deps, "darwin")).toBe(true);
    expect(await holdMusic(false, m.deps, "darwin")).toBe(true);
    expect(m.opened).toEqual(["radio-flow://hold", "radio-flow://release"]);
  });

  it("never opens the link while Radio Flow is not running, which would start it, nor off a Mac", async () => {
    const off = mac(false);
    expect(await holdMusic(true, off.deps, "darwin")).toBe(false);
    const linux = mac(true);
    expect(await holdMusic(true, linux.deps, "linux")).toBe(false);
    expect([...off.opened, ...linux.opened]).toEqual([]);
  });
});
