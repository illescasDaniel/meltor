/** Speech recognition on this computer: what was said, and when. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { findEngine, MeltorError } from "@danielxir96/meltor";
import { installed, type ModelName } from "./setup.ts";
import type { Word } from "./words.ts";

export const LANGUAGES = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"] as const;

export interface ListenOptions {
  /** Code of the language, e.g. "es". Default: the model finds out. */
  language?: string | undefined;
  /** Default: "large", the most precise. */
  model?: ModelName | undefined;
  /** Listen on the processor, also when the graphics card is free. */
  processor?: boolean | undefined;
  /** Default: Meltor's own, or the one on PATH. */
  ffmpeg?: string | undefined;
  log?(line: string): void;
}

const RATE = 16000;

/** The power of the sound, 50 times a second. */
export const loudness = (sound: Float32Array): Float64Array => {
  const step = RATE / 50;
  return Float64Array.from({ length: Math.floor(sound.length / step) }, (_, i) => { let s = 0; for (let k = i * step; k < (i + 1) * step; k++) s += sound[k]! ** 2; return s / step; });
};

/** Gaps of a second and more between the words, with at least half a second that is about as loud as they are. */
export function holes(loud: Float64Array, seconds: number, words: readonly Word[]): [from: number, to: number][] {
  if (!words.length) return [];
  const said = words.flatMap((w) => [...loud.subarray(Math.floor(w.start * 50), Math.floor(w.end * 50) + 1)]).sort((a, b) => a - b), least = said[said.length >> 1]! / 16; // 12 dB
  const ends = [0, ...words.map((w) => w.end)], starts = [...words.map((w) => w.start), seconds];
  return ends.map((a, i): [number, number] => [a, starts[i]!]).filter(([a, b]) => b - a >= 1 && loud.subarray(Math.floor(a * 50) + 5, Math.floor(b * 50) - 5).filter((x) => x > least).length >= 25);
}

/** Are the same 1 to 6 words there ten times in a row? People stop earlier. */
export function endless(words: readonly Word[]): boolean {
  const w = words.map((x) => x.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
  return [1, 2, 3, 4, 5, 6].some((n) => { let same = 0; return w.some((x, i) => (same = i >= n && x === w[i - n] ? same + 1 : 0) >= 9 * n); });
}

/** The middle of the quietest 0.3 s between two moments. */
export function quietest(loud: Float64Array, from: number, to: number): number {
  let best = Infinity, at = (from + to) / 2;
  for (let i = Math.floor(from * 50); i + 15 <= Math.min(loud.length, to * 50); i++) {
    const sum = loud.subarray(i, i + 15).reduce((a, b) => a + b, 0);
    if (sum < best) { best = sum; at = (i + 7.5) / 50; }
  }
  return at;
}

/** A media file, or a part of it. Seconds. */
export interface Part { path: string; from?: number; duration?: number }
export interface Heard {
  path: string;
  /** Where the part starts in the file. */
  from: number;
  /** How much sound there was. */
  duration: number;
  /** In seconds of the file, also for a part of it. */
  words: Word[];
}
export interface Listener {
  /** The model's name with its precision, for notes about where words come from. */
  model: string;
  hear(what: string | Part): Promise<Heard>;
  close(): void;
}

/** `take.mov#t=12.5,30` is that file from second 12.5 to 30, as in the addresses of media on the web. Both numbers are optional. */
export function part(text: string): Part {
  const m = /^(.+)#t=(\d+(?:\.\d+)?)?(?:,(\d+(?:\.\d+)?))?$/.exec(text);
  if (!m || (!m[2] && !m[3]) || existsSync(text)) return { path: text };
  const from = Number(m[2] ?? 0), to = m[3] === undefined ? undefined : Number(m[3]);
  if (to !== undefined && to <= from) throw new MeltorError(`${text}: the part ends at ${to} s, before it starts`);
  return { path: m[1]!, from, ...(to === undefined ? {} : { duration: +(to - from).toFixed(6) }) };
}

/** Loads the model once, to listen to one file after another. Call `close()` at the end. */
export async function listener({ language, model = "large", processor = false, ffmpeg = engineFfmpeg(), log = () => {} }: ListenOptions = {}): Promise<Listener> {
  if (language !== undefined && !(LANGUAGES as readonly string[]).includes(language)) throw new MeltorError(`language "${language}": the speech recognition knows ${LANGUAGES.join(", ")}`);
  const file = installed(model);
  const { OutputTruncated, TranscribeModel, getAvailableBackends } = await import("transcribe-cpp");
  const gpu = !processor && getAvailableBackends().some((b) => b.deviceType === "gpu" && b.memoryFree > 3.5e9);
  if (!gpu && !processor) log(`no graphics card with enough free memory: listening on the processor with the ${model} model`);
  const ears = await TranscribeModel.load(file, { backend: gpu ? "auto" : "cpu" });
  return {
    model: basename(file, ".gguf"),
    close: () => ears.dispose(),
    async hear(what) {
      const { path, from: offset = 0, duration } = typeof what === "string" ? { path: what } : what;
      const t0 = performance.now(), sound = await decode(ffmpeg, path, offset, duration), seconds = sound.length / RATE, loud = loudness(sound);
      // Now and then the model repeats a word without end after somebody stammered. In shorter parts it hears the same sound well.
      const hear = async (from: number, to: number): Promise<Word[]> => {
        const a = Math.max(0, Math.round(from * RATE)), b = Math.min(sound.length, Math.round(to * RATE));
        let heard: Word[] | undefined;
        try {
          const r = await ears.transcribe(sound.slice(a, b), { timestamps: "word", transcriptStyle: "verbatim", ...(language ? { language } : {}) });
          if (!r.truncated) heard = r.words.map((w) => ({ text: w.text.trim(), start: a / RATE + w.t0Ms / 1000, end: a / RATE + w.t1Ms / 1000 })).filter((w) => w.text);
        } catch (e) { if (!(e instanceof OutputTruncated)) throw e; }
        if (heard && !endless(heard)) return heard;
        if (to - from < 4) return (heard ?? []).filter((w, i, all) => w.text.toLowerCase() !== all[i - 1]?.text.toLowerCase());
        const cut = quietest(loud, from + (to - from) / 4, to - (to - from) / 4);
        return [...await hear(from, cut), ...await hear(cut, to)];
      };
      const words = await hear(0, seconds);
      // A sentence that is said twice can be left out the first time. By itself it is heard.
      for (const [a, b] of holes(loud, seconds, words)) words.push(...(await hear(a - 0.2, b + 0.2)).filter((w) => w.start + w.end > 2 * a && w.start + w.end < 2 * b));
      log(`${basename(path)}: ${words.length} words in ${seconds.toFixed(0)} s of sound, heard in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
      return { path, from: offset, duration: seconds, words: words.sort((a, b) => a.start - b.start).map((w) => ({ text: w.text, start: w.start + offset, end: w.end + offset })) };
    },
  };
}

/** The words of these media files, in order. The model is loaded once. */
export async function listen(files: readonly (string | Part)[], options: ListenOptions = {}): Promise<{ words: Word[][]; model: string }> {
  const ears = await listener(options), words: Word[][] = [];
  try { for (const f of files) words.push((await ears.hear(f)).words); } finally { ears.close(); }
  return { words, model: ears.model };
}

/** Meltor's own, or the one on PATH where Meltor's engine isn't installed. */
function engineFfmpeg(): string {
  try { return findEngine().ffmpeg; } catch { return "ffmpeg"; }
}

/** Mono sound at 16 kHz. */
export async function decode(ffmpeg: string, file: string, from: number, duration: number | undefined): Promise<Float32Array> {
  if (!existsSync(file)) throw new MeltorError(`${file} does not exist`);
  // Sound that starts later than its file (first_pts) gets silence before it, so that the times are those of the file.
  const cut = [...(from ? ["-ss", String(from)] : []), ...(duration === undefined ? [] : ["-t", String(duration)])];
  const p = spawn(ffmpeg, ["-v", "error", "-nostdin", ...cut, "-i", file, "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { stdio: ["ignore", "pipe", "pipe"] }), parts: Buffer[] = [];
  let said = "";
  p.stdout.on("data", (d: Buffer) => { parts.push(d); });
  p.stderr.on("data", (d) => { said += d; });
  const code = await new Promise<number>((done) => { p.on("error", (e) => { said ||= e.message; done(1); }); p.on("close", (c) => done(c ?? 1)); });
  const all = Buffer.concat(parts);
  if (code || !all.length) throw new MeltorError(`${file}: its sound could not be read: ${said.trim().slice(-500) || (from ? `there is none after ${from} s` : "it has none")}`);
  return new Float32Array(all.buffer, all.byteOffset, all.length >> 2);
}
