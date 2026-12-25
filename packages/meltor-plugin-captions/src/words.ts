/** Words with their times: the file people can read and correct, their place on the timeline, and the cards they are shown on. */
import { MeltorError } from "@danielxir96/meltor";

/** One spoken word. Seconds. */
export interface Word { text: string; start: number; end: number }

/** Words that are on screen together. */
export interface Card { start: number; end: number; words: Word[] }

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
  let data: { words?: unknown };
  try { data = JSON.parse(text) as typeof data; } catch (e) { throw new MeltorError(`${file} is not valid JSON any more: ${(e as Error).message}`); }
  if (!Array.isArray(data.words)) throw new MeltorError(`${file} has no list of "words"`);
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

export interface CardOptions { maxWords: number; maxChars: number; /** A pause this long starts a new card. */ pause: number; /** How long a card stays after its last word. */ linger: number }

/** Puts words on cards: a new one after a sentence and a pause, and where it reads best when one would be too long. */
export function cards(words: readonly Word[], { maxWords, maxChars, pause, linger }: CardOptions): Card[] {
  const phrases: Word[][] = [];
  words.forEach((w, i) => {
    const before = words[i - 1];
    if (!before || w.start - before.end > pause || /[.?!…]["”'’)]?$/.test(before.text)) phrases.push([]);
    phrases.at(-1)!.push(w);
  });
  const chars = (ws: readonly Word[]): number => ws.reduce((n, w) => n + w.text.length + 1, -1);
  const out = phrases.flatMap((p) => {
    // The cheapest way to cut the phrase: full cards, no single short word alone, cuts after commas and in breaths.
    const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
    for (let to = 1; to <= p.length; to++) {
      best[to] = { cost: Infinity, from: to - 1 };
      for (let from = to - 1; from >= 0 && to - from <= maxWords; from--) {
        const card = p.slice(from, to), size = chars(card);
        if (size > maxChars && to - from > 1) break;
        const fill = Math.max(size / maxChars, (to - from) / maxWords), last = card.at(-1)!, next = p[to];
        let cost = best[from]!.cost + (1 - fill) ** 2 + 0.15;
        if (next) cost += (/[,;:]$/.test(last.text) ? 0 : 0.25) - Math.min(0.2, Math.max(0, next.start - last.end)) + (last.text.length < 4 && !/\W$/.test(last.text) ? 0.25 : 0);
        if (to - from === 1 && size < 8 && p.length > 1) cost += 0.5;
        if (cost < best[to]!.cost) best[to] = { cost, from };
      }
    }
    const cut: Word[][] = [];
    for (let to = p.length; to > 0; to = best[to]!.from) cut.unshift(p.slice(best[to]!.from, to));
    return cut;
  });
  return out.map((ws, i) => {
    const next = out[i + 1]?.[0]!.start ?? Infinity, last = ws.at(-1)!.end;
    return { start: ws[0]!.start, end: next - last <= linger ? next : last + linger, words: ws };
  });
}

/** An .srt file: cards of up to two lines. */
export function srt(words: readonly Word[]): string {
  const time = (s: number): string => { const ms = Math.round(s * 1000); return `${[36e5, 6e4, 1e3].map((n, i) => String(Math.floor(ms / n) % (i ? 60 : 1e9)).padStart(2, "0")).join(":")},${String(ms % 1000).padStart(3, "0")}`; };
  return cards(words, { maxWords: 16, maxChars: 84, pause: 1, linger: 0.4 }).map((c, i) => {
    const all = c.words.map((w) => w.text), size = all.join(" ").length;
    let at = 0, best = Infinity;
    if (size > 42) for (let k = 1; k < all.length; k++) { const d = Math.abs(all.slice(0, k).join(" ").length - size / 2); if (d < best) [best, at] = [d, k]; }
    return `${i + 1}\n${time(c.start)} --> ${time(c.end)}\n${at ? `${all.slice(0, at).join(" ")}\n${all.slice(at).join(" ")}` : all.join(" ")}\n`;
  }).join("\n");
}

/** The frames on which the picture of these cards changes, the first one included. */
export function changes(cards: readonly Card[], frames: number, fps: number): number[] {
  // The page shows a word from the first frame that isn't before its start.
  const frame = (t: number): number => Math.max(0, Math.ceil((t - 1e-6) * fps));
  return [...new Set([0, ...cards.flatMap((c) => [c.start, c.end, ...c.words.map((w) => w.start)].map(frame))])].filter((f) => f < frames).sort((a, b) => a - b);
}
