// Jarvis: talk about every project out loud. The voice is the owner's ElevenLabs agent over WebRTC;
// the daemon hands the page a conversation token and the brief (`POST /api/jarvis/session`), so the
// key never reaches it, and the brief is sent again while the talk goes on when the board changed.
// Pausing ends the call (nothing is billed meanwhile) and keeps the transcript; resuming starts a new
// call told the conversation so far (`historyText`), so Jarvis picks up where it left off.
import type { Conversation as Talk } from "@elevenlabs/client";
import { useEffect, useRef, useState } from "react";
import type { OrbState } from "thinking-orbs";
import { MODE_DRAWS, resolvePreset } from "thinking-orbs/engine";
import { historyText, RESUME_GREETING } from "../jarvis.ts";
import { get, type MachineView, post } from "./api.ts";

type Phase = "idle" | "connecting" | "listening" | "speaking";
/** A line of the transcript: the owner's, Jarvis's, or a mark between talks (`paused`). */
interface Line {
  id: number;
  who: "you" | "jarvis" | "mark";
  text: string;
}
interface Session {
  token: string;
  /** The tools the agent may call; the page hands each call to the daemon. */
  tools: string[];
  instructions: string;
  brief: string;
  greeting: string;
  /** What Jarvis remembers from earlier talks (`src/jarvis-memory.ts`). */
  memory: string;
}

/** How often the page asks for the brief again while a talk goes on. */
const BRIEF_EVERY_MS = 60_000;
/** How often the page asks what needs the owner while a talk goes on, and while it is paused (for the quiet count). */
const ALERTS_EVERY_MS = 10_000;
const ALERTS_PAUSED_MS = 30_000;
/** How a board message starts, so the agent tells it from the owner's words (`INSTRUCTIONS` in `src/jarvis.ts`). */
const BOARD = "[board] say this to the owner:";
/** The transcript kept in this browser across reloads, the latest lines. */
const KEPT_KEY = "shogun.jarvis.talk";
const KEPT_LINES = 200;

const ORB: Record<Phase, "breathing" | "connecting" | "listening" | "composing"> = { idle: "breathing", connecting: "connecting", listening: "listening", speaking: "composing" };
const SAYS: Record<Phase, string> = { idle: "paused", connecting: "connecting", listening: "listening", speaking: "speaking" };

function readKept(): Line[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEPT_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((l): l is Line => !!l && typeof l.text === "string" && ["you", "jarvis", "mark"].includes(l.who)).map((l, id) => ({ id, who: l.who, text: l.text }));
  } catch {
    return [];
  }
}
function writeKept(lines: Line[]): void {
  try {
    localStorage.setItem(KEPT_KEY, JSON.stringify(lines.slice(-KEPT_LINES).map(({ who, text }) => ({ who, text }))));
  } catch {
    // Storage refused (a private window): the transcript lives as long as the page.
  }
}

/**
 * The talk the transcript belongs to, for the daemon's memory of it: its id (a paused and resumed talk
 * is one) and the line it is kept from (after the owner asked Jarvis to forget, what came before is not sent).
 */
const MEMO_KEY = "shogun.jarvis.memo";
interface Memo {
  id: string;
  from: number;
}
const newMemo = (): Memo => ({ id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, from: 0 });
function readMemo(): Memo {
  try {
    const m = JSON.parse(localStorage.getItem(MEMO_KEY) ?? "null") as Memo | null;
    return m && typeof m.id === "string" && typeof m.from === "number" ? m : newMemo();
  } catch {
    return newMemo();
  }
}
function writeMemo(m: Memo): void {
  try {
    localStorage.setItem(MEMO_KEY, JSON.stringify(m));
  } catch {
    // Storage refused: the memo lives as long as the page.
  }
}
/** Sends a talk's lines for Jarvis to remember; `keepalive` when the tab is closing. */
function sendMemory(memo: Memo, lines: Array<{ who: "you" | "jarvis"; text: string }>, keepalive = false): void {
  const kept = lines.slice(memo.from).slice(-400).map(({ who, text }) => ({ who, text: text.slice(0, 4000) }));
  if (!kept.some((l) => l.who === "you")) return;
  void fetch("/api/jarvis/memory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: memo.id, lines: kept }), keepalive }).catch(() => {});
}
/** The microphone needs a secure context: over plain http (the board reached by a private network's address) the browser hides it. */
const NO_MIC = "the microphone needs https: open the board through your private network's https address";

/** The transcript's line ids, unique over every talk on the page. */
let nextLine = 10_000;

export function Jarvis({ onError }: { onError(e: string): void }) {
  const [machine, setMachine] = useState<MachineView | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [muted, setMuted] = useState(false);
  const [lines, setLines] = useState<Line[]>(readKept);
  const [problem, setProblem] = useState<string | null>(null);
  /** What the owner is saying, as the agent hears it so far; null between sentences. */
  const [hearing, setHearing] = useState<string | null>(null);
  const talk = useRef<Talk | null>(null);
  const brief = useRef("");
  const memo = useRef<Memo>(readMemo());
  /** The transcript's spoken lines now, for the callbacks a talk was started with. */
  const spoken = useRef<Array<{ who: "you" | "jarvis"; text: string }>>([]);

  useEffect(() => {
    get<MachineView>("/api/machine")
      .then(setMachine)
      .catch((e: Error) => onError(e.message));
    return () => void talk.current?.endSession();
  }, []);
  useEffect(() => writeKept(lines), [lines]);

  // While a talk goes on, the brief again each minute, sent only when the board changed.
  useEffect(() => {
    if (phase === "idle" || phase === "connecting") return;
    const t = setInterval(() => {
      get<{ brief: string }>("/api/jarvis/brief")
        .then((r) => {
          if (r.brief === brief.current) return;
          brief.current = r.brief;
          talk.current?.sendContextualUpdate(`The board changed. The newest brief:\n\n${r.brief}`);
        })
        .catch(() => {});
    }, BRIEF_EVERY_MS);
    return () => clearInterval(t);
  }, [phase === "idle" || phase === "connecting"]);

  // Jarvis speaks up (`src/jarvis-alerts.ts`): while a talk is live the daemon is asked every `ALERTS_EVERY_MS` what needs the
  // owner since it was last asked, and what it says is handed to the agent as a board message it speaks at once; never while
  // Jarvis speaks (the next ask brings it again). Paused, nothing is spoken: the count shows quietly under the orb.
  const phaseNow = useRef(phase);
  phaseNow.current = phase;
  const [news, setNews] = useState(0);
  const talking = phase !== "idle" && phase !== "connecting";
  useEffect(() => {
    if (phase === "connecting") return;
    let since: number | null = null;
    let last: number | null = null;
    let stop = false;
    if (talking) setNews(0);
    const ask = () => {
      if (talking && phaseNow.current !== "listening" && since !== null) return;
      const q = since === null ? "" : `?since=${since}${talking && last !== null ? `&last=${last}` : ""}`;
      get<{ say: string | null; count: number; next: number }>(`/api/jarvis/alerts${q}`)
        .then((r) => {
          if (stop) return;
          if (!talking) {
            // Paused: the baseline stays where the talk paused, so the count is everything since.
            if (since === null) since = r.next;
            else setNews(r.count);
            return;
          }
          if (r.say && since !== null) {
            if (phaseNow.current !== "listening" || !talk.current) return;
            talk.current.sendUserMessage(`${BOARD} ${r.say}`);
            last = r.next;
          }
          since = r.next;
        })
        .catch(() => {});
    };
    ask();
    const t = setInterval(ask, talking ? ALERTS_EVERY_MS : ALERTS_PAUSED_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [talking, phase === "connecting"]);

  const said = lines.filter((l): l is Line & { who: "you" | "jarvis" } => l.who !== "mark");
  spoken.current = said;
  // A tab closed mid-talk: what was said is still kept.
  useEffect(() => {
    const away = () => {
      if (talk.current) sendMemory(memo.current, spoken.current, true);
    };
    window.addEventListener("pagehide", away);
    return () => window.removeEventListener("pagehide", away);
  }, []);
  const add =(who: Line["who"], text: string) => setLines((l) => [...l, { id: nextLine++, who, text }]);

  /** A talk: a new one with a salute, or, resuming, one told the conversation so far. */
  const start = async (resume: boolean) => {
    setProblem(null);
    if (!navigator.mediaDevices) {
      setProblem(NO_MIC);
      return;
    }
    setPhase("connecting");
    if (!resume) {
      // The talk before is kept for Jarvis to remember, and the new one has an id of its own.
      sendMemory(memo.current, spoken.current);
      memo.current = newMemo();
      writeMemo(memo.current);
      setLines([]);
    }
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
      const [{ Conversation }, session] = await Promise.all([import("@elevenlabs/client"), post<Session>("/api/jarvis/session", { resume })]);
      brief.current = session.brief;
      talk.current = await Conversation.startSession({
        conversationToken: session.token,
        connectionType: "webrtc",
        // The agent's tools, each handed to the daemon, which runs it and says what to show (`jarvis-tools/`).
        clientTools: Object.fromEntries(
          session.tools.map((name) => [
            name,
            async (args: Record<string, unknown>) => {
              const r = await post<{ text: string; mark: string }>(`/api/jarvis/tool/${encodeURIComponent(name)}`, { args: args ?? {} }).catch((e: Error) => ({ text: `The board could not do it: ${e.message}`, mark: `failed: ${name}` }));
              add("mark", r.mark);
              // Forgotten: what this talk said so far is not sent to be remembered either.
              if (name === "forget_memory" && r.mark.startsWith("done:")) {
                memo.current = { ...memo.current, from: spoken.current.length };
                writeMemo(memo.current);
              }
              return r.text;
            },
          ]),
        ),
        dynamicVariables: { instructions: session.instructions, brief: session.brief, greeting: resume ? RESUME_GREETING : session.greeting, history: historyText(resume ? said : []), memory: session.memory },
        onConnect: () => setPhase("listening"),
        onDisconnect: (details) => {
          talk.current = null;
          setHearing(null);
          // The daemon is told the talk ended (the next new talk's catch-up starts here) and keeps what was said.
          void post("/api/jarvis/ended", {}).catch(() => {});
          sendMemory(memo.current, spoken.current);
          // Said when the talk did not end by the owner's hand.
          if (details.reason === "error") setProblem(`the talk dropped: ${details.message}`);
          else if (details.reason === "agent") setProblem(`Jarvis ended the talk${details.closeReason ? `: ${details.closeReason}` : ""}`);
          add("mark", "paused");
          setPhase("idle");
          setMuted(false);
        },
        onError: (message: string) => setProblem(message),
        onModeChange: ({ mode }) => setPhase(mode === "speaking" ? "speaking" : "listening"),
        // The voice's own tags (`[calm]`) steer how it speaks; the transcript leaves them out.
        onMessage: ({ message, role }) => {
          if (role === "user") setHearing(null);
          // A board message the page sent is not the owner's words.
          if (role === "user" && message.startsWith("[board]")) return;
          add(role === "user" ? "you" : "jarvis", message.replace(/\[[a-z][a-z ]{0,30}\]\s*/gi, "").trim());
        },
        // The owner's words while they speak: the client hands events it has no callback for to onDebug.
        onDebug: (event: unknown) => {
          const e = event as { type?: string; tentative_user_transcription_event?: { user_transcript?: string } };
          if (e?.type === "tentative_user_transcript") setHearing(e.tentative_user_transcription_event?.user_transcript?.trim() || null);
        },
      });
    } catch (e) {
      talk.current = null;
      setPhase("idle");
      const msg = (e as Error).message;
      setProblem(/permission|denied|NotAllowed/i.test(msg) ? "the browser did not let Jarvis use the microphone" : msg);
    }
  };
  const pause = () => void talk.current?.endSession();
  const mute = () => {
    talk.current?.setMicMuted(!muted);
    setMuted(!muted);
  };
  const live = phase !== "idle";
  const resumable = said.length > 0;
  const go = () => (live ? pause() : void start(resumable));

  // Space talks, pauses and resumes, m mutes, when no field has the focus.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === " ") {
        e.preventDefault();
        if (phase !== "connecting") go();
      } else if (e.key === "m" && talk.current) mute();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  if (!machine) return <div className="px-6 py-6 text-muted">reading Jarvis's setup</div>;
  const setup = !machine.jarvis.on ? "Jarvis is off" : !machine.jarvis.key ? "ElevenLabs' key is not set" : !machine.jarvis.agentId ? "Jarvis has no agent yet" : null;
  // Over plain http from another device (a phone on the private network) the browser hides the microphone.
  const noMic = !navigator.mediaDevices;
  const missing = setup ?? (noMic ? NO_MIC : null);
  const idleSays = resumable ? "paused" : "not listening";
  // On screen only the last exchange: the owner's last words (or what Jarvis hears them say now) and Jarvis's last reply.
  // A tool at work shows beside the state while it is the newest line of a live talk; the rest of the transcript is kept, unseen.
  const lastYou = hearing ?? said.findLast((l) => l.who === "you")?.text ?? null;
  const lastJarvis = said.findLast((l) => l.who === "jarvis")?.text ?? null;
  const newest = lines.at(-1);
  const doing = live && newest?.who === "mark" && newest.text !== "paused" ? newest.text : null;
  const canMute = live && phase !== "connecting";

  return (
    <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto_minmax(0,1.4fr)] justify-items-center overflow-hidden px-6 max-md:px-4">
      <div aria-hidden="true" />
      <button
        type="button"
        className="size-[clamp(200px,min(44vmin,44vh),640px)] rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:size-[clamp(160px,min(64vw,42vh),320px)]"
        disabled={!!missing || phase === "connecting"}
        onClick={go}
        aria-label={live ? "pause the talk" : resumable ? "resume the talk" : "talk to Jarvis"}
        aria-keyshortcuts="Space"
      >
        <BigOrb state={ORB[phase]} rest={!live || muted} off={!!missing} label={`Jarvis: ${missing ? "off" : muted ? "muted" : live ? SAYS[phase] : idleSays}`} />
      </button>
      <div className="flex min-h-0 w-full max-w-2xl flex-col items-center gap-4 overflow-auto pt-5 pb-4 text-center [scrollbar-width:none]">
        <div className="text-13 text-muted" aria-live="polite">
          {setup ? (
            <>
              {setup}: set it up on the <a href="#/machine">Machine page</a>
            </>
          ) : missing ? (
            <span className="text-text">{missing}</span>
          ) : (
            <>
              <span className={live && !muted ? "text-accent" : undefined}>{muted ? "muted" : live ? SAYS[phase] : idleSays}</span>
              {doing && <span> · {doing}</span>}
              {!live && news > 0 && <span> · {news === 1 ? "1 new thing" : `${news} new things`}</span>}
            </>
          )}
        </div>
        {!missing &&
          (lastYou || lastJarvis ? (
            <div className="grid gap-3">
              {lastYou && <p className="line-clamp-3 text-13 leading-relaxed text-muted">{lastYou}</p>}
              {lastJarvis && <p className="line-clamp-6 text-15 leading-relaxed text-text">{lastJarvis}</p>}
            </div>
          ) : (
            <p className="text-13 text-muted">ask what needs you, what is stuck, or how a project is doing</p>
          ))}
        {problem && <p className="text-12 text-danger">{problem}</p>}
        {!missing && (
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-12 text-muted">
            {canMute && (
              <button type="button" className="rounded-row px-1 hover:text-text focus-visible:text-text" onClick={mute} aria-keyshortcuts="M">
                {muted ? "unmute" : "mute"}
              </button>
            )}
            {!live && resumable && (
              <button type="button" className="rounded-row px-1 hover:text-text focus-visible:text-text" onClick={() => void start(false)}>
                new talk
              </button>
            )}
            <span className="max-md:hidden">
              <kbd className="font-mono">space</kbd> to {live ? "pause" : resumable ? "resume" : "talk"}
              {canMute && (
                <>
                  , <kbd className="font-mono">m</kbd> to {muted ? "unmute" : "mute"}
                </>
              )}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** Whether the owner asked for less motion: the orb then holds one still frame. */
function useStill(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [still, setStill] = useState(() => typeof matchMedia !== "undefined" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const q = matchMedia(query);
    const on = (e: MediaQueryListEvent) => setStill(e.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return still;
}

/**
 * The page's orb: the library's 64 design painted at whatever size the page lays it out. `ThinkingOrb` gives its canvas
 * the preset's pixels (64 or 20, twice that on a dense screen), so drawn at 400px it blurs; this paints the same vector
 * frame (`thinking-orbs/engine`) into a canvas whose pixels follow its size on screen, so it stays sharp. At rest it
 * slows and dims; off, or under reduced motion, it holds one frame.
 */
function BigOrb({ state, rest, off, label }: { state: OrbState; rest: boolean; off: boolean; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useStill();
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const { mode, speed, opts } = resolvePreset(state, 64);
    const draw = MODE_DRAWS[mode];
    const pace = speed * (rest ? 0.5 : 1);
    const frozen = still || off;
    const paint = () => {
      const k = canvas.width / 64;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.clearRect(0, 0, 64, 64);
      draw(ctx, 64, frozen ? 0.6 : (performance.now() / 1000) * pace, true, opts);
    };
    let frame = 0;
    let running = false;
    const tick = () => {
      paint();
      if (running) frame = requestAnimationFrame(tick);
    };
    const run = () => {
      if (running || frozen || document.visibilityState === "hidden") return;
      running = true;
      frame = requestAnimationFrame(tick);
    };
    const halt = () => {
      running = false;
      cancelAnimationFrame(frame);
    };
    // The canvas's pixels follow its size on screen and the screen's density (three at most).
    const fit = () => {
      const px = Math.max(64, Math.round(canvas.clientWidth * Math.min(3, devicePixelRatio || 1)));
      if (canvas.width !== px) {
        canvas.width = px;
        canvas.height = px;
      }
      paint();
    };
    const sized = new ResizeObserver(fit);
    sized.observe(canvas);
    fit();
    run();
    const seen = () => (document.visibilityState === "hidden" ? halt() : run());
    document.addEventListener("visibilitychange", seen);
    return () => {
      halt();
      sized.disconnect();
      document.removeEventListener("visibilitychange", seen);
    };
  }, [state, rest, off, still]);
  return <canvas ref={ref} role="img" aria-label={label} className={`block size-full transition-opacity duration-700 motion-reduce:transition-none ${off ? "opacity-30" : rest ? "opacity-60" : "opacity-100"}`} />;
}
