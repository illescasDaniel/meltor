/** Word-by-word captions from the voice of a video. The words are heard on this computer, once, and kept in files people can correct. */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename as move, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { type Clip, MeltorError, type PlanContext, type Timing } from "@danielxir96/meltor";
import { html } from "meltor-plugin-html";
import { type Card, cards, installed, listen, type ModelName, srt, type Word } from "meltor-plugin-speech";
import { type Cut, changes, onTimeline, readWords, rename, writeWords } from "./words.ts";

export type { Card, Word } from "meltor-plugin-speech";
export { cards, srt } from "meltor-plugin-speech";
export type { Cut } from "./words.ts";

const STYLES = { pop: { words: [4, 6], chars: [22, 30] }, box: { words: [7, 12], chars: [44, 68] } } as const;

/** Which recording each word file is for, among all captions of a video. */
const recordings = new Map<string, string>();

export interface CaptionOptions {
  /** "pop": few large words, the spoken one in colour. "box": calm lines on a dark plate. Or an .html file of your own. Default: "pop" in a vertical video, else "box". */
  style?: keyof typeof STYLES | (string & {});
  /** Colour of the spoken word. */
  color?: string;
  /** Height of the letters, 1 = the style's own. */
  size?: number;
  /** Where the captions stand: 0 = top, 1 = bottom. Default: low, above the buttons of Shorts in a vertical video. */
  position?: number;
  /** Most words on screen at once. */
  words?: number;
  /** What is heard wrong → right, e.g. { "Melder": "Meltor", "cloud code": "Claude Code" }. For every recording of this clip. */
  names?: Readonly<Record<string, string>>;
  /** The language that is spoken, e.g. "es". Default: the model finds out. */
  language?: string;
  /** Also write the captions to this .srt file, for YouTube. */
  srt?: string;
  /** Folder of the word files. Default: "captions", next to the video file. */
  folder?: string;
  /** Speech model. Default: "large", the most precise. "small" needs a quarter of the download and the memory. */
  model?: ModelName;
  /** For messages and --force. Default: "captions". */
  name?: string;
}

/**
 * `voice`: a file that starts at second 0, the cuts that `v.voice()` gets, or `v.timing(clip)` of a sentence that a plugin speaks.
 * The words of the last one are known, so nothing listens and no word file is written: `start` in add() is the sentence's own.
 */
export function captions(voice: string | readonly Cut[] | Pick<Timing, "words" | "duration">, options: CaptionOptions = {}): Clip {
  const made = typeof voice === "object" && "words" in voice ? voice : undefined;
  if (made && !made.words.length) throw new MeltorError("captions(): the plugin that makes this sound gives no times of its words");
  const cuts: readonly Cut[] = typeof voice === "string" ? [{ path: voice, duration: Infinity }] : made ? [] : voice as readonly Cut[];
  if (!made && !cuts.length) throw new MeltorError("captions(): there are no cuts");
  const { style, color, size = 1, position, names = {}, language, srt: srtFile, folder = "captions", model, name = "captions" } = options;
  if (position !== undefined && !(position >= 0 && position <= 1)) throw new MeltorError(`captions(): position is ${position}, not a number from 0 (top) to 1 (bottom)`);
  if (!(Number.isFinite(size) && size > 0)) throw new MeltorError(`captions(): size is ${size}, not a number above 0`);
  if (options.words !== undefined && !(Number.isInteger(options.words) && options.words > 0)) throw new MeltorError(`captions(): words is ${options.words}, not a whole number from 1`);
  const own = style !== undefined && !(style in STYLES), PAGE = fileURLToPath(new URL("../page/captions.html", import.meta.url));

  const paths = [...new Set(cuts.map((c) => c.path))];
  const wordFile = (ctx: PlanContext, path: string): string => join(ctx.resolve(folder), `${basename(path, extname(path))}.words.json`);
  const twice = [...Map.groupBy(paths, (p) => basename(p, extname(p))).values()].find((same) => same.length > 1);
  if (twice) throw new MeltorError(`captions(): ${twice.join(" and ")} would share a file for their words. Give one another name`);

  /** The words of another recording must not be shown: nobody would hear this one, because the file is there. */
  const claim = (ctx: PlanContext): void => {
    for (const p of paths) {
      const f = wordFile(ctx, p), path = ctx.resolve(p), other = recordings.get(f) ?? path;
      if (other !== path) throw new MeltorError(`captions(): ${relative(ctx.dir, other)} and ${p} would share a file for their words. Give one another name, or its captions another \`folder\``);
      recordings.set(f, path);
    }
  };

  const read = (ctx: PlanContext): Word[] => {
    if (made) return rename(made.words, names);
    const words = new Map(paths.map((p) => { const f = wordFile(ctx, p); return [p, rename(readWords(readFileSync(f, "utf8"), relative(ctx.dir, f)), names)]; }));
    return onTimeline(cuts, (p) => words.get(p)!);
  };
  const look = (ctx: PlanContext) => {
    const { width, height } = ctx.video, tall = height > width, s = own ? undefined : (style ?? (tall ? "pop" : "box")) as keyof typeof STYLES, rules = STYLES[s ?? (tall ? "pop" : "box")], k = tall ? 0 : 1;
    const most = options.words ?? rules.words[k];
    return { style: s, tall, position: position ?? (tall ? 0.64 : 0.93), size, ...(color ? { color } : {}), rules: { maxWords: most, maxChars: options.words ? most * 7 : rules.chars[k], pause: 0.6, linger: s === "box" ? 0.8 : 0.35 } };
  };
  const page = (ctx?: PlanContext, shown: Card[] = [], times?: number[]): Clip => {
    const { rules: _, ...props } = ctx ? look(ctx) : { rules: undefined };
    return html(own ? style : PAGE, { name, alpha: true, ...(own ? {} : { assets: [] }), props: { ...props, cards: shown, ...(times ? { times } : {}) } });
  };
  const shownCards = (ctx: PlanContext): Card[] => cards(read(ctx), look(ctx).rules);
  const base = page();

  return {
    ...base,
    plugin: "meltor-plugin-captions 0.1.0",
    recipe: `meltor-plugin-captions 0.1.0, ${base.recipe}`,
    options: { ...(made ? { spoken: made.words, duration: made.duration } : { cuts }), style, color, size, position, words: options.words, names },
    /** The first time, listen; then only the files with the words count. */
    async prepare(ctx, gpu) {
      claim(ctx);
      const missing = paths.filter((p) => !existsSync(wordFile(ctx, p)));
      if (missing.length) {
        installed(model ?? "large", "meltor-plugin-captions"); // before the wait for the graphics card
        await gpu();
        const heard = await listen(missing.map((p) => ctx.resolve(p)), { language, model, ffmpeg: ctx.engine.ffmpeg, log: ctx.log });
        for (const [i, p] of missing.entries()) await write(wordFile(ctx, p), writeWords(heard.words[i]!, { source: basename(p), model: heard.model }));
        ctx.log(`check the names in ${missing.map((p) => relative(ctx.dir, wordFile(ctx, p))).join(", ")}: a correction doesn't listen again`);
      }
      if (srtFile) await write(ctx.resolve(srtFile), srt(read(ctx)));
    },
    inputs: async (ctx) => { claim(ctx); return [...await base.inputs(ctx), ...paths.map((p) => { const f = wordFile(ctx, p); return existsSync(f) ? f : ctx.resolve(p); })]; },
    output: (ctx) => {
      const { width, height, fps: [n, d] } = ctx.video;
      let end = made?.duration ?? 0;
      for (const c of cuts) end = (c.start ?? end) + c.duration;
      const frames = Number.isFinite(end) ? Math.round((end * n) / d) : ctx.frames;
      if (!frames) throw new MeltorError("captions() of a whole file need a duration in add()");
      return { width, height, frames, color: "sdr", alpha: true };
    },
    async render(out, ctx) {
      const shown = shownCards(ctx);
      if (own) return page(ctx, shown).render(out, ctx); // it may move all the time
      // The styles here change only with a word, about three times a second: draw each picture once.
      const at = changes(shown, ctx.output.frames!, ctx.video.fps[0] / ctx.video.fps[1]);
      await page(ctx, shown, at.map((f) => (f * ctx.video.fps[1]) / ctx.video.fps[0])).render(out, Object.create(ctx, { output: { value: { ...ctx.output, frames: at.length } } }) as typeof ctx); // a copy would read ctx.frames, and then the length counts
      return { holds: at.map((f, i) => (at[i + 1] ?? ctx.output.frames!) - f) };
    },
    still: (second, out, ctx) => page(ctx, shownCards(ctx)).still!(second, out, ctx),
  };
}

async function write(file: string, text: string): Promise<void> {
  if (existsSync(file) && readFileSync(file, "utf8") === text) return;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, text);
  await move(`${file}.tmp`, file);
}
