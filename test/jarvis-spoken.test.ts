import { describe, expect, it } from "vitest";
import { addChunk, cardOfWord, EMPTY_SPOKEN, withCardLinks, wordAt, wordsOf } from "../src/web/spoken.ts";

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

describe("the cards a reply names", () => {
  it("links each card to the inbox, the rest as said", () => {
    expect(withCardLinks("card 185, fer. Card #12 waits too")).toEqual([{ text: "card 185", href: "#/inbox/185" }, ", fer. ", { text: "Card #12", href: "#/inbox/12" }, " waits too"]);
    expect(withCardLinks("two cards wait")).toEqual(["two cards wait"]);
  });

  it("links both words of a card said word by word", () => {
    expect(cardOfWord("about", "card", "185,")).toBe("#/inbox/185");
    expect(cardOfWord("card", "185,", "fer.")).toBe("#/inbox/185");
    expect(cardOfWord("card", "the", "one")).toBeNull();
    expect(cardOfWord(undefined, "card", undefined)).toBeNull();
  });
});
