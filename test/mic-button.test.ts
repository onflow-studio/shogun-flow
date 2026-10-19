// @vitest-environment happy-dom
import { act, createElement as h, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MicButton } from "../src/web/MicButton.tsx";

class Recorder {
  static isTypeSupported() { return true; }
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["audio"]) }); this.onstop?.(); }
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
function mount(available = true, media = true, transcribe = () => Promise.resolve(Response.json({ text: "hola" }))) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("MediaRecorder", Recorder);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: media ? { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) } : undefined });
  vi.stubGlobal("fetch", vi.fn((path: string) => path === "/api/machine" ? Promise.resolve(Response.json({ transcribe: { available } })) : path === "/api/jarvis/music" ? Promise.resolve(Response.json({ held: false })) : transcribe()));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Field() {
    const [value, setValue] = useState("beforeafter");
    const ref = useRef<HTMLTextAreaElement>(null);
    return h("div", null, h("textarea", { ref, value, onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setValue(e.target.value) }), h(MicButton, { field: ref, value, onChange: setValue }));
  }
  return { container, root, render: async () => { await act(async () => { root.render(h(Field)); await pause(); }); }, click: async () => { await act(async () => { (container.querySelector("button") as HTMLButtonElement).click(); await pause(); }); } };
}
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe("mic button", () => {
  it("is hidden without a key and explains an unavailable microphone", async () => {
    const hidden = mount(false); await hidden.render();
    expect(hidden.container.querySelector("button")).toBeNull();
    await act(async () => hidden.root.unmount());
    const missing = mount(true, false); await missing.render(); await missing.click();
    expect(missing.container.querySelector("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("error");
    expect(missing.container.textContent).toContain("https");
    await act(async () => missing.root.unmount());
  });

  it("records, transcribes and inserts without replacing text", async () => {
    const view = mount(); await view.render();
    const field = view.container.querySelector("textarea")!;
    field.setSelectionRange(6, 11);
    await view.click();
    expect(view.container.querySelector("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("recording");
    await view.click();
    expect(view.container.querySelector("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("idle");
    expect(field.value).toBe("before hola after");
    await act(async () => view.root.unmount());
  });

  it("cancels on Escape and sends no clip", async () => {
    const view = mount(); await view.render(); await view.click();
    const field = view.container.querySelector("textarea")!;
    await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(view.container.querySelector("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("idle");
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(([path]) => path === "/api/transcribe")).toBe(false);
    await act(async () => view.root.unmount());
  });

  it("shows transcribing, reports a daemon refusal, and can cancel while waiting", async () => {
    let answer!: (r: Response) => void;
    const view = mount(true, true, () => new Promise<Response>((resolve) => { answer = resolve; }));
    await view.render(); await view.click(); await view.click();
    expect(view.container.querySelector("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("transcribing");
    await act(async () => answer(Response.json({ error: "bad audio" }, { status: 400 })));
    expect(view.container.querySelector("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("error");
    expect(view.container.textContent).toContain("bad audio");
    await view.click(); await view.click();
    const field = view.container.querySelector("textarea")!;
    await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await act(async () => answer(Response.json({ text: "ignored" })));
    expect(field.value).toBe("beforeafter");
    await act(async () => view.root.unmount());
  });
});
