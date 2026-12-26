import assert from "node:assert/strict";
import { test } from "node:test";
import { cards, srt, type Word } from "../src/words.ts";

const say = (text: string, start = 0, step = 0.4): Word[] => text.split(" ").map((t, i) => ({ text: t, start: start + i * step, end: start + i * step + step * 0.9 }));
const texts = (ws: readonly Word[]): string => ws.map((w) => w.text).join(" ");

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
