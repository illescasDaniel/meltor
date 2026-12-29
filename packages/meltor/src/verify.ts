/**
 * Checks on a finished file that the project can't tell: HDR tags and metadata, the attached SDR table, the number of
 * frames, the sound's length, loudness and place in the file, whether sound is where it should be, and the look next to other files.
 */
import { mkdtemp, open, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Engine } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import { LUT_MIME, lutSize, PQ_CODECS, streamMetadata, topBoxes } from "./hdr10.ts";
import { describeLook, type Look, look, type Stretch, within } from "./look.ts";
import { input, probe, soundFrom } from "./media.ts";
import { pictureOf } from "./picture.ts";
import { exec, isStopping, lastLines, must, start } from "./process.ts";
import type { ProjectInfo } from "./render.ts";
import { short } from "./time.ts";

export type Transfer = "sdr" | "hlg" | "pq";
const MASTERING = "Mastering display metadata";
/** Seconds that the sound may start after the picture. */
const MAX_LATE = 0.1;
/** Seconds that picture and sound may be apart in a file. */
const MAX_GAP = 1;
const TRANSFERS = { hlg: { tag: "arib-std-b67", code: 18 }, pq: { tag: "smpte2084", code: 16 } } as const;

interface Stream {
  index: number; codec_type: string; codec_name?: string; pix_fmt?: string; width?: number; height?: number; nb_read_packets?: string;
  avg_frame_rate?: string; start_time?: string; duration?: string; sample_aspect_ratio?: string; color_primaries?: string; color_transfer?: string; color_space?: string; tags?: Record<string, string>;
  side_data_list?: { side_data_type: string; rotation?: number; max_luminance?: string; max_content?: number; max_average?: number }[];
}
const read = async (engine: Engine, file: string): Promise<{ streams?: Stream[]; format?: { format_name?: string; duration?: string; tags?: Record<string, string> } }> =>
  JSON.parse((await must(`reading ${file}`, engine.ffprobe, ["-v", "error", "-count_packets", "-show_streams", "-show_format", "-of", "json", ...input(file)])).stdout.toString()) as Awaited<ReturnType<typeof read>>;
const streams = async (engine: Engine, file: string): Promise<Stream[]> => (await read(engine, file)).streams ?? [];

export interface Expected {
  /** Default: what the file says it is. */
  transfer?: Transfer | undefined;
  frames?: number | undefined;
  /** The project it was rendered from, for its size, frame rate, number of frames and colours. A video from an HLG project is HLG, or the HDR10 made from it. */
  project?: Pick<ProjectInfo, "width" | "height" | "fps" | "frames" | "hlg"> | undefined;
  /** HDR10: an attached SDR table, and mastering metadata (expected unless false). */
  lut?: boolean | undefined;
  metadata?: boolean | undefined;
  /** Also look through the picture for black, still and flashing parts, which decodes all of it. Default false. */
  look?: boolean | undefined;
  /** Where clips fade from or to nothing: black there is no gap. */
  fades?: readonly Stretch[] | undefined;
}

const transferOf = (v: Stream): Transfer => (v.color_transfer === TRANSFERS.pq.tag ? "pq" : v.color_transfer === TRANSFERS.hlg.tag ? "hlg" : "sdr");
const NAMES = { sdr: "SDR", hlg: "HLG", pq: "HDR10" };
const rateOf = (v: Stream): number => { const [n, d] = (v.avg_frame_rate ?? "").split("/").map(Number); return n! / (d || 1); };
const sideData = (v: Stream, type: string) => v.side_data_list?.find((s) => s.side_data_type === type);
const isTable = (s: Stream): boolean => s.codec_type === "attachment" && s.tags?.["mimetype"] === LUT_MIME;

/** What a finished file is, to expect the same of a copy with other sound. `others`: streams that such a copy leaves out. `picture`: see picture.ts. */
export async function traits(engine: Engine, file: string): Promise<{ transfer: Transfer; frames: number; lut: boolean; metadata: boolean; others: string[]; picture: string | undefined }> {
  const { streams: all = [], format } = await read(engine, file), v = all.find((s) => s.codec_type === "video"), sound = all.find((s) => s.codec_type === "audio");
  if (!v) throw new MeltorError(`${file} has no picture`);
  return {
    transfer: transferOf(v), frames: Number(v.nb_read_packets), lut: all.some(isTable), metadata: !!sideData(v, MASTERING), picture: pictureOf(format?.tags),
    others: all.filter((s) => s !== v && s !== sound && s.codec_type !== "attachment").map((s) => `${s.codec_type} stream ${s.index}`),
  };
}

/** The temporary name of a file that is being made. It stays when the file is not right. */
export const partOf = (out: string): string => { const ext = extname(out); return join(dirname(out), `.${basename(out, ext)}.part${ext}`); };

/**
 * Has `make` write a file under a temporary name next to `out`, and checks it. It gets its name only when it is finished and
 * right; `place` gives it. `make` returns what to expect of it, and the limit for its peak: going over that is only a warning.
 */
export async function finish(engine: Engine, out: string, make: (part: string) => Promise<Expected & { limit: number | null }>, log: (line: string) => void, place: (part: string, out: string) => Promise<void> = rename): Promise<void> {
  const part = partOf(out);
  await rm(part, { force: true });
  const { limit, ...expected } = await make(part).catch(async (e: unknown) => { await rm(part, { force: true }); throw e; }), { found, problems, peak, warnings } = await verify(engine, part, expected);
  log(`checked: ${found.join("; ")}`);
  if (problems.length) throw new MeltorError(`the finished file is not right, so it was left as ${part}:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  if (limit !== null && peak !== undefined && peak > limit) log(`warning: the finished sound peaks at ${peak.toFixed(1)} dBFS, above --peak ${limit}: encoding it as Opus raised it`);
  for (const w of warnings) log(`warning: ${w}`);
  await place(part, out);
}

/**
 * What was found, for people to read, and everything that is wrong. `peak`: the sound's true peak in dBFS, if there is sound.
 * `look`: parts of the picture that may not be meant, if they were asked for; `warnings` says the same for people.
 */
export async function verify(engine: Engine, file: string, expected: Expected = {}): Promise<{ found: string[]; problems: string[]; warnings: string[]; peak?: number; look?: Look }> {
  const all = await streams(engine, file), v = all.find((s) => s.codec_type === "video"), found: string[] = [], problems: string[] = [];
  if (!v) return { found, problems: ["no video stream"], warnings: [] };
  const { project } = expected, is = transferOf(v), transfer = expected.transfer ?? is, frames = expected.frames ?? project?.frames, fps = rateOf(v);
  found.push(`${v.width}x${v.height} ${v.codec_name}, ${v.nb_read_packets} frames, ${NAMES[is]}`);
  if (!/10(le|be)?$/.test(v.pix_fmt ?? "")) problems.push(`the picture is ${v.pix_fmt}, not 10-bit`);
  if (project && (v.width !== project.width || v.height !== project.height)) problems.push(`the picture is ${v.width}x${v.height}, not ${project.width}x${project.height} as in the project`);
  if (project && fps && Math.abs(fps / project.fps - 1) > 2e-4) problems.push(`the picture has ${short(fps)} fps, not ${short(project.fps)} as in the project`); // 30 and 29.97 are 1e-3 apart
  if (project && !expected.transfer && (is !== "sdr") !== project.hlg) problems.push(`the picture is ${NAMES[is]}, but the project is ${project.hlg ? "HLG" : "SDR"}`);
  if (transfer === "sdr" && is !== "sdr") problems.push(`the picture is ${NAMES[is]}, not SDR`);
  if (transfer !== "sdr") {
    const { tag, code } = TRANSFERS[transfer];
    for (const [k, want] of [["color_primaries", "bt2020"], ["color_transfer", tag], ["color_space", "bt2020nc"]] as const) if (v[k] !== want) problems.push(`${k} is ${v[k]}, not ${want}`);
    if (!await isMatroska(file)) { // Matroska has colour elements of its own, which ffprobe reads above
      const c = await colrBox(file);
      if (!c) problems.push("no colr box: players won't see that it is HDR");
      else if (c.primaries !== 9 || c.transfer !== code || c.matrix !== 9) problems.push(`the colr box says ${c.primaries}/${c.transfer}/${c.matrix}, not 9/${code}/9`);
    }
  }
  if (frames !== undefined && Number(v.nb_read_packets) !== frames) problems.push(`${v.nb_read_packets} frames, not ${frames}`);
  if (transfer === "pq") await checkHdr10(engine, file, all, v, expected, found, problems);
  const sound = await length(engine, file, "a:0"), warnings: string[] = [], late = Number(all.find((s) => s.codec_type === "audio")?.start_time) - Number(v.start_time);
  if (late > MAX_LATE) warnings.push(`the sound starts ${late.toFixed(2)} s after the picture`);
  let top: number | undefined;
  if (sound === undefined) problems.push("no sound");
  else {
    const picture = await length(engine, file, "v:0");
    if (sound && picture && Math.abs(sound - picture) > 0.25) problems.push(`the sound is ${sound.toFixed(2)} s long, the picture ${picture.toFixed(2)} s`);
    const { gap, at } = await interleaving(engine, file);
    if (gap > MAX_GAP) problems.push(`picture and sound are ${gap.toFixed(1)} s apart in the file (at ${Math.max(0, at).toFixed(1)} s), so players go silent: put them together again`);
    else found.push(`picture and sound at most ${gap.toFixed(2)} s apart in the file`);
    const { lufs, peak } = await loudness(engine, file);
    found.push(peak === -Infinity ? "the sound is silent" : `loudness ${lufs.toFixed(1)} LUFS, peak ${peak.toFixed(1)} dBFS`);
    top = peak;
  }
  let seen: Look | undefined;
  if (expected.look) try {
    seen = await look(engine, file, fps || 30, v.color_transfer ?? "");
    seen.gaps = seen.gaps.filter((s) => !within(s, expected.fades ?? []));
    warnings.push(...describeLook(seen));
  } catch (e) { // a finished render is not thrown away for it
    if (isStopping()) throw e;
    warnings.push(message(e));
  }
  return { found, problems, warnings, ...(top === undefined ? {} : { peak: top }), ...(seen ? { look: seen } : {}) };
}

async function checkHdr10(engine: Engine, file: string, all: Stream[], v: Stream, { lut, metadata = true }: Expected, found: string[], problems: string[]): Promise<void> {
  // ffprobe shows the container's copy only; the one in the video stream is looked for separately.
  const mastering = sideData(v, MASTERING), light = sideData(v, "Content light level metadata");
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
  const cube = all.find(isTable);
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

/**
 * How far apart picture and sound of the same moment are stored in a file, in seconds, and at which second that is worst.
 * Players read from start to end: with all the sound behind the picture they go silent, although nothing is missing.
 * The gap is 0 for a file that has only one of them.
 */
export async function interleaving(engine: Engine, file: string): Promise<{ gap: number; at: number }> {
  // Without this option FFmpeg reads the packets of an MP4 by time, not in the order of the file. Other formats ignore it.
  const p = start(engine.ffprobe, ["-v", "error", "-interleaved_read", "0", "-show_entries", "packet=codec_type,pts_time", "-of", "csv=p=0", file], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise<number>((done) => { p.on("close", (c) => done(c ?? 1)); p.on("error", () => done(1)); }), last = { video: -Infinity, audio: -Infinity };
  let err = "", gap = 0, at = 0;
  p.stderr!.on("data", (d) => { err += d; });
  for await (const line of createInterface({ input: p.stdout! })) {
    const [kind, time] = line.split(","), t = parseFloat(time ?? "");
    if ((kind !== "video" && kind !== "audio") || Number.isNaN(t)) continue;
    const late = last[kind === "video" ? "audio" : "video"] - t;
    if (late > gap) [gap, at] = [late, t];
    last[kind] = Math.max(last[kind], t);
  }
  if (await closed) throw new MeltorError(`reading ${file} failed:\n${lastLines(err)}`);
  return { gap, at };
}

/**
 * Integrated loudness (LUFS) and true peak (dBFS) of a file's first sound stream. Silence is -70 LUFS with a peak of -Infinity.
 * EBU R128 measures nothing shorter than 0.4 s, so a sound without a loudness is measured again as one second of repeats.
 */
export async function loudness(engine: Engine, file: string, repeat = false): Promise<{ lufs: number; peak: number }> {
  const { stderr } = await must(`measuring the loudness of ${file}`, engine.ffmpeg, ["-nostdin", "-nostats", ...(repeat ? ["-stream_loop", "-1", "-t", "1"] : []), "-i", file, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = stderr.slice(stderr.lastIndexOf("Summary:")), number = (re: RegExp) => { const s = re.exec(summary)?.[1]; return s === "-inf" ? -Infinity : Number(s ?? NaN); };
  const lufs = number(/I:\s+(-?[\d.]+|-inf) LUFS/);
  if (Number.isNaN(lufs)) throw new MeltorError(`the loudness of ${file} could not be measured`);
  const peak = number(/Peak:\s+(-?[\d.]+|-inf) dBFS/);
  return { lufs: lufs <= -70 && peak > -70 && !repeat ? (await loudness(engine, file, true)).lufs : lufs, peak };
}

// ---- is the sound where it should be?

const SAMPLE_RATE = 8000;

/** The sound from second `from` on: index 0 is that moment, also when the file has no sound there. */
async function samples(engine: Engine, file: string, from = 0, seconds?: number): Promise<Float32Array> {
  const { seek, filter } = soundFrom(from);
  const { stdout } = await must(`reading the sound of ${file}`, engine.ffmpeg, ["-v", "error", "-nostdin", ...seek, "-i", file, "-map", "0:a:0", "-af", filter, ...(seconds ? ["-t", String(seconds)] : []),
    "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "f32le", "-"]);
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~3)));
}

/** Below this likeness the sound counts as not found. */
const FOUND = 0.3;
/** Seconds that can't be heard. */
const IN_SYNC = 0.005;
/** Places whose likeness is this close to the best one are as good, as in a loop or a steady tone. */
const AS_GOOD = 0.02;

/**
 * Where in `source` the sound at `at` in the finished file comes from, and how alike they are (1: the same). `others`: more places
 * that are as good. With `expect`, `time` is the one of them that is closest to it. An error if the sound is not in the source.
 */
export async function soundSource(engine: Engine, source: string, file: string, at: number, seconds = 2, expect?: number): Promise<{ time: number; likeness: number; others: number[] }> {
  if (!(at >= 0)) throw new MeltorError(`${at} s: a moment in the file starts at 0`);
  for (const f of [source, file]) if (!(await probe(engine, f)).audio) throw new MeltorError(`${f} has no sound`);
  const [src, part] = await Promise.all([samples(engine, source), samples(engine, file, at, seconds)]);
  if (!part.length) throw new MeltorError(`the sound of ${file} ends before ${at} s`);
  if (!part.some((x) => x !== 0)) throw new MeltorError(`${file} is silent at ${at} s`);
  if (src.length < part.length) throw new MeltorError(`${source} is shorter than ${short(part.length / SAMPLE_RATE)} s`);
  const { lag, likeness, others } = findIn(src, part), places = [lag, ...others].map((x) => x / SAMPLE_RATE);
  if (likeness < FOUND) throw new MeltorError(`the sound of ${file} at ${at} s is not in ${source}: the most similar place, at ${short(lag / SAMPLE_RATE)} s, has a likeness of only ${likeness.toFixed(2)}`);
  if (expect !== undefined) places.sort((a, b) => Math.abs(a - expect) - Math.abs(b - expect));
  return { time: places[0]!, likeness, others: places.filter((x) => Math.abs(x - places[0]!) > IN_SYNC) };
}

/**
 * The place in `src` that is most like `part`, at any volume (1: the same), and `others` that are as good. In blocks, so that a long recording needs little memory.
 */
export function findIn(src: Float32Array, part: Float32Array): { lag: number; likeness: number; others: number[] } {
  let n = 1 << 16;
  while (n < part.length * 4) n *= 2;
  const pr = new Float64Array(n), pi = new Float64Array(n), re = new Float64Array(n), im = new Float64Array(n), step = n - part.length + 1;
  pr.set(part);
  fft(pr, pi);
  const energy = (x: Float32Array) => x.reduce((s, y) => s + y * y, 0), own = energy(part), silence = part.length * 1e-9; // -90 dBFS
  const peaks: [lag: number, likeness: number][] = [];
  let best = -Infinity, lag = 0, before = -Infinity, rising = true;
  const peak = (at: number, like: number) => {
    if (like > best) { best = like; lag = at; }
    if (like >= best - AS_GOOD) peaks.push([at, like]);
  };
  for (let at = 0; at + part.length <= src.length; at += step) {
    re.fill(0); im.fill(0);
    re.set(src.subarray(at, at + n));
    fft(re, im);
    // Times the conjugate of the part's transform, and conjugated again: a second forward transform is then the inverse.
    for (let i = 0; i < n; i++) { const a = re[i]!, b = im[i]!; re[i] = a * pr[i]! + b * pi[i]!; im[i] = a * pi[i]! - b * pr[i]!; }
    fft(re, im);
    let here = energy(src.subarray(at, at + part.length));
    for (let k = at; k < at + step && k + part.length <= src.length; k++) {
      const like = re[k - at]! / n / Math.sqrt(own * Math.max(here, silence) + 1e-18);
      if (like < before && rising) peak(k - 1, before);
      rising = like > before || (like === before && rising);
      before = like;
      here += src[k + part.length]! ** 2 - src[k]! ** 2;
    }
  }
  if (rising) peak(src.length - part.length, before);
  return { lag, likeness: best, others: peaks.filter(([at, like]) => at !== lag && like >= best - AS_GOOD).map(([at]) => at) };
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

/** Width / height of a picture as players show it: with its pixels' shape, and turned. */
function shape(v: Stream): number {
  const [w, h] = (v.sample_aspect_ratio ?? "").split(":").map(Number), wide = (v.width! / v.height!) * (w && h ? w / h : 1);
  return (v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0) % 180 ? 1 / wide : wide;
}

/**
 * The same moment of several files side by side, as a PNG; HDR ones tone-mapped. All get the shape of the first file, with black
 * around a picture of another shape. A photo is the same at every moment.
 */
export async function compare(engine: Engine, files: readonly string[], at: number, out: string, width = 960): Promise<void> {
  if (!(at >= 0)) throw new MeltorError(`${at} s: a moment in a file starts at 0`);
  const dir = await mkdtemp(join(tmpdir(), "meltor-")), pictures: string[] = [], part = partOf(out);
  let box = "";
  try {
    for (const f of files) {
      const { streams: all = [], format } = await read(engine, f), v = all.find((s) => s.codec_type === "video");
      if (!v) throw new MeltorError(`${f} has no picture`);
      if (!box) {
        const w = width, h = Math.max(2, 2 * Math.round(width / shape(v) / 2));
        box = `scale=w='if(gt(dar,${w / h}),${w},max(2,2*round(${h}*dar/2)))':h='if(gt(dar,${w / h}),max(2,2*round(${w}/dar/2)),${h})',pad=${w}:${h}:-1:-1,setsar=1`;
      }
      const photo = /image2|_pipe/.test(format?.format_name ?? ""), length = Number(v.duration ?? format?.duration);
      const hdr = transferOf(v) !== "sdr" ? `${toneMap(v.color_transfer!)},` : "", png = join(dir, `${pictures.length}.png`), name = basename(f).replace(/[\\':%]/g, "_");
      // FFmpeg starts with the first picture after a moment, so inside the last one it finds none and says nothing.
      for (const from of photo ? [undefined] : at < length ? [at, Math.max(0, at - 1 / (rateOf(v) || 30))] : [at]) {
        if (await stat(png).then(() => true, () => false)) break;
        await must(`reading ${f}`, engine.ffmpeg, ["-v", "error", "-nostdin", "-y", ...(from === undefined ? [] : ["-ss", String(from)]), ...input(f), "-map", "0:v:0",
          "-vf", `${hdr}${box},drawtext=text='${name}':fontcolor=white:fontsize=22:box=1:boxcolor=black`, "-frames:v", "1", "-update", "1", png]);
      }
      if (!await stat(png).then(() => true, () => false)) throw new MeltorError(`${f} has no picture at ${at} s${length ? `: it ends at ${short(length)} s` : ""}`);
      pictures.push(png);
    }
    await must("comparing", engine.ffmpeg, ["-v", "error", "-nostdin", "-y", ...pictures.flatMap((p) => ["-i", p]), "-filter_complex", pictures.length > 1 ? `hstack=${pictures.length}` : "null", "-frames:v", "1", "-update", "1", part]);
    await rename(part, out);
  } finally { for (const f of [dir, part]) await rm(f, { recursive: true, force: true }); }
}
