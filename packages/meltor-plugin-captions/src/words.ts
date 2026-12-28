/** Words with their times: the file people can read and correct, and their place on the timeline. */
import { MeltorError } from "@danielxir96/meltor";
import type { Card, Word } from "meltor-plugin-speech";

/** A part of a recording on the timeline, as for `v.voice()`. */
export interface Cut { path: string; start?: number; duration: number; from?: number }

const NOTE = "Correct the words freely: only the text in quotes. Two words in one text share its time. Meltor draws the captions again and doesn't listen again.";

/** A line for each phrase, so that a name is easy to find and a change is one line in git. */
export function writeWords(words: readonly Word[], about: { source: string; model: string }): string {
  const lines: string[][] = [];
  words.forEach((w, i) => {
    const before = words[i - 1];
    if (!before || w.start - before.end > 0.6 || /[.?!…]["”']?$/.test(before.text) || lines.at(-1)!.length > 11) lines.push([]);
    lines.at(-1)!.push(`[${w.start.toFixed(2)}, ${w.end.toFixed(2)}, ${JSON.stringify(w.text)}]`);
  });
  const head = Object.entries({ note: NOTE, ...about }).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join("");
  return `{\n${head}  "words": [\n${lines.map((l) => `    ${l.join(", ")}`).join(",\n")}\n  ]\n}\n`;
}

export function readWords(text: string, file: string): Word[] {
  let data: { words?: unknown } | null;
  try { data = JSON.parse(text.replace(/^\uFEFF/, "")) as typeof data; } catch (e) { throw new MeltorError(`${file} is not valid JSON any more: ${(e as Error).message}`); }
  if (!Array.isArray(data?.words)) throw new MeltorError(`${file} has no list of "words"`);
  return data.words.flatMap((w: unknown, i) => {
    const [start, end, said] = Array.isArray(w) ? w as unknown[] : [];
    if (typeof start !== "number" || typeof end !== "number" || typeof said !== "string" || !(end >= start)) throw new MeltorError(`${file}, word ${i + 1}: ${JSON.stringify(w)} is not [start, end, "text"]`);
    return split({ text: said.trim(), start, end });
  });
}

/** A text with spaces is several words, which share its time by their length. An empty one is left out. */
function split({ text, start, end }: Word): Word[] {
  const parts = text.split(/\s+/).filter(Boolean), all = parts.reduce((n, p) => n + p.length + 1, 0);
  let at = start;
  return parts.map((p) => ({ text: p, start: at, end: at += ((end - start) * (p.length + 1)) / all }));
}

const plain = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");

/** `names`: what was heard → what it is, with one or more words on both sides. Punctuation around it stays. */
export function rename(words: readonly Word[], names: Readonly<Record<string, string>>): Word[] {
  const wanted = Object.entries(names).map(([heard, name]) => ({ heard: heard.split(/\s+/).map(plain), name })).sort((a, b) => b.heard.length - a.heard.length), out: Word[] = [];
  for (let i = 0; i < words.length;) {
    const hit = wanted.find(({ heard }) => heard.every((h, k) => words[i + k] && plain(words[i + k]!.text.replace(/['’]s\W*$/, "")) === h));
    if (!hit) { out.push(words[i++]!); continue; }
    const last = words[i + hit.heard.length - 1]!, before = /^[^\p{L}\p{N}]*/u.exec(words[i]!.text)![0], after = /(['’]s)?[^\p{L}\p{N}]*$/u.exec(last.text)![0];
    out.push(...split({ text: before + hit.name + after, start: words[i]!.start, end: last.end }));
    i += hit.heard.length;
  }
  return out;
}

/** The words of the recordings where the cuts put them. A word belongs to a cut if its middle is in it, and stays inside the cut. */
export function onTimeline(cuts: readonly Cut[], words: (path: string) => readonly Word[]): Word[] {
  const out: Word[] = [];
  let end = 0;
  for (const { path, start = end, duration, from = 0 } of cuts) {
    for (const w of words(path)) {
      const middle = (w.start + w.end) / 2;
      if (middle < from || middle >= from + duration) continue;
      out.push({ text: w.text, start: start + Math.max(0, w.start - from), end: start + Math.min(duration, w.end - from) });
    }
    end = start + duration;
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The frames on which the picture of these cards changes, the first one included. */
export function changes(cards: readonly Card[], frames: number, fps: number): number[] {
  // The page shows a word from the first frame that isn't before its start.
  const frame = (t: number): number => Math.max(0, Math.ceil((t - 1e-6) * fps));
  return [...new Set([0, ...cards.flatMap((c) => [c.start, c.end, ...c.words.map((w) => w.start)].map(frame))])].filter((f) => f < frames).sort((a, b) => a - b);
}
