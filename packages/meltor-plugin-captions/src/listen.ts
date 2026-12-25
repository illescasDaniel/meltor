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

/** Where Meltor keeps its engine and browser. */
const home = (): string => process.env["MELTOR_HOME"] ?? join(process.env["XDG_DATA_HOME"] || join(homedir(), ".local/share"), "meltor");

/** The words of these media files, in order. The model is loaded once. */
export async function listen(files: readonly string[], { language, model, ffmpeg = "ffmpeg", log = () => {} }: ListenOptions = {}): Promise<{ words: Word[][]; model: string }> {
  if (language !== undefined && !(LANGUAGES as readonly string[]).includes(language)) throw new MeltorError(`language "${language}": the speech recognition knows ${LANGUAGES.join(", ")}`);
  const { TranscribeModel, getAvailableBackends } = await import("transcribe-cpp");
  const gpu = getAvailableBackends().some((b) => b.deviceType === "gpu" && b.memoryFree > 3.5e9), name = model ?? (gpu ? "large" : "small");
  if (!gpu) log(`no graphics card with enough free memory: listening on the processor with the ${name} model`);
  const file = await download(MODELS[name], log), ears = await TranscribeModel.load(file, { backend: gpu ? "auto" : "cpu" }), words: Word[][] = [];
  try {
    for (const f of files) {
      const t0 = performance.now(), sound = await decode(ffmpeg, f);
      const heard = await ears.transcribe(sound, { timestamps: "word", transcriptStyle: "verbatim", ...(language ? { language } : {}) });
      if (heard.truncated) throw new MeltorError(`${f}: the speech recognition stopped before the end`);
      words.push(heard.words.map((w) => ({ text: w.text.trim(), start: w.t0Ms / 1000, end: w.t1Ms / 1000 })).filter((w) => w.text));
      log(`${basename(f)}: ${words.at(-1)!.length} words in ${(sound.length / 16000).toFixed(0)} s of sound, heard in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    }
  } finally { ears.dispose(); }
  return { words, model: basename(file, ".gguf") };
}

async function decode(ffmpeg: string, file: string): Promise<Float32Array> {
  const p = spawn(ffmpeg, ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], { stdio: ["ignore", "pipe", "pipe"] }), parts: Buffer[] = [];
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
