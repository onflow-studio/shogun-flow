import { useEffect, useRef, useState, type RefObject } from "react";
import { get, type MachineView } from "./api.ts";

type State = "idle" | "recording" | "transcribing" | "error";

/** Insert dictated words without removing a selection or existing text. */
export function insertSpeech(value: string, at: number, spoken: string): { value: string; cursor: number } {
  const before = value.slice(0, at);
  const after = value.slice(at);
  const words = spoken.trim();
  const insert = `${before && !/\s$/.test(before) && !/^\s/.test(words) ? " " : ""}${words}${after && !/^\s|^[.,!?;:)}\]]/.test(after) && !/\s$/.test(words) ? " " : ""}`;
  return { value: before + insert + after, cursor: at + insert.length };
}

export function MicButton({ field, value, onChange }: { field: RefObject<HTMLTextAreaElement | null>; value: string; onChange(text: string): void }) {
  const [available, setAvailable] = useState(false);
  const [state, setState] = useState<State>("idle");
  const [error, setError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const request = useRef<AbortController | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const context = useRef<AudioContext | null>(null);
  const tick = useRef<ReturnType<typeof setInterval> | null>(null);
  const limit = useRef<ReturnType<typeof setTimeout> | null>(null);
  const begun = useRef(0);
  const held = useRef(false);
  const cancelled = useRef(false);
  const position = useRef(0);
  const valueNow = useRef(value);
  valueNow.current = value;

  useEffect(() => {
    let live = true;
    get<MachineView>("/api/machine").then((m) => { if (live) setAvailable(m.transcribe?.available === true); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const music = async (hold: boolean) => {
    try {
      const r = await fetch("/api/jarvis/music", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hold }) });
      return ((await r.json()) as { held?: boolean }).held === true;
    } catch { return false; }
  };
  const clean = () => {
    if (tick.current) clearInterval(tick.current);
    if (limit.current) clearTimeout(limit.current);
    tick.current = null;
    limit.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    void context.current?.close();
    context.current = null;
    setLevel(0);
    if (held.current) { held.current = false; setTimeout(() => void music(false), 1500); }
  };
  useEffect(() => () => {
    cancelled.current = true;
    request.current?.abort();
    recorder.current?.stop();
    clean();
  }, []);

  const stop = (cancel = false) => {
    cancelled.current = cancel;
    if (cancel) request.current?.abort();
    if (cancel) { setState("idle"); setError(""); }
    else setState("transcribing");
    if (recorder.current?.state === "recording") recorder.current.stop();
    clean();
  };
  const start = async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("microphone unavailable: open the board over https or on this machine");
      setState("error");
      return;
    }
    cancelled.current = false;
    position.current = field.current?.selectionStart ?? valueNow.current.length;
    try {
      held.current = await music(true);
      if (held.current) await new Promise((resolve) => setTimeout(resolve, 300));
      let mic = "";
      try { mic = localStorage.getItem("shogun.jarvis.mic") ?? ""; } catch {}
      const media = await navigator.mediaDevices.getUserMedia({ audio: mic ? { deviceId: { ideal: mic } } : true });
      stream.current = media;
      const type = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t));
      const r = new MediaRecorder(media, type ? { mimeType: type } : undefined);
      recorder.current = r;
      const chunks: BlobPart[] = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      r.onstop = async () => {
        const duration = Math.max(1, Math.min(120_000, Date.now() - begun.current));
        if (cancelled.current) return;
        try {
          const blob = new Blob(chunks, { type: r.mimeType || "audio/webm" });
          request.current = new AbortController();
          const response = await fetch("/api/transcribe", { method: "POST", headers: { "content-type": blob.type, "x-audio-duration-ms": String(duration) }, body: blob, signal: request.current.signal });
          const result = await response.json() as { text?: string; error?: string };
          if (!response.ok) throw new Error(result.error || "transcription failed");
          if (cancelled.current) return;
          const inserted = insertSpeech(valueNow.current, position.current, result.text ?? "");
          onChange(inserted.value);
          requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(inserted.cursor, inserted.cursor); });
          setState("idle");
        } catch (e) { if (!cancelled.current) { setError((e as Error).message); setState("error"); } }
      };
      r.start();
      begun.current = Date.now();
      setSeconds(0);
      setState("recording");
      limit.current = setTimeout(() => stop(), 120_000);
      try {
        const audio = new AudioContext();
        context.current = audio;
        const source = audio.createMediaStreamSource(media);
        const analyser = audio.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        tick.current = setInterval(() => {
          analyser.getByteFrequencyData(data);
          setLevel(Math.min(100, Math.round(data.reduce((a, b) => a + b, 0) / data.length)));
          setSeconds(Math.floor((Date.now() - begun.current) / 1000));
        }, 150);
      } catch { tick.current = setInterval(() => setSeconds(Math.floor((Date.now() - begun.current) / 1000)), 200); }
    } catch {
      clean();
      setError("microphone refused or unavailable: allow access and retry");
      setState("error");
    }
  };
  useEffect(() => {
    const el = field.current;
    if (!el || !available) return;
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "m" && e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); state === "recording" ? stop() : state !== "transcribing" && void start(); }
      if (e.key === "Escape" && (state === "recording" || state === "transcribing")) { e.preventDefault(); stop(true); }
    };
    el.addEventListener("keydown", key);
    return () => el.removeEventListener("keydown", key);
  }, [available, state, field]);
  if (!available) return null;
  return <div className="flex flex-col gap-1" data-mic-state={state}>
    <button type="button" className="btn flex items-center gap-1 text-12" aria-label={state === "recording" ? "stop recording" : "record speech"} aria-keyshortcuts="Control+M" aria-pressed={state === "recording"} disabled={state === "transcribing"} onMouseDown={(e) => e.preventDefault()} onClick={() => state === "recording" ? stop() : void start()}>
      <span aria-hidden="true">{state === "recording" ? "■" : <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8" /></svg>}</span>
      {state === "recording" ? <><span> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span><span className="flex h-3 items-end gap-0.5" aria-hidden="true">{[0, 1, 2, 3].map((i) => <span key={i} className="w-0.5 bg-accent" style={{ height: `${Math.max(3, Math.min(12, level / 9 + (i % 2) * 2))}px` }} />)}</span></> : state === "transcribing" ? "transcribing" : "mic"}
    </button>
    {error && <span className="text-12 text-danger" role="alert">{error}</span>}
  </div>;
}
