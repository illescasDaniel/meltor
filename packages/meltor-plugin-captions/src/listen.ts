/** Speech recognition on this computer: what was said, and when. `captions()` uses it; it also works by itself. */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MeltorError } from "@danielxir96/meltor";
import type { Word } from "./words.ts";

interface Model { url: string; bytes: number; sha256: string }

/** Cohere Transcribe 2 (Apache-2.0), as files for transcribe.cpp. The small one is for computers without a graphics card. */
const MODELS = {
  large: { bytes: 2352361856, sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q8_0.gguf" },
  small: { bytes: 527797280, sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q8_0.gguf" },
} as const satisfies Record<string, Model>;
export type ModelName = keyof typeof MODELS;
export const LANGUAGES = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"] as const;

export interface ListenOptions {
  /** Code of the language, e.g. "es". Default: the model finds out. */
  language?: string | undefined;
  /** Default: "large" with a graphics card, "small" without. */
  model?: ModelName | undefined;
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

/** Where Meltor keeps its engine and browser. */
const home = (): string => process.env["MELTOR_HOME"] ?? join(process.env["XDG_DATA_HOME"] || join(homedir(), ".local/share"), "meltor");

/** The words of these media files, in order. The model is loaded once. */
export async function listen(files: readonly string[], { language, model, ffmpeg = "ffmpeg", log = () => {} }: ListenOptions = {}): Promise<{ words: Word[][]; model: string }> {
  if (language !== undefined && !(LANGUAGES as readonly string[]).includes(language)) throw new MeltorError(`language "${language}": the speech recognition knows ${LANGUAGES.join(", ")}`);
  const { OutputTruncated, TranscribeModel, getAvailableBackends } = await import("transcribe-cpp");
  const gpu = getAvailableBackends().some((b) => b.deviceType === "gpu" && b.memoryFree > 3.5e9), name = model ?? (gpu ? "large" : "small");
  if (!gpu) log(`no graphics card with enough free memory: listening on the processor with the ${name} model`);
  const file = await download(MODELS[name], log), ears = await TranscribeModel.load(file, { backend: gpu ? "auto" : "cpu" }), words: Word[][] = [];
  try {
    for (const f of files) {
      const t0 = performance.now(), sound = await decode(ffmpeg, f);
      const loud = loudness(sound);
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
      const all = await hear(0, sound.length / RATE);
      // A sentence that is said twice can be left out the first time. By itself it is heard.
      for (const [a, b] of holes(loud, sound.length / RATE, all)) all.push(...(await hear(a - 0.2, b + 0.2)).filter((w) => w.start + w.end > 2 * a && w.start + w.end < 2 * b));
      words.push(all.sort((a, b) => a.start - b.start));
      log(`${basename(f)}: ${words.at(-1)!.length} words in ${(sound.length / RATE).toFixed(0)} s of sound, heard in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    }
  } finally { ears.dispose(); }
  return { words, model: basename(file, ".gguf") };
}

async function decode(ffmpeg: string, file: string): Promise<Float32Array> {
  const p = spawn(ffmpeg, ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { stdio: ["ignore", "pipe", "pipe"] }), parts: Buffer[] = [];
  let said = "";
  p.stdout.on("data", (d: Buffer) => { parts.push(d); });
  p.stderr.on("data", (d) => { said += d; });
  const code = await new Promise<number>((done) => { p.on("error", (e) => { said ||= e.message; done(1); }); p.on("close", (c) => done(c ?? 1)); });
  const all = Buffer.concat(parts);
  if (code || !all.length) throw new MeltorError(`${file}: its sound could not be read: ${said.trim().slice(-500) || "it has none"}`);
  return new Float32Array(all.buffer, all.byteOffset, all.length >> 2);
}

async function download({ url, bytes, sha256 }: Model, log: (line: string) => void): Promise<string> {
  const file = join(home(), "speech", basename(url)), part = `${file}.${process.pid}.part`;
  if (existsSync(file)) return file;
  log(`downloading the speech model, once: ${(bytes / 1e9).toFixed(1)} GB from ${url}`);
  await mkdir(dirname(file), { recursive: true });
  try {
    const r = await fetch(url, { headers: { "User-Agent": "meltor" } });
    if (!r.ok || !r.body) throw new MeltorError(`could not download ${url}: HTTP ${r.status}`);
    const hash = createHash("sha256");
    let got = 0, shown = 0;
    await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), new Transform({
      transform(chunk: Buffer, _, next) { hash.update(chunk); got += chunk.length; if (got / bytes >= shown + 0.25) log(`  ${(shown += 0.25) * 100} %`); next(null, chunk); },
    }), createWriteStream(part));
    if (hash.digest("hex") !== sha256) throw new MeltorError(`${url}: the file is not the expected one. Nothing was installed`);
    await rename(part, file);
  } finally { await rm(part, { force: true }); }
  return file;
}
