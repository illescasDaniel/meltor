/** What to do with words and their times: cards for the screen, and subtitles. */

/** One spoken word. Seconds. */
export interface Word { text: string; start: number; end: number }

/** Words that are on screen together. */
export interface Card { start: number; end: number; words: Word[] }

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
