import { describe, expect, it } from "vitest";
import { addChunk, EMPTY_SPOKEN, wordAt, wordsOf } from "../src/web/spoken.ts";

const chunk = (text: string, step = 50) => ({ chars: [...text], char_start_times_ms: [...text].map((_, i) => i * step), char_durations_ms: [...text].map(() => step) });

describe("the reply word by word", () => {
  it("plays chunks one after another on the page's clock", () => {
    let s = addChunk(EMPTY_SPOKEN, chunk("Hi Alex. "), 1_000);
    s = addChunk(s, chunk("Two cards."), 1_100);
    const words = wordsOf(s);
    expect(words.map((w) => w.text)).toEqual(["Hi", "Alex.", "Two", "cards."]);
    // The second chunk waits for the first to end (9 characters of 50 ms from 1000).
    expect(words[2]!.at).toBe(1_450);
  });

  it("knows the word being said", () => {
    const words = wordsOf(addChunk(EMPTY_SPOKEN, chunk("one two three"), 0));
    expect(wordAt(words, -1)).toBe(-1);
    expect(wordAt(words, 0)).toBe(0);
    expect(wordAt(words, 210)).toBe(1);
    expect(wordAt(words, 10_000)).toBe(2);
  });
});
