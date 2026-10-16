import { describe, expect, it } from "vitest";
import { micLabel } from "../src/web/Jarvis.tsx";

describe("the microphone picker", () => {
  it("names a microphone without its USB ids, or by its place when the browser gives no name", () => {
    expect(micLabel({ label: "Acme Cam (1532:0e06)" }, 0)).toBe("Acme Cam");
    expect(micLabel({ label: "MacBook Pro Microphone (Built-in)" }, 1)).toBe("MacBook Pro Microphone (Built-in)");
    expect(micLabel({ label: "" }, 2)).toBe("microphone 3");
  });
});
