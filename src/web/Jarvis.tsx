// Jarvis: talk about every project out loud. The voice is the owner's ElevenLabs agent over WebRTC;
// the daemon hands the page a conversation token and the brief (`POST /api/jarvis/session`), so the
// key never reaches it, and the brief is sent again while the talk goes on when the board changed.
// Pausing ends the call (nothing is billed meanwhile) and keeps the transcript; resuming starts a new
// call told the conversation so far (`historyText`), so Jarvis picks up where it left off.
import type { Conversation as Talk } from "@elevenlabs/client";
import { useEffect, useRef, useState } from "react";
import { VoiceBeam } from "voice-glow";
import { historyText, RESUME_GREETING } from "../jarvis-history.ts";
import { get, type MachineView, post } from "./api.ts";
import { IssueFloats, type Mention, withMentions } from "./IssueFloat.tsx";
import { JarvisOrb, type JarvisMood } from "./JarvisOrb.tsx";
import { addChunk, cardOfWord, EMPTY_SPOKEN, type Spoken, withCardLinks, wordAt, wordsOf } from "./spoken.ts";

type Phase = "idle" | "connecting" | "listening" | "speaking";
/** A line of the transcript: the owner's, Jarvis's, or a mark between talks (`paused`). */
interface Line {
  id: number;
  who: "you" | "jarvis" | "mark";
  text: string;
}
interface Session {
  /** The talk's signed address, short-lived. */
  url: string;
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

/** What Jarvis does between hearing the owner and speaking: thinking it over, looking something up, or acting after a yes. */
type Busy = "thinking" | "looking" | "acting" | null;
/** The glow under the page, in the studio's gradient: cyan in the centre, periwinkle outward. */
const GLOW = ["#00e1ff", "#3fc6ff", "#8c9eff", "#00e1ff", "#8c9eff"];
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
/**
 * The music around a talk (`POST /api/jarvis/music`). A headset whose microphone opens switches to its call mode and the
 * sound drops for a moment, and again when it closes: the music pauses before the microphone opens (`HOLD_SETTLE_MS` for
 * it to stop) and plays again only once the headset is back (`RELEASE_AFTER_MS` after the talk).
 */
const HOLD_SETTLE_MS = 300;
const RELEASE_AFTER_MS = 1500;

async function holdMusic(hold: boolean, keepalive = false): Promise<boolean> {
  try {
    const r = await fetch("/api/jarvis/music", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hold }), keepalive });
    return ((await r.json()) as { held?: boolean }).held === true;
  } catch {
    return false;
  }
}

/** Sends a talk's lines for Jarvis to remember; `keepalive` when the tab is closing. */
function sendMemory(memo: Memo, lines: Array<{ who: "you" | "jarvis"; text: string }>, keepalive = false): void {
  const kept = lines.slice(memo.from).slice(-400).map(({ who, text }) => ({ who, text: text.slice(0, 4000) }));
  if (!kept.some((l) => l.who === "you")) return;
  void fetch("/api/jarvis/memory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: memo.id, lines: kept }), keepalive }).catch(() => {});
}
/** The microphone needs a secure context: over plain http (the board reached by a private network's address) the browser hides it. */
/** The microphone the owner picked, kept in this browser; none is the system's default. */
const MIC_KEY = "shogun.jarvis.mic";
function readMic(): string {
  try {
    return localStorage.getItem(MIC_KEY) ?? "";
  } catch {
    return "";
  }
}
function writeMic(id: string) {
  try {
    if (id) localStorage.setItem(MIC_KEY, id);
    else localStorage.removeItem(MIC_KEY);
  } catch {}
}

/** A microphone's name as the browser gives it, without the USB ids: `Razer Kiyo X`. */
export function micLabel(m: { label: string }, i: number): string {
  return m.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/i, "").trim() || `microphone ${i + 1}`;
}
function micName(mics: MediaDeviceInfo[], id: string): string {
  const i = mics.findIndex((m) => m.deviceId === id);
  return i >= 0 ? micLabel(mics[i]!, i) : "the microphone";
}

/** The floating cards shown, kept in this browser so a reload keeps them. */
const FLOATS_KEY = "shogun.jarvis.floats";
function readFloats(): Mention[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FLOATS_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((m): m is Mention => !!m && typeof m.project === "string" && typeof m.issue === "string") : [];
  } catch {
    return [];
  }
}
function writeFloats(f: Mention[]) {
  try {
    localStorage.setItem(FLOATS_KEY, JSON.stringify(f));
  } catch {}
}

/** A microphone that hears nothing at all this long while Jarvis listens is said so: a closed lid, a muted device. */
export const SILENT_MS = 4000;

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
  const [busy, setBusy] = useState<Busy>(null);
  /** The reply being said, with when each character is said (`spoken.ts`); empty between replies. */
  const voiced = useRef<Spoken>(EMPTY_SPOKEN);
  const [voicing, setVoicing] = useState(false);
  const talk = useRef<Talk | null>(null);
  const [mic, setMic] = useState(readMic);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [silent, setSilent] = useState(false);
  /** The issues Jarvis named, shown beside the orb. */
  const [floats, setFloats] = useState<Mention[]>(readFloats);
  useEffect(() => writeFloats(floats), [floats]);
  const named = (text: string) =>
    void post<{ mentions: Mention[] }>("/api/jarvis/mentions", { text })
      .then((r) => r.mentions.length && setFloats((f) => withMentions(f, r.mentions)))
      .catch(() => {});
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

  // The microphones the browser offers (named once it allowed one), again when one comes or goes.
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return;
    const read = () =>
      void md
        .enumerateDevices()
        .then((all) => setMics(all.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications")))
        .catch(() => {});
    read();
    md.addEventListener?.("devicechange", read);
    return () => md.removeEventListener?.("devicechange", read);
  }, []);

  // While Jarvis listens, a microphone giving pure silence (not quiet: nothing) is said, with the picker beside it.
  useEffect(() => {
    if (phase !== "listening" || muted) {
      setSilent(false);
      return;
    }
    let quietFrom = performance.now();
    const t = setInterval(() => {
      let v = 1;
      try {
        v = talk.current?.getInputVolume() ?? 1;
      } catch {}
      if (v > 0) {
        quietFrom = performance.now();
        setSilent(false);
      } else if (performance.now() - quietFrom > SILENT_MS) setSilent(true);
    }, 250);
    return () => clearInterval(t);
  }, [phase, muted]);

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
  // Whether the music is held for a talk, and the release waiting for the headset to come back.
  const held = useRef(false);
  const release = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const letGo = () => {
    clearTimeout(release.current);
    release.current = setTimeout(() => {
      held.current = false;
      void holdMusic(false);
    }, RELEASE_AFTER_MS);
  };
  // A tab closed mid-talk: what was said is still kept, and the music plays again.
  useEffect(() => {
    const away = () => {
      if (talk.current) sendMemory(memo.current, spoken.current, true);
      if (held.current) void holdMusic(false, true);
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
      setFloats([]);
    }
    // The music stops before the microphone opens; a talk resumed before the release keeps it held.
    clearTimeout(release.current);
    if (!held.current) {
      held.current = true;
      if (await holdMusic(true)) await new Promise((r) => setTimeout(r, HOLD_SETTLE_MS));
    }
    try {
      await navigator.mediaDevices.getUserMedia({ audio: mic ? { deviceId: { exact: mic } } : true }).then((s) => s.getTracks().forEach((t) => t.stop()));
      void navigator.mediaDevices.enumerateDevices().then((all) => setMics(all.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications")));
      const [{ Conversation }, session] = await Promise.all([import("@elevenlabs/client"), post<Session>("/api/jarvis/session", { resume })]);
      brief.current = session.brief;
      talk.current = await Conversation.startSession({
        // A websocket, not WebRTC: only it carries the word timings the reply is shown with.
        signedUrl: session.url,
        connectionType: "websocket",
        ...(mic ? { inputDeviceId: mic } : {}),
        // The agent's tools, each handed to the daemon, which runs it and says what to show (`jarvis-tools/`).
        clientTools: Object.fromEntries(
          session.tools.map((name) => [
            name,
            async (args: Record<string, unknown>) => {
              // A call with the owner's yes acts; any other looks something up.
              setBusy(typeof args?.confirm === "string" && args.confirm ? "acting" : "looking");
              // An issue Jarvis looks at is shown beside it as it says so.
              if (typeof args?.issue === "string" && args.issue) named(`issue ${args.issue}${typeof args.project === "string" && args.project ? ` on ${args.project}` : ""}`);
              const r = await post<{ text: string; mark: string }>(`/api/jarvis/tool/${encodeURIComponent(name)}`, { args: args ?? {} }).catch((e: Error) => ({ text: `The board could not do it: ${e.message}`, mark: `failed: ${name}` }));
              add("mark", r.mark);
              // Forgotten: what this talk said so far is not sent to be remembered either.
              if (name === "forget_memory" && r.mark.startsWith("done:")) {
                memo.current = { ...memo.current, from: spoken.current.length };
                writeMemo(memo.current);
              }
              setBusy("thinking");
              return r.text;
            },
          ]),
        ),
        dynamicVariables: { instructions: session.instructions, brief: session.brief, greeting: resume ? RESUME_GREETING : session.greeting, history: historyText(resume ? said : []), memory: session.memory },
        onConnect: () => setPhase("listening"),
        onDisconnect: (details) => {
          talk.current = null;
          setHearing(null);
          setBusy(null);
          // The daemon is told the talk ended (the next new talk's catch-up starts here) and keeps what was said.
          void post("/api/jarvis/ended", {}).catch(() => {});
          letGo();
          sendMemory(memo.current, spoken.current);
          // Said when the talk did not end by the owner's hand.
          if (details.reason === "error") setProblem(`the talk dropped: ${details.message}`);
          else if (details.reason === "agent") setProblem(`Jarvis ended the talk${details.closeReason ? `: ${details.closeReason}` : ""}`);
          add("mark", "paused");
          setPhase("idle");
          setMuted(false);
        },
        onError: (message: string) => setProblem(message),
        onModeChange: ({ mode }) => {
          setPhase(mode === "speaking" ? "speaking" : "listening");
          if (mode === "speaking") setBusy(null);
          // A reply ends: the next one starts its words afresh.
          if (mode !== "speaking") {
            voiced.current = EMPTY_SPOKEN;
            setVoicing(false);
          }
        },
        // Each chunk of the voice comes with its characters and their times: the word being said is shown in bold.
        onAudioAlignment: (a) => {
          voiced.current = addChunk(voiced.current, a, performance.now());
          setVoicing(true);
        },
        onInterruption: () => {
          voiced.current = EMPTY_SPOKEN;
          setVoicing(false);
        },
        // The voice's own tags (`[calm]`) steer how it speaks; the transcript leaves them out.
        onMessage: ({ message, role }) => {
          if (role === "user") setHearing(null);
          // A board message the page sent is not the owner's words.
          if (role === "user" && message.startsWith("[board]")) return;
          // The owner finished a sentence: Jarvis thinks until it speaks.
          if (role === "user") setBusy("thinking");
          add(role === "user" ? "you" : "jarvis", message.replace(/\[[a-z][a-z ]{0,30}\]\s*/gi, "").trim());
          if (role !== "user") named(message);
        },
        // The owner's words while they speak: the client hands events it has no callback for to onDebug.
        onDebug: (event: unknown) => {
          const e = event as { type?: string; tentative_user_transcription_event?: { user_transcript?: string } };
          if (e?.type === "tentative_user_transcript") setHearing(e.tentative_user_transcription_event?.user_transcript?.trim() || null);
        },
      });
    } catch (e) {
      talk.current = null;
      letGo();
      setPhase("idle");
      setBusy(null);
      const msg = (e as Error).message;
      setProblem(/permission|denied|NotAllowed/i.test(msg) ? "the browser did not let Jarvis use the microphone" : msg);
    }
  };
  const pause = () => void talk.current?.endSession();
  /** Another microphone: kept for the next talks, and switched to at once in a live one. */
  const pickMic = (id: string) => {
    setMic(id);
    writeMic(id);
    setSilent(false);
    const t = talk.current as (Talk & { changeInputDevice?(c: { inputDeviceId?: string }): Promise<void> }) | null;
    void t?.changeInputDevice?.({ inputDeviceId: id || undefined }).catch((e: Error) => setProblem(`could not switch the microphone: ${e.message}`));
  };
  /** Muted, Jarvis neither hears the owner nor is heard: the microphone off and its voice silenced at once, mid-sentence too. */
  const mute = () => {
    const t = talk.current as (Talk & { setVolume?(v: { volume: number }): void }) | null;
    t?.setMicMuted(!muted);
    t?.setVolume?.({ volume: muted ? 1 : 0 });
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
  const mood: JarvisMood = missing ? "off" : !live || muted ? "paused" : phase === "connecting" ? "connecting" : phase === "speaking" ? "speaking" : (busy ?? "listening");
  // The voice's level, read each frame by the orb and the glow: Jarvis's own while it speaks, the owner's while it listens.
  const level = () => {
    const t = talk.current;
    if (!t || muted) return 0;
    try {
      return phase === "speaking" ? t.getOutputVolume() : phase === "listening" ? t.getInputVolume() : 0;
    } catch {
      return 0;
    }
  };

  return (
    <VoiceBeam type="mobile" level={level} active={live && !muted && phase !== "connecting"} colors={GLOW} theme="dark" idle={0.15} className="h-full">
      <div className="relative grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] justify-items-center overflow-hidden px-6 max-md:px-4">
        <IssueFloats shown={floats} onClose={(m) => setFloats((f) => f.filter((x) => x !== m))} />
        {/* The orb takes the room the words leave it: a long reply makes it smaller, never cut off. */}
        <div className="grid min-h-0 w-full place-items-center [container-type:size]">
          <JarvisOrb
            mood={mood}
            level={level}
            label={live ? "pause the talk" : resumable ? "resume the talk" : "talk to Jarvis"}
            onClick={go}
            disabled={!!missing || phase === "connecting"}
            className="size-[min(100cqw,100cqh,clamp(240px,min(62vmin,60vh),860px))] rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:size-[min(100cqw,100cqh,clamp(200px,min(86vw,52vh),420px))]"
          />
        </div>
        <div className="flex max-h-[62vh] min-h-[min(32vh,300px)] w-full max-w-2xl flex-col items-center gap-4 overflow-auto pt-5 pb-4 text-center">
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
                {doing ? <span> · {doing}</span> : busy === "thinking" && phase === "listening" && <span> · thinking</span>}
                {!live && news > 0 && <span> · {news === 1 ? "1 new thing" : `${news} new things`}</span>}
              </>
            )}
          </div>
          {!missing &&
            (lastYou || lastJarvis ? (
              <div className="grid gap-3">
                {lastYou && <p className="line-clamp-3 text-13 leading-relaxed text-muted">{lastYou}</p>}
                {phase === "speaking" ? voicing && <SaidNow spoken={voiced} /> : lastJarvis && <p className="line-clamp-6 text-15 leading-relaxed text-text">{linked(lastJarvis)}</p>}
              </div>
            ) : (
              <p className="text-13 text-muted">ask what needs you, what is stuck, or how a project is doing</p>
            ))}
          {problem && <p className="text-12 text-danger">{problem}</p>}
          {silent && !problem && <p className="text-12 text-danger">{micName(mics, mic)} hears nothing at all: pick another microphone below</p>}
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
              {mics.length > 1 && (
                <label className="flex items-center gap-1">
                  <span className="sr-only">microphone</span>
                  <select
                    className="field-sizing-content max-w-56 truncate rounded-row bg-transparent px-1 text-12 text-muted hover:text-text focus-visible:text-text"
                    value={mics.some((m) => m.deviceId === mic) ? mic : ""}
                    onChange={(e) => pickMic(e.target.value)}
                  >
                    <option value="">mic: system default</option>
                    {mics.map((m, i) => (
                      <option key={m.deviceId} value={m.deviceId}>
                        mic: {micLabel(m, i)}
                      </option>
                    ))}
                  </select>
                </label>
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
    </VoiceBeam>
  );
}

const CARD_LINK = "text-inherit underline decoration-dim underline-offset-4 hover:decoration-accent";

/** A reply with each card it names a link to that card in the inbox, to check what Jarvis read out. */
function linked(text: string) {
  return withCardLinks(text).map((p, k) =>
    typeof p === "string" ? (
      p
    ) : (
      <a key={k} href={p.href} className={CARD_LINK}>
        {p.text}
      </a>
    ),
  );
}

/**
 * Jarvis's reply as it is said: only the words said so far, the one being said in bold, so the text never runs ahead
 * of the voice; a long reply keeps its latest `SAID_TAIL` words. It follows its own clock (one frame at a time while
 * the voice plays), so the page around it does not draw again per word.
 */
const SAID_TAIL = 60;

function SaidNow({ spoken }: { spoken: { current: Spoken } }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      setNow(performance.now());
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  const words = wordsOf(spoken.current);
  const at = wordAt(words, now);
  const from = Math.max(0, at - SAID_TAIL + 1);
  return (
    <p className="text-15 leading-relaxed text-text" aria-live="off">
      {from > 0 && <span className="text-muted">… </span>}
      {words.slice(from, at + 1).map((w, k) => {
        const i = from + k;
        // The number is said once the card's address is known: the word after `card` may not be said yet.
        const href = cardOfWord(words[i - 1]?.text, w.text, i < at ? words[i + 1]?.text : undefined);
        return (
          <span key={i} className={i === at ? "font-semibold" : undefined}>
            {href ? (
              <a href={href} className={CARD_LINK}>
                {w.text}
              </a>
            ) : (
              w.text
            )}
            {i < at ? " " : ""}
          </span>
        );
      })}
    </p>
  );
}
