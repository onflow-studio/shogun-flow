// What Jarvis is saying, word by word: the voice's audio comes with its characters and when each starts
// in its chunk (`onAudioAlignment`), and the chunks play one after another. The page keeps them on one
// clock (`performance.now()`), so it can show the reply with the word being said in bold.

/** A chunk's alignment as the client hands it: each character and its start and length in the chunk, ms. */
export interface Alignment {
  chars: string[];
  char_start_times_ms: number[];
  char_durations_ms: number[];
}

/** The reply as spoken so far: its characters, when each starts on the page's clock, and when the audio ends. */
export interface Spoken {
  chars: string[];
  starts: number[];
  end: number;
}

export const EMPTY_SPOKEN: Spoken = { chars: [], starts: [], end: 0 };

/** A chunk added: it plays when it arrives, or once the one before it ends, whichever is later. */
export function addChunk(spoken: Spoken, a: Alignment, now: number): Spoken {
  if (!a.chars.length) return spoken;
  const base = Math.max(now, spoken.end);
  const starts = a.char_start_times_ms.map((t) => base + t);
  const last = a.chars.length - 1;
  const end = base + (a.char_start_times_ms[last] ?? 0) + (a.char_durations_ms[last] ?? 0);
  return { chars: [...spoken.chars, ...a.chars], starts: [...spoken.starts, ...starts], end: Math.max(spoken.end, end) };
}

export interface SpokenWord {
  text: string;
  /** When its first character is said, on the page's clock. */
  at: number;
}

/** The characters as words, each with when it starts; spaces end a word. */
export function wordsOf(spoken: Spoken): SpokenWord[] {
  const words: SpokenWord[] = [];
  let text = "";
  let at = 0;
  spoken.chars.forEach((c, i) => {
    if (/\s/.test(c)) {
      if (text) words.push({ text, at });
      text = "";
      return;
    }
    if (!text) at = spoken.starts[i] ?? 0;
    text += c;
  });
  if (text) words.push({ text, at });
  return words;
}

/** The word being said at `now`: the last one already started; -1 before the first. */
export function wordAt(words: SpokenWord[], now: number): number {
  let i = -1;
  for (let k = 0; k < words.length && words[k]!.at <= now; k++) i = k;
  return i;
}
