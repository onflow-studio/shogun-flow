// What Jarvis remembers from earlier talks. When a talk ends the page sends its lines; the daemon
// keeps a short digest of it (what the owner asked, Jarvis's last answer) and every line where the
// owner stated a preference ("call me Alex", "don't read issue numbers"), without asking any model.
// Kept in one machine setting (`MEMORY_SETTING`), bounded, told to each new talk as `{{memory}}`.
import type { TalkLine } from "./jarvis.ts";

export const MEMORY_SETTING = "machine:jarvis.memory";
/** The last this many talks are kept. */
export const MEMORY_TALKS = 5;
/** Per talk, at most this many of the owner's lines. */
export const MEMORY_ASKED = 6;
/** At most this many preferences, the latest. */
export const MEMORY_PREFS = 12;
/** A kept line is cut here. */
export const MEMORY_LINE = 200;
/** The whole memory as told to a talk stays under this. */
export const MEMORY_MAX = 4_000;

export interface TalkMemory {
  /** The page's id for the talk: a talk paused and resumed is one talk, its digest replaced. */
  id: string;
  at: number;
  asked: string[];
  /** Jarvis's last answer in the talk. */
  last: string;
}

export interface JarvisMemory {
  talks: TalkMemory[];
  prefs: string[];
}

export const EMPTY_MEMORY: JarvisMemory = { talks: [], prefs: [] };

/** Words that say the owner is telling Jarvis how to behave or what matters to them. */
const PREFERENCE =
  /\b(call me|my name is|remember|from now on|i prefer|i'd prefer|i would prefer|i'd rather|i would rather|i care (most )?about|i mostly care|focus on|(always|never|don't|do not) (read|say|call|tell|mention|use|give|start|ask)|stop (saying|reading|calling|telling))\b/i;

/** A line kept: one line, long runs of token-like characters hidden, cut. */
export function scrub(text: string, max = MEMORY_LINE): string {
  const one = text
    .replace(/\s+/g, " ")
    .replace(/[A-Za-z0-9_\-+/=]{24,}/g, "(hidden)")
    .trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

export function isPreference(text: string): boolean {
  return PREFERENCE.test(text);
}

/** A finished talk's digest: the owner's lines (the last `MEMORY_ASKED`) and Jarvis's last answer. Null when the owner said nothing. */
export function talkMemory(id: string, lines: TalkLine[], at: number): TalkMemory | null {
  const owner = lines.filter((l) => l.who === "you").map((l) => scrub(l.text)).filter(Boolean);
  if (!owner.length) return null;
  const last = lines.findLast((l) => l.who === "jarvis")?.text ?? "";
  return { id, at, asked: owner.slice(-MEMORY_ASKED), last: scrub(last, 300) };
}

/** The memory with a finished talk in it: its digest replacing one with the same id, its preferences added. */
export function remember(memory: JarvisMemory, id: string, lines: TalkLine[], at: number): JarvisMemory {
  const talk = talkMemory(id, lines, at);
  if (!talk) return memory;
  const talks = [...memory.talks.filter((t) => t.id !== id), talk].sort((a, b) => a.at - b.at).slice(-MEMORY_TALKS);
  const said = lines.filter((l) => l.who === "you" && isPreference(l.text)).map((l) => scrub(l.text));
  const prefs = [...memory.prefs];
  for (const p of said) {
    const i = prefs.findIndex((x) => x.toLowerCase() === p.toLowerCase());
    if (i >= 0) prefs.splice(i, 1);
    prefs.push(p);
  }
  return { talks, prefs: prefs.slice(-MEMORY_PREFS) };
}

/** The setting's value read back; empty when missing or not what this build writes. */
export function readMemory(raw: string | null): JarvisMemory {
  if (!raw) return EMPTY_MEMORY;
  try {
    const v = JSON.parse(raw) as Partial<JarvisMemory>;
    const talks = Array.isArray(v.talks) ? v.talks.filter((t): t is TalkMemory => !!t && typeof t.id === "string" && typeof t.at === "number" && Array.isArray(t.asked) && typeof t.last === "string") : [];
    const prefs = Array.isArray(v.prefs) ? v.prefs.filter((p): p is string => typeof p === "string") : [];
    return { talks, prefs };
  } catch {
    return EMPTY_MEMORY;
  }
}

/** What a new talk is told, for `{{memory}}`: the preferences first, then the recent talks, oldest first, under `MEMORY_MAX`. */
export function memoryText(memory: JarvisMemory): string {
  if (!memory.talks.length && !memory.prefs.length) return "Nothing yet: this is the first talk, or the owner asked you to forget.";
  const out: string[] = [];
  if (memory.prefs.length) out.push("What the owner told you, in their words; keep to it:", ...memory.prefs.map((p) => `- ${p}`), "");
  if (memory.talks.length) {
    out.push("The last talks, oldest first:");
    for (const t of memory.talks) {
      const when = new Date(t.at).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      out.push(`- ${when}. The owner said: ${t.asked.map((a) => `"${a}"`).join(" ")}${t.last ? ` You last said: "${t.last}"` : ""}`);
    }
  }
  let text = out.join("\n").trim();
  // Too long: the oldest talks go first.
  if (text.length > MEMORY_MAX && memory.talks.length > 1) return memoryText({ ...memory, talks: memory.talks.slice(1) });
  if (text.length > MEMORY_MAX) text = `${text.slice(0, MEMORY_MAX - 1)}…`;
  return text;
}
