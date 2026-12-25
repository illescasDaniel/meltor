import assert from "node:assert/strict";
import { test } from "node:test";
import { cards, changes, onTimeline, readWords, rename, srt, type Word, writeWords } from "../src/words.ts";

const say = (text: string, start = 0, step = 0.4): Word[] => text.split(" ").map((t, i) => ({ text: t, start: start + i * step, end: start + i * step + step * 0.9 }));
const texts = (ws: readonly Word[]): string => ws.map((w) => w.text).join(" ");

test("the file of words: what is written is read again, and a correction keeps the times", () => {
  const words = say("Today we look at Melder, a video editor. It is \"small\"."), file = writeWords(words, { source: "a.mp4", model: "m" });
  assert.equal(texts(readWords(file, "f")), texts(words));
  const fixed = readWords(file.replace("Melder,", "Meltor,").replace('"a"', '"a tiny"'), "f");
  assert.equal(texts(fixed), "Today we look at Meltor, a tiny video editor. It is \"small\".");
  assert.equal(fixed[4]!.start, words[4]!.start);
  assert.ok(fixed[6]!.start > fixed[5]!.start && Math.abs(fixed[6]!.end - words[5]!.end) < 0.011, "two words share the time of one");
  assert.throws(() => readWords('{"words": [[1, "x"]]}', "talk.words.json"), /talk\.words\.json, word 1/);
  assert.throws(() => readWords("{", "talk.words.json"), /not valid JSON/);
});

test("names: one or more words, with what stands around them", () => {
  const names = { "cloud code": "Claude Code", cloud: "Claude", melder: "Meltor" };
  assert.equal(texts(rename(say("I use Cloud Code, not Cloud's app or (Melder)."), names)), "I use Claude Code, not Claude's app or (Meltor).");
  const [first, second] = rename(say("cloud code"), { "cloud code": "Claudette" });
  assert.deepEqual([first!.start, first!.end, second], [0, 0.76, undefined]);
});

test("cuts: words follow their cut, and the ones cut away are gone", () => {
  const words = say("zero one two three four five six seven eight nine", 0, 1), a = { path: "a", from: 2, duration: 3 }, b = { path: "a", from: 7.6, duration: 2, start: 10 };
  const on = onTimeline([a, b], () => words);
  assert.equal(texts(on), "two three four eight nine");
  assert.deepEqual(on.map((w) => +w.start.toFixed(2)), [0, 1, 2, 10.4, 11.4]);
  assert.ok(on.at(-1)!.end <= 12);
  // The middle of a word decides, so a word on a cut is never there twice.
  assert.equal(texts(onTimeline([{ path: "a", duration: 2.45 }, { path: "a", from: 2.45, duration: 2.5 }], () => words)), "zero one two three four");
});

test("cards: not too long, whole sentences, and nothing is lost", () => {
  const text = "In this show I go through the latest tech news, mostly AI, and I go straight to the source. Hello! Now the small print: Donaudampfschifffahrtsgesellschaftskapitän.";
  const all = cards(say(text), { maxWords: 4, maxChars: 22, pause: 0.6, linger: 0.3 });
  assert.equal(all.map((c) => texts(c.words)).join(" "), text);
  for (const c of all) assert.ok(c.words.length === 1 || texts(c.words).length <= 22, texts(c.words));
  assert.ok(all.some((c) => texts(c.words) === "Hello!"));
  all.forEach((c, i) => { if (all[i + 1]) assert.ok(c.end <= all[i + 1]!.start, "one card at a time"); });
  assert.deepEqual(cards([], { maxWords: 4, maxChars: 22, pause: 0.6, linger: 0.3 }), []);
});

test("srt: numbers, times and two lines", () => {
  const s = srt([...say("Hello everyone, I'm Daniel.", 3599.5), ...say("This sentence is long enough that it has to go on two lines here.", 3605)]);
  assert.match(s, /^1\n00:59:59,500 --> 01:00:01,460\nHello everyone, I'm Daniel\.\n\n2\n01:00:05,000 --> /);
  assert.equal(s.trim().split("\n\n")[1]!.split("\n").length, 4);
});

test("changes: one frame for each different picture", () => {
  const all = cards([{ text: "One", start: 0.5, end: 0.8 }, { text: "two.", start: 0.81, end: 1 }], { maxWords: 4, maxChars: 22, pause: 0.6, linger: 0.3 });
  assert.deepEqual(changes(all, 60, 30), [0, 15, 25, Math.ceil(all[0]!.end * 30 - 1e-4)]);
  assert.deepEqual(changes([], 60, 30), [0]);
});
