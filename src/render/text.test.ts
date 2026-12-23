import { expect, test } from "bun:test";
import { wrap } from "./text";

/** Ten pixels a character. */
const measure = (s: string) => [...s].length * 10;

test("breaks between words", () => {
  expect(wrap(measure, "one two three", 80)).toEqual(["one two", "three"]);
  expect(wrap(measure, "one\n\ntwo", 80)).toEqual(["one", "", "two"]);
});

test("a word wider than the layer is broken, not cut off", () => {
  expect(wrap(measure, "録画スタジオへようこそ", 40)).toEqual(["録画スタ", "ジオへよ", "うこそ"]);
  expect(wrap(measure, "see https://example.org", 100)).toEqual([
    "see https:",
    "//example.",
    "org",
  ]);
  // Never in the middle of an emoji.
  expect(wrap((s) => (s ? 50 : 0), "👩‍👩‍👧👍🏽", 40)).toEqual(["👩‍👩‍👧", "👍🏽"]);
});
