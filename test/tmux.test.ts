import { describe, expect, it } from "vitest";
import { LIST_FORMAT, parsePanes } from "../src/adapters/tmux.ts";

describe("the tmux session list", () => {
  it("asks for printable separators only, so a bare locale cannot turn them into `_`", () => {
    expect(LIST_FORMAT).not.toMatch(/[\t\x00-\x1f]/);
    expect(LIST_FORMAT.endsWith("#{session_name}")).toBe(true);
  });

  it("reads each session's name, whether its pane is dead and its exit status", () => {
    const m = parsePanes("0||sf-6d023173\n1|143|sf-7c677eff\n0||hr|a\n");
    expect(m.get("sf-6d023173")).toEqual({ dead: false, exitStatus: null });
    expect(m.get("sf-7c677eff")).toEqual({ dead: true, exitStatus: 143 });
    expect(m.get("hr|a")).toEqual({ dead: false, exitStatus: null });
    expect(parsePanes("").size).toBe(0);
  });
});
