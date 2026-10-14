// Jarvis: talk about every project out loud. The voice is the owner's ElevenLabs agent over WebRTC;
// the daemon hands the page a conversation token and the brief (`POST /api/jarvis/session`), so the
// key never reaches it, and the brief is sent again while the talk goes on when the board changed.
// Pausing ends the call (nothing is billed meanwhile) and keeps the transcript; resuming starts a new
// call told the conversation so far (`historyText`), so Jarvis picks up where it left off.
import type { Conversation as Talk } from "@elevenlabs/client";
import { useEffect, useRef, useState } from "react";
import { historyText, RESUME_GREETING } from "../jarvis.ts";
import { get, type MachineView, post } from "./api.ts";
import { Button, Orb } from "./ui.tsx";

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
}

/** How often the page asks for the brief again while a talk goes on. */
const BRIEF_EVERY_MS = 60_000;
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
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    get<MachineView>("/api/machine")
      .then(setMachine)
      .catch((e: Error) => onError(e.message));
    return () => void talk.current?.endSession();
  }, []);
  useEffect(() => writeKept(lines), [lines]);
  // Newest on top, so the list goes back to its top. A block, not an arrow's value: scrollTo returns a promise in newer browsers, which React would call as the cleanup.
  useEffect(() => {
    list.current?.scrollTo({ top: 0 });
  }, [lines.length, hearing !== null]);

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

  const said = lines.filter((l): l is Line & { who: "you" | "jarvis" } => l.who !== "mark");
  const add = (who: Line["who"], text: string) => setLines((l) => [...l, { id: nextLine++, who, text }]);

  /** A talk: a new one with a salute, or, resuming, one told the conversation so far. */
  const start = async (resume: boolean) => {
    setProblem(null);
    setPhase("connecting");
    if (!resume) setLines([]);
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
      const [{ Conversation }, session] = await Promise.all([import("@elevenlabs/client"), post<Session>("/api/jarvis/session", {})]);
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
              return r.text;
            },
          ]),
        ),
        dynamicVariables: { instructions: session.instructions, brief: session.brief, greeting: resume ? RESUME_GREETING : session.greeting, history: historyText(resume ? said : []) },
        onConnect: () => setPhase("listening"),
        onDisconnect: (details) => {
          talk.current = null;
          setHearing(null);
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
  const missing = !machine.jarvis.on ? "Jarvis is off" : !machine.jarvis.key ? "ElevenLabs' key is not set" : !machine.jarvis.agentId ? "Jarvis has no agent yet" : null;
  const idleSays = resumable ? "paused" : "not listening";

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex flex-none flex-col items-center gap-4 px-6 pt-10 pb-6 max-md:px-4">
        <button type="button" className="rounded-full disabled:opacity-50" disabled={!!missing || phase === "connecting"} onClick={go} aria-label={live ? "pause the talk" : resumable ? "resume the talk" : "talk to Jarvis"}>
          <Orb state={ORB[phase]} size={160} label={`Jarvis: ${live ? SAYS[phase] : idleSays}`} />
        </button>
        <div className="text-13 text-muted" aria-live="polite">
          {missing ? (
            <>
              {missing}: set it up on the <a href="#/machine">Machine page</a>
            </>
          ) : (
            <>
              {muted ? "muted" : live ? SAYS[phase] : idleSays}
              <span className="text-dim">
                {" "}
                · space to {live ? "pause, m to mute" : resumable ? "resume" : "talk"}
              </span>
            </>
          )}
        </div>
        {!missing && (
          <div className="flex gap-2">
            <Button variant={live ? "secondary" : "primary"} disabled={phase === "connecting"} onClick={go}>
              {live ? "pause" : resumable ? "resume" : "talk"}
            </Button>
            {live && phase !== "connecting" && (
              <Button variant="secondary" onClick={mute}>
                {muted ? "unmute" : "mute"}
              </Button>
            )}
            {!live && resumable && (
              <Button variant="ghost" onClick={() => void start(false)}>
                new talk
              </Button>
            )}
          </div>
        )}
        {problem && <div className="text-12 text-danger">{problem}</div>}
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-auto border-t border-border px-6 py-4 max-md:px-4">
        {lines.length || hearing ? (
          <div className="mx-auto grid max-w-2xl gap-3">
            {hearing && (
              <div className="grid grid-cols-[4.5rem_1fr] gap-3 text-13 leading-relaxed" aria-live="off">
                <span className="text-muted">you</span>
                <span className="text-muted">{hearing}</span>
              </div>
            )}
            {[...lines].reverse().map((l) =>
              l.who === "mark" ? (
                <div key={l.id} className="text-center text-11 text-dim">
                  {l.text}
                </div>
              ) : (
                <div key={l.id} className="grid grid-cols-[4.5rem_1fr] gap-3 text-13 leading-relaxed">
                  <span className={l.who === "you" ? "text-muted" : "text-accent"}>{l.who}</span>
                  <span className="text-text">{l.text}</span>
                </div>
              ),
            )}
          </div>
        ) : (
          <p className="mx-auto max-w-2xl text-12 text-dim">Ask what needs you, what is stuck, or how a project is doing. Jarvis knows what Home knows, and changes nothing. Pause whenever you like: resuming picks up where you left off.</p>
        )}
      </div>
    </div>
  );
}
