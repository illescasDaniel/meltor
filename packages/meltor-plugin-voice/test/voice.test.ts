/** What can be checked without the model. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isSoundClip } from "@danielxir96/meltor";
import { voice } from "../src/index.ts";

const me = voice({ reference: "me.wav", transcript: "Hello there.", seed: 2 });

test("say() makes a sound clip with the options of the voice, or its own", () => {
  const clip = me.say("  What's   up, Meltor? "), own = me.say("Hi.", { seed: 7, pause: 1, name: "hi" });
  assert.ok(isSoundClip(clip));
  assert.deepEqual([clip.name, clip.options], ["whats-up-meltor", { text: "What's up, Meltor?", reference: "me.wav", transcript: "Hello there.", seed: 2, pause: 0.35 }]);
  assert.deepEqual([own.name, own.options], ["hi", { text: "Hi.", reference: "me.wav", transcript: "Hello there.", seed: 7, pause: 1 }]);
  assert.equal(clip.maker, own.maker); // one load of the model
});

test("the guess has every word, in order, within the clip", () => {
  const { duration, words } = me.say("One two three four.").estimate;
  assert.deepEqual(words!.map((w) => w.text), ["One", "two", "three", "four."]);
  assert.ok(words!.every((w, i) => w.end > w.start && w.start === (words![i - 1]?.end ?? 0)) && words!.at(-1)!.end < duration);
});

test("mistakes are explained", () => {
  assert.throws(() => voice({ reference: "me.wav", transcript: "" }), /transcript of me\.wav/);
  assert.throws(() => me.say(" ... "), /needs a text/);
  assert.throws(() => me.say("word ".repeat(61)), /61 words.*split it/);
});
