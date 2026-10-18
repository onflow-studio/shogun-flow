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

/** A piece of a reply: words as they are, or words naming an inbox card with the card's address. */
export type Piece = string | { text: string; href: string };

const CARD = /\bcard\s+#?(\d{1,7})\b/gi;
const NUMBER = /^#?(\d{1,7})[.,;:!?)]*$/;

/** A reply with each card it names (`card 185`) made a link to that card in the inbox. */
export function withCardLinks(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(CARD)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push({ text: m[0], href: `#/inbox/${m[1]}` });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The card a word of a reply said word by word names, with the word before and after it: `card` and its number. */
export function cardOfWord(prev: string | undefined, word: string, next: string | undefined): string | null {
  const number = (w: string | undefined) => (w ? NUMBER.exec(w)?.[1] : undefined);
  if (/^card$/i.test(word) && number(next)) return `#/inbox/${number(next)}`;
  if (prev && /^card$/i.test(prev) && number(word)) return `#/inbox/${number(word)}`;
  return null;
}
