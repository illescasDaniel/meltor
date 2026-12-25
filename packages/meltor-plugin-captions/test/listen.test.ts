import assert from "node:assert/strict";
import { test } from "node:test";
import { endless, holes, loudness, quietest } from "../src/listen.ts";

const sound = new Float32Array(16000 * 12), tone = (a: number, b: number) => { for (let i = a * 16000; i < b * 16000; i++) sound[i] = 0.3 * Math.sin(i / 10); };
tone(1, 2); tone(4, 5); tone(7, 8); tone(8.3, 8.7); tone(9, 10);
const loud = loudness(sound), word = (start: number, end: number, text = "x") => ({ text, start, end });

test("holes: loud sound between the words is found, silence and short sounds are not", () => {
  assert.deepEqual(holes(loud, 12, [word(1, 2), word(7, 8), word(9, 10)]), [[2, 7]]);
  assert.deepEqual(holes(loud, 12, []), []);
});

test("quietest: a cut is not in a word", () => {
  const at = quietest(loud, 4, 8);
  assert.ok(at > 5 && at < 7, String(at));
});

test("endless: a model that repeats itself, not a person who does", () => {
  const say = (text: string) => text.split(" ").map((t, i) => word(i, i + 1, t));
  assert.ok(endless(say(`It's small. ${"No, no, ".repeat(6)}no`)));
  assert.ok(endless(say(Array(10).fill("the best score").join(" "))));
  assert.ok(!endless(say("wait wait wait wait wait. No, no, no, no, no, no, no")));
});
