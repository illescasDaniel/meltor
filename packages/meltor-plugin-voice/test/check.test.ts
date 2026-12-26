/** The comparison of a text with what was heard. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { check } from "../src/check.ts";

/** Words of half a second each. */
const said = (text: string) => text.split(" ").map((w, i) => ({ text: w, start: i / 2, end: i / 2 + 0.5 }));
const wrong = (text: string, heard: string) => check(text, said(heard)).wrong;

test("every word gets the time it was heard at, and words that differ share theirs", () => {
  assert.deepEqual(check("Prices fell in May.", said("prices fell in May")), { missed: 0, wrong: [], words: [
    { text: "Prices", start: 0, end: 0.5 }, { text: "fell", start: 0.5, end: 1 }, { text: "in", start: 1, end: 1.5 }, { text: "May.", start: 1.5, end: 2 }] });
  const { words, wrong: split, missed } = check("A voiceover – here now", said("A voice over here"));
  assert.deepEqual([split, missed, words.map((w) => [w.start, w.end])], [[["now", ""]], 1, [[0, 0.5], [0.5, 1.4], [1.4, 1.5], [1.5, 2], [2, 2]]]);
  assert.equal(check("Nothing at all", []).missed, 3);
});

test("a changed, a missing and an extra word are found", () => {
  assert.deepEqual(wrong("Prices fell in May", "Prices rose in May"), [["fell", "rose"]]);
  assert.deepEqual(wrong("Prices never fell in May", "Prices fell in May"), [["never", ""]]);
  assert.deepEqual(wrong("Prices fell in May", "Prices fell again in May"), [["", "again"]]);
  assert.deepEqual(wrong("¿Qué pasó ayer?", "Qué pasa ayer"), [["pasó", "pasa"]]);
});

test("a name may sound a little different, another word may not", () => {
  assert.deepEqual(wrong("Change it, and Meltor speaks", "Change it and Melter speaks"), []);
  assert.deepEqual(wrong("Change it, and Meltor speaks", "Change it and Milton speaks"), [["Meltor", "Milton"]]);
  assert.deepEqual(wrong("The former owner", "The farmer owner"), [["former", "farmer"]]);
  assert.deepEqual(wrong("It ends. These are new", "It ends those are new"), [["These", "those"]]); // a capital, but no name
});

test("numbers can be written another way, and hide nothing beside them", () => {
  for (const [a, b] of [["opens at nine in", "opens at 9 in"], ["in four K now", "in 4K now"], ["the twenty-first of May", "the 21st of May"], ["it costs five dollars", "it costs $5"],
    ["about thirteen gigabytes of", "about 13 GB of"], ["one hundred and five words", "105 words"], ["a las nueve en punto", "a las 9 en punto"]] as const) assert.deepEqual(wrong(a, b), [], a);
  assert.deepEqual(wrong("opens at quickly nine in", "opens at 9 in"), [["quickly nine", "9"]]);
  assert.deepEqual(wrong("opens at nine in the morning", "opens at 9 the morning"), [["nine in", "9"]]);
  assert.deepEqual(wrong("opens at in", "opens at 9 in"), [["", "9"]]);
});
