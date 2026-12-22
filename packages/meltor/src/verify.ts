/**
 * Checks on a finished file that the project can't tell: HDR tags and metadata, the attached SDR table, the number of
 * frames, the sound's length and loudness, whether sound is where it should be, and the look next to other files.
 */
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Engine } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import { LUT_MIME, lutSize, PQ_CODECS, streamMetadata, topBoxes } from "./hdr10.ts";
import { exec, must } from "./process.ts";

export type Transfer = "sdr" | "hlg" | "pq";
const TRANSFERS = { hlg: { tag: "arib-std-b67", code: 18 }, pq: { tag: "smpte2084", code: 16 } } as const;

interface Stream {
  index: number; codec_type: string; codec_name?: string; pix_fmt?: string; width?: number; height?: number; nb_read_packets?: string;
  color_primaries?: string; color_transfer?: string; color_space?: string; tags?: Record<string, string>;
  side_data_list?: { side_data_type: string; max_luminance?: string; max_content?: number; max_average?: number }[];
}
const streams = async (engine: Engine, file: string): Promise<Stream[]> =>
  (JSON.parse((await must(`reading ${file}`, engine.ffprobe, ["-v", "error", "-count_packets", "-show_streams", "-of", "json", file])).stdout.toString()) as { streams?: Stream[] }).streams ?? [];

export interface Expected {
  /** Default: what the file says it is. */
  transfer?: Transfer | undefined;
  frames?: number | undefined;
  /** HDR10: an attached SDR table, and mastering metadata (expected unless false). */
  lut?: boolean | undefined;
  metadata?: boolean | undefined;
}

/** What was found, for people to read, and everything that is wrong. */
export async function verify(engine: Engine, file: string, expected: Expected = {}): Promise<{ found: string[]; problems: string[] }> {
  const all = await streams(engine, file), v = all.find((s) => s.codec_type === "video"), found: string[] = [], problems: string[] = [];
  if (!v) return { found, problems: ["no video stream"] };
  const transfer = expected.transfer ?? (v.color_transfer === TRANSFERS.pq.tag ? "pq" : v.color_transfer === TRANSFERS.hlg.tag ? "hlg" : "sdr");
  found.push(`${v.width}x${v.height} ${v.codec_name}, ${v.nb_read_packets} frames, ${{ sdr: "SDR", hlg: "HLG", pq: "HDR10" }[transfer]}`);
  if (!v.pix_fmt?.includes("10")) problems.push(`the picture is ${v.pix_fmt}, not 10-bit`);
  if (transfer !== "sdr") {
    const { tag, code } = TRANSFERS[transfer];
    for (const [k, want] of [["color_primaries", "bt2020"], ["color_transfer", tag], ["color_space", "bt2020nc"]] as const) if (v[k] !== want) problems.push(`${k} is ${v[k]}, not ${want}`);
    if (!await isMatroska(file)) { // Matroska has colour elements of its own, which ffprobe reads above
      const c = await colrBox(file);
      if (!c) problems.push("no colr box: players won't see that it is HDR");
      else if (c.primaries !== 9 || c.transfer !== code || c.matrix !== 9) problems.push(`the colr box says ${c.primaries}/${c.transfer}/${c.matrix}, not 9/${code}/9`);
    }
  }
  if (expected.frames !== undefined && Number(v.nb_read_packets) !== expected.frames) problems.push(`${v.nb_read_packets} frames, not ${expected.frames}`);
  if (transfer === "pq") await checkHdr10(engine, file, all, v, expected, found, problems);
  const sound = await length(engine, file, "a:0");
  if (sound === undefined) problems.push("no sound");
  else {
    const picture = await length(engine, file, "v:0");
    if (sound && picture && Math.abs(sound - picture) > 0.25) problems.push(`the sound is ${sound.toFixed(2)} s long, the picture ${picture.toFixed(2)} s`);
    const { lufs, peak } = await loudness(engine, file);
    found.push(`loudness ${lufs.toFixed(1)} LUFS, peak ${peak.toFixed(1)} dBFS`);
  }
  return { found, problems };
}

async function checkHdr10(engine: Engine, file: string, all: Stream[], v: Stream, { lut, metadata = true }: Expected, found: string[], problems: string[]): Promise<void> {
  // ffprobe shows the container's copy only; the one in the video stream is looked for separately.
  const side = (type: string) => v.side_data_list?.find((s) => s.side_data_type === type), mastering = side("Mastering display metadata"), light = side("Content light level metadata");
  if (mastering?.max_luminance) { const [a, b] = mastering.max_luminance.split("/").map(Number); found.push(`mastering peak ${a! / (b || 1)} nits`); }
  if (light) found.push(`MaxCLL ${light.max_content}, MaxFALL ${light.max_average}`);
  if (metadata) {
    if (!mastering) problems.push("no mastering metadata in the container");
    if (!light?.max_content) problems.push("no MaxCLL/MaxFALL in the container");
    const codec = Object.values(PQ_CODECS).find((c) => c.stream === v.codec_name)?.stream;
    if (!codec) problems.push(`HDR metadata can't be read from a ${v.codec_name} stream`);
    else {
      const has = await streamMetadata(engine, file, codec), missing = (["mastering", "light"] as const).filter((x) => !has.has(x));
      if (missing.length) problems.push(`HDR metadata missing in the video stream: ${missing.join(", ")}`);
      else found.push("HDR metadata in the video stream");
    }
  }
  const cube = all.find((s) => s.codec_type === "attachment" && s.tags?.["mimetype"] === LUT_MIME);
  if (cube) {
    try { found.push(`SDR table ${cube.tags?.["filename"]} (${lutSize(await attachment(engine, file, cube.index))} points)`); } catch (e) { problems.push(`the attached SDR table is broken: ${message(e)}`); }
  } else if (lut) problems.push("no SDR table attached");
  else found.push("no SDR table");
}

async function isMatroska(file: string): Promise<boolean> {
  const f = await open(file, "r");
  try { const b = Buffer.alloc(4); await f.read(b, 0, 4, 0); return b.readUInt32BE() === 0x1a45dfa3; } finally { await f.close(); }
}

/** The colour box of an MP4's video track, which players go by. */
export async function colrBox(file: string): Promise<{ primaries: number; transfer: number; matrix: number } | undefined> {
  const f = await open(file, "r");
  try {
    const moov = (await topBoxes(f)).find((b) => b.type === "moov");
    if (!moov) return undefined;
    const d = Buffer.alloc(moov.size);
    await f.read(d, 0, d.length, moov.at);
    const i = d.indexOf("colrnclx", 0, "latin1");
    return i < 0 ? undefined : { primaries: d.readUInt16BE(i + 8), transfer: d.readUInt16BE(i + 10), matrix: d.readUInt16BE(i + 12) };
  } finally { await f.close(); }
}

async function attachment(engine: Engine, file: string, index: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "meltor-")), to = join(dir, "attachment");
  try {
    await exec(engine.ffmpeg, ["-v", "error", `-dump_attachment:${index}`, to, "-i", file]); // it always ends with "no output file"
    return await readFile(to, "utf8");
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Seconds of all packets of a stream; undefined without one. */
async function length(engine: Engine, file: string, stream: string): Promise<number | undefined> {
  const { stdout } = await must(`reading ${file}`, engine.ffprobe, ["-v", "error", "-select_streams", stream, "-show_entries", "packet=duration_time", "-of", "csv=p=0", file]);
  const lines = stdout.toString().split("\n").filter(Boolean);
  return lines.length ? lines.reduce((n, l) => n + (parseFloat(l) || 0), 0) : undefined;
}

/** Integrated loudness and true peak. */
export async function loudness(engine: Engine, file: string): Promise<{ lufs: number; peak: number }> {
  const { stderr } = await must(`measuring the loudness of ${file}`, engine.ffmpeg, ["-nostdin", "-nostats", "-i", file, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:")), number = (re: RegExp) => { const s = re.exec(summary)?.[1]; return s === "-inf" ? -Infinity : Number(s ?? NaN); };
  const lufs = number(/I:\s+(-?[\d.]+|-inf) LUFS/);
  if (Number.isNaN(lufs)) throw new MeltorError(`the loudness of ${file} could not be measured`);
  return { lufs, peak: number(/Peak:\s+(-?[\d.]+|-inf) dBFS/) };
}

// ---- is the sound where it should be?

const SAMPLE_RATE = 8000;

async function samples(engine: Engine, file: string, from = 0, seconds?: number): Promise<Float32Array> {
  const { stdout } = await must(`reading the sound of ${file}`, engine.ffmpeg, ["-v", "error", "-nostdin", "-ss", String(from), "-i", file, ...(seconds ? ["-t", String(seconds)] : []), "-map", "0:a:0", "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "-"]);
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~3)));
}

/** Where in `source` the sound at `at` in the finished file comes from, and how alike they are (1: the same). */
export async function soundSource(engine: Engine, source: string, file: string, at: number, seconds = 2): Promise<{ time: number; likeness: number }> {
  const [src, part] = await Promise.all([samples(engine, source), samples(engine, file, at, seconds)]);
  if (!part.some((x) => x !== 0)) throw new MeltorError(`${file} is silent at ${at} s`);
  if (src.length < part.length) throw new MeltorError(`${source} is shorter than ${seconds} s`);
  const { lag, likeness } = findIn(src, part);
  return { time: lag / SAMPLE_RATE, likeness };
}

/** The place in `src` with the highest correlation with `part`, in blocks, so that a long recording needs little memory. */
export function findIn(src: Float32Array, part: Float32Array): { lag: number; likeness: number } {
  let n = 1 << 16;
  while (n < part.length * 4) n *= 2;
  const pr = new Float64Array(n), pi = new Float64Array(n), re = new Float64Array(n), im = new Float64Array(n), step = n - part.length + 1;
  pr.set(part);
  fft(pr, pi);
  let best = -Infinity, lag = 0;
  for (let at = 0; at + part.length <= src.length; at += step) {
    re.fill(0); im.fill(0);
    re.set(src.subarray(at, at + n));
    fft(re, im);
    // Times the conjugate of the part's transform, and conjugated again: a second forward transform is then the inverse.
    for (let i = 0; i < n; i++) { const a = re[i]!, b = im[i]!; re[i] = a * pr[i]! + b * pi[i]!; im[i] = a * pi[i]! - b * pr[i]!; }
    fft(re, im);
    for (let k = 0; k < step && at + k + part.length <= src.length; k++) if (re[k]! / n > best) { best = re[k]! / n; lag = at + k; }
  }
  const norm = (x: Float32Array) => Math.sqrt(x.reduce((s, y) => s + y * y, 0));
  return { lag, likeness: best / (norm(part) * norm(src.subarray(lag, lag + part.length)) + 1e-9) };
}

/** In place, for lengths that are a power of two. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, cos = new Float64Array(half), sin = new Float64Array(half);
    for (let k = 0; k < half; k++) { cos[k] = Math.cos((2 * Math.PI * k) / size); sin[k] = -Math.sin((2 * Math.PI * k) / size); }
    for (let i = 0; i < n; i += size) for (let k = 0; k < half; k++) {
      const a = i + k, b = a + half, x = re[b]! * cos[k]! - im[b]! * sin[k]!, y = re[b]! * sin[k]! + im[b]! * cos[k]!;
      re[b] = re[a]! - x; im[b] = im[a]! - y; re[a]! += x; im[a]! += y;
    }
  }
}

// ---- how does it look?

/** An HDR picture as SDR, for looking at it on a normal screen. */
export const toneMap = (transfer: string): string => `setparams=color_primaries=bt2020:color_trc=${transfer}:colorspace=bt2020nc:range=tv,` +
  "zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=hable,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";

/** The same moment of several files side by side, as a PNG; HDR ones tone-mapped. */
export async function compare(engine: Engine, files: readonly string[], at: number, out: string, width = 960): Promise<void> {
  const graph = await Promise.all(files.map(async (f, i) => {
    const v = (await streams(engine, f)).find((s) => s.codec_type === "video"), hdr = v?.color_transfer === "smpte2084" || v?.color_transfer === "arib-std-b67";
    const name = basename(f).replace(/[\\':%]/g, "_");
    return `[${i}:v]${hdr ? `${toneMap(v!.color_transfer!)},` : ""}scale=${width}:-2,drawtext=text='${name}':fontcolor=white:fontsize=22:box=1:boxcolor=black[v${i}]`;
  }));
  await must("comparing", engine.ffmpeg, ["-v", "error", "-nostdin", "-y", ...files.flatMap((f) => ["-ss", String(at), "-i", f]), "-filter_complex",
    `${graph.join(";")};${files.map((_, i) => `[v${i}]`).join("")}${files.length > 1 ? `hstack=${files.length}` : "null"}[out]`, "-map", "[out]", "-frames:v", "1", out]);
}
