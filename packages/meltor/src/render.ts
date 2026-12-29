/**
 * Renders an MLT project on the graphics card, straight to the file to deliver:
 *
 * 1. sound only, to a WAV, and its loudness (on the CPU, while the picture renders);
 * 2. picture only: melt with movit, encoded by NVENC. Several melts render pieces of the timeline at the same time, each
 *    one is watched and run again if it fails or hangs, and the pieces are joined without encoding them again;
 * 3. the sound as Opus, with the gain for the loudness asked for and its peaks limited; then both together.
 *
 * For HDR10, melt writes PQ in step 2 (pq.ts), and the metadata goes into the finished stream before step 3 (hdr10.ts), so
 * the picture is encoded once. Only where that can't be done, step 2 makes an HLG file, and NVENC encodes it again as PQ.
 */
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { type FileHandle, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { blackBelow, fadesOf } from "./background.ts";
import type { Engine } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import { addMetadata, CHECK_FRAMES, checkHdr10, encodeArgs, finishAv1, type HdrMetadata, LUT_MIME, LUT_NAME, LUT_SIZE, measure, MULTIPASS, parseMetadata, PQ_CODECS, readLut } from "./hdr10.ts";
import { ownSources } from "./cuts.ts";
import { countFrames, probe, MAXRATE } from "./media.ts";
import { hasGpuLut, lutsToGpu } from "./lut.ts";
import { plain, withLinks } from "./links.ts";
import type { Stretch } from "./look.ts";
import { autoJobs, bytes, endSlice, lowMemory, memorySlice, startMelt } from "./melt.ts";
import { describeLevels, encodeSound, levels, mixedFrames, mux, planSound, type SoundPlan, startMix } from "./mix.ts";
import { pictureId, pictureTag } from "./picture.ts";
import { choosePieces, encodeKey, PieceStore } from "./pieces.ts";
import { pqEngine, pqInOnePass } from "./pq.ts";
import { isStopping, lastLines, must } from "./process.ts";
import { Project } from "./project.ts";
import { ffprobe, hasGpuShadows, shadowsToGpu } from "./shadows.ts";
import { stretchSound } from "./speed.ts";
import { svgFonts } from "./svg-text.ts";
import { roundEven, short } from "./time.ts";
import { type Element, element, elements, formatXml, parseXml, properties, property, setProperty, walk } from "./xml.ts";
import { loudness } from "./verify.ts";

type Log = (line: string) => void;
/** Key frame distance. Pieces start at a multiple of it, so that the joined file has its key frames where a render of the whole timeline puts them. */
const GOP = 120, PRESET = "p6", CHUNK_SECONDS = 30;

export interface RenderSettings {
  /** An HLG project's output: "hlg", or "pq" for HDR10. SDR projects stay SDR. */
  transfer?: "hlg" | "pq" | undefined;
  /** Default: av1_nvenc. Or hevc_nvenc. */
  vcodec?: string | undefined;
  /** Quality, lower is better: 0 to 63, with hevc_nvenc to 51. Default 18; PQ: 24, or 16 with hevc_nvenc. */
  cq?: number | undefined;
  /** "6k" to "512k". Default "320k". */
  abitrate?: string | undefined;
  /** Loudness of the sound, -70 to 0 LUFS; null: leave it alone. Default -14. */
  lufs?: number | null | undefined;
  /** The highest true peak of the sound, -24 to 0 dBFS; null: no limit. Sound that stays below it is not touched. Default -1, or null when `lufs` is null. */
  peak?: number | null | undefined;
  /** Memory all renderers may use together. Default: 70 % of the RAM available when the render starts, at most "20G". At least "1G". */
  memoryMax?: string | undefined;
  /** Renderers at the same time. Default: as many as fit in the memory, at most 3. */
  jobs?: number | undefined;
  /** A renderer that makes no progress for this long is run again, and a scene in the browser that gives no frame and no answer for this long ends the render. Default 180; 0: wait forever. */
  stallSeconds?: number | undefined;
  /** How often a failed or stuck piece is run again. Default 2. */
  retries?: number | undefined;
  /** Decoder threads per source file. Default 2; 0: one per core (a little faster, much more memory). */
  decoderThreads?: number | undefined;
  /** PQ in .mkv: "default", a .cube file, or "none" (default). */
  sdrLut?: string | undefined;
  /** PQ: "auto" (measured, default), "none" or "PEAK,MAXCLL,MAXFALL" in nits. */
  hdrMetadata?: string | undefined;
  /** PQ: encoder and quality of the HLG file in between, where one is needed. Default: the encoder of the PQ file, 14. */
  hlgVcodec?: string | undefined;
  hlgCq?: number | undefined;
  /** Render only these frames, first and last. */
  frames?: readonly [first: number, last: number] | undefined;
  /** Use pieces of the picture that an earlier render left and that would be the same now. Default true. */
  reuse?: boolean | undefined;
}

/** What `--preset youtube` means: the HDR10 file tested on YouTube. */
export const YOUTUBE: RenderSettings = { transfer: "pq", sdrLut: "default" };

interface Encode { vcodec: string; cq: number }
export interface Plan extends Encode, SoundPlan {
  pq: boolean;
  hlg: Encode;
  metadata: "auto" | HdrMetadata | undefined;
  lut: string | undefined;
  jobs: number;
  stallSeconds: number;
  retries: number;
  reuse: boolean;
}

/** The highest `-cq` of the encoders, and the bitrates Opus takes, in bit/s. */
const MAX_CQ: Record<string, number> = { av1_nvenc: 63, hevc_nvenc: 51 }, OPUS = [6000, 512_000] as const;
/** Without --stall-seconds. */
export const STALL_SECONDS = 180;
/** Less than the smallest cap that is chosen without --memory-max. */
const LEAST_MEMORY = 2 ** 30;

/** Stops on numbers that are out of their range, whatever the video is. */
export function checkSettings(s: RenderSettings): void {
  const vcodec = s.vcodec ?? "av1_nvenc", whole = (from: number) => (n: number) => Number.isInteger(n) && n >= from, within = (from: number, to: number) => (n: number) => n >= from && n <= to;
  const cq = MAX_CQ[vcodec] ?? 63, hlgCq = MAX_CQ[s.hlgVcodec ?? vcodec] ?? 63;
  for (const [name, n, fits, expected] of [
    ["cq", s.cq, within(0, cq), `0 to ${cq}`], ["hlg-cq", s.hlgCq, within(0, hlgCq), `0 to ${hlgCq}`],
    ["lufs", s.lufs, within(-70, 0), `-70 to 0, or off${s.lufs && s.lufs > 0 && s.lufs <= 70 ? `. Did you mean -${s.lufs}?` : ""}`],
    ["jobs", s.jobs, whole(1), "a whole number from 1"], ["decoder-threads", s.decoderThreads, whole(0), "a whole number from 0"],
    ["stall-seconds", s.stallSeconds, within(0, Infinity), "0 or more"], ["retries", s.retries, whole(0), "a whole number from 0"],
  ] as const) if (n != null && !fits(n)) throw new MeltorError(`--${name} ${n}: expected ${expected}`);
  if (s.abitrate !== undefined) {
    const [, n, unit = ""] = /^(\d+(?:\.\d+)?)([kKM]?)$/.exec(s.abitrate) ?? [], rate = Number(n) * (unit === "M" ? 1e6 : unit ? 1000 : 1);
    if (!within(...OPUS)(rate)) throw new MeltorError(`--abitrate ${s.abitrate}: expected ${OPUS[0] / 1000}k to ${OPUS[1] / 1000}k, such as 320k`);
  }
  const memory = bytes(planSound(s).memoryMax);
  if (memory !== undefined && memory < LEAST_MEMORY) throw new MeltorError(`--memory-max ${s.memoryMax}: expected 1G or more; one renderer of a 4K video can need 4G`);
}

/** Fill in the defaults and stop on settings that can't work, before anything is rendered. */
export function planRender(s: RenderSettings, output: string, hlg: boolean): Plan {
  checkSettings(s);
  const pq = s.transfer === "pq", ext = extname(output).toLowerCase(), vcodec = s.vcodec ?? "av1_nvenc", lut = s.sdrLut === "none" ? undefined : s.sdrLut;
  if (s.transfer !== undefined && s.transfer !== "hlg" && !pq) throw new MeltorError(`transfer "${String(s.transfer)}": expected hlg or pq`);
  if (ext !== ".mkv" && ext !== ".mp4") throw new MeltorError(`${basename(output)}: the output is a .mp4 or .mkv file`);
  if (pq) {
    if (!hlg) throw new MeltorError('HDR10 is made from an HLG video, and this one is SDR. Set color: "hlg" in video(), or render it without --preset youtube and --transfer pq');
    if (lut && ext !== ".mkv") throw new MeltorError(`${basename(output)}: the SDR table travels as an attachment, which only .mkv has. Use a .mkv name, or --sdr-lut none`);
  } else {
    if (lut) throw new MeltorError("--sdr-lut needs --transfer pq (YouTube ignores a table attached to an HLG file)");
    if (s.hdrMetadata !== undefined && s.hdrMetadata !== "auto") throw new MeltorError("--hdr-metadata needs --transfer pq (HLG doesn't use it)");
  }
  const hlgVcodec = s.hlgVcodec ?? vcodec;
  for (const c of [vcodec, hlgVcodec]) if (c !== "av1_nvenc" && c !== "hevc_nvenc") throw new MeltorError(`${c}: the picture is encoded with av1_nvenc or hevc_nvenc`);
  return {
    pq, vcodec, cq: s.cq ?? (pq ? PQ_CODECS[vcodec]!.cq : 18), hlg: { vcodec: hlgVcodec, cq: s.hlgCq ?? 14 }, lut,
    metadata: !pq || s.hdrMetadata === "none" ? undefined : s.hdrMetadata === undefined || s.hdrMetadata === "auto" ? "auto" : parseMetadata(s.hdrMetadata),
    ...planSound(s), jobs: s.jobs ?? 0, stallSeconds: s.stallSeconds ?? STALL_SECONDS, retries: s.retries ?? 2, reuse: s.reuse ?? true,
  };
}

export interface ProjectInfo {
  frames: number;
  hlg: boolean;
  fps: number;
  /** The same as a fraction, such as 60000/1001. */
  rate: string;
  width: number;
  height: number;
}

/** What melt takes for a project without a <profile>: MLT's dv_pal. */
const NO_PROFILE = {
  description: "DV/DVD PAL", width: "720", height: "576", progressive: "0", sample_aspect_num: "16", sample_aspect_den: "15",
  display_aspect_num: "4", display_aspect_den: "3", frame_rate_num: "25", frame_rate_den: "1", colorspace: "601",
};

/** A project with its times in frames, its profile and an absolute `root`, as melt takes them. */
export async function readProject(mlt: string): Promise<{ root: Element; info: ProjectInfo }> {
  if (!existsSync(mlt)) throw new MeltorError(`${mlt} does not exist`);
  const root = parseXml(await readFile(mlt, "utf8"), mlt), tractor = [...walk(root)].filter((e) => e.tag === "tractor").at(-1);
  if (!tractor) throw new MeltorError(`${mlt}: no timeline (<tractor>) in it`);
  if (root.attrs["profile"]) throw new MeltorError(`${mlt}: the profile "${root.attrs["profile"]}" is only a name. Write its size and frame rate in a <profile> element`);
  if (root.attrs["root"]) root.attrs["root"] = resolve(root.attrs["root"]); // a relative one starts at the current folder
  let profile = elements(root, "profile")[0];
  if (!profile) root.children.unshift(profile = element("profile", { ...NO_PROFILE }));
  const [num, den, width, height] = ["frame_rate_num", "frame_rate_den", "width", "height"].map((k) => Number(profile.attrs[k])) as [number, number, number, number];
  if (!(num > 0 && den > 0)) throw new MeltorError(`${mlt}: the <profile> has no frame rate (frame_rate_num and frame_rate_den)`);
  countInFrames(root, num / den, mlt);
  const longest = playtimes(root).get(tractor), out = position(tractor.attrs["out"]), frames = out === undefined ? longest : Math.min(out + 1, longest ?? Infinity);
  if (frames === undefined) throw new MeltorError(`${mlt}: the length of the timeline is not known. Give its <tractor> an out="…", its last frame`);
  if (!(frames > 0)) throw new MeltorError(`${mlt}: the timeline is empty`);
  return { root, info: { frames, hlg: properties(tractor)["shotcut:colorTransfer"] === "arib-std-b67", fps: num / den, rate: `${num}/${den}`, width, height } };
}

const position = (v: string | undefined): number | undefined => (v === undefined || !Number.isFinite(Number(v)) ? undefined : Number(v));

/**
 * How many frames melt plays of the sources, playlists and tractors of a project; undefined where only the file can tell, or
 * where something is written in a way that isn't read here. A tractor is as long as its longest track, whatever its `out`
 * says, and a clip can't go past the `length` of its source. Everything stands before what refers to it.
 */
export function playtimes(root: Element): Map<Element, number | undefined> {
  const byId = new Map<string | undefined, Element>(), lengths = new Map<Element, number | undefined>(), found = new Map<Element, number | undefined>();
  const cut = (e: Element, length: number | undefined): number | undefined => {
    const out = position(e.attrs["out"]), last = length === undefined ? out : out === undefined || out < 0 || out >= length ? Math.max(0, length - 1) : out;
    return last === undefined ? undefined : Math.abs(last - Math.min(position(e.attrs["in"]) ?? 0, length === undefined ? Infinity : Math.max(0, length - 1))) + 1;
  };
  /** Without `in` and `out` of its own, an entry or a track is as long as what it plays. */
  const refer = (e: Element): number | undefined => {
    const of = byId.get(e.attrs["producer"]);
    return of && (e.attrs["in"] === undefined && e.attrs["out"] === undefined ? found.get(of) : cut(e, lengths.get(of)));
  };
  for (const e of elements(root)) {
    const kids = elements(e).filter((c) => c.tag !== "property" && c.tag !== "properties" && c.tag !== "filter" && c.tag !== "transition");
    let length: number | undefined;
    if (e.tag === "producer" || e.tag === "chain") length = position(properties(e)["length"]);
    else if (e.tag === "playlist") length = kids.reduce<number | undefined>((n, c) => { const m = c.tag === "blank" ? position(c.attrs["length"]) : c.tag === "entry" ? refer(c) : undefined; return n === undefined || m === undefined ? undefined : n + m; }, 0);
    else if (e.tag === "tractor") length = kids.reduce<number | undefined>((n, c) => { const m = c.tag === "track" ? refer(c) : undefined; return n === undefined || m === undefined ? undefined : Math.max(n, m); }, 0);
    byId.set(e.attrs["id"], e);
    lengths.set(e, length);
    found.set(e, e.tag === "producer" || e.tag === "chain" ? cut(e, length) : length);
  }
  return found;
}

/**
 * Times as frames, as MLT counts them: Shotcut saves "00:00:01.500", and a time code is "00:00:01:15". Undefined for a time
 * code at 29.97 or 59.94 fps, which leaves numbers out.
 */
export function toFrames(time: string, fps: number): number | undefined {
  if (!time.includes(":")) return Number(time);
  const parts = time.replace(",", ".").split(/[:;]/).map(Number), clock = /[.,]/.test(time);
  if (parts.some(Number.isNaN) || parts.length > (clock ? 3 : 4) || (!clock && !Number.isInteger(fps))) return undefined;
  const frames = clock ? 0 : parts.pop()!, [s = 0, m = 0, h = 0] = parts.reverse(), exact = fps * s, down = Math.floor(exact);
  return Math.floor(fps * h * 3600) + Math.floor(fps * m * 60) + (exact - down === 0.5 ? down + (down % 2) : Math.round(exact)) + frames;
}

/** Everything here counts in frames, so other times in the project become frames once, when it is read. */
function countInFrames(root: Element, fps: number, name: string): void {
  const frames = (time: string): string => {
    if (!time.includes(":")) return time;
    const n = toFrames(time, fps);
    if (n === undefined) throw new MeltorError(`${name}: can't read the time ${time}`);
    return String(n);
  };
  for (const e of walk(root)) {
    for (const k of ["in", "out", "length"]) if (e.attrs[k] !== undefined) e.attrs[k] = frames(e.attrs[k]);
    if (e.tag === "producer" || e.tag === "chain") { const { length } = properties(e); if (length?.includes(":")) setProperty(e, "length", frames(length)); }
  }
}

/** How many frames are rendered; an error if they are not all in the video. */
export function windowFrames(window: readonly [number, number] | undefined, info: ProjectInfo): number {
  if (!window) return info.frames;
  if (!(window[0] >= 0 && window[0] <= window[1] && window[1] < info.frames)) throw new MeltorError(`frames ${window[0]}-${window[1]} are not all in the video, which has 0-${info.frames - 1}`);
  return window[1] - window[0] + 1;
}

/**
 * The same for the frames from `from` to `to` of the timeline: the pieces start at multiples of the key frame distance, except
 * the first one, which starts at `from`. The first and the last one are one with their neighbour if they would be very short.
 */
export function planSpan(from: number, to: number, jobs: number, frames: number, gop = GOP): [number, number][] {
  const start = from - from % gop, out = planPieces(to - start + 1, jobs, frames, gop).map(([a, b]): [number, number] => [Math.max(from, a + start), b + start]), short = ([a, b]: [number, number]) => b - a + 1 < gop / 2;
  if (out.length > 1 && short(out[0]!)) out.splice(0, 2, [from, out[1]![1]]);
  if (out.length > 1 && short(out.at(-1)!)) out.splice(-2, 2, [out.at(-2)![0], to]);
  return out;
}

/** Services that play a media file, also at another speed. */
export const isMedia = (service: string | undefined): boolean => !!service?.startsWith("avformat") || service === "timewarp";

/**
 * The copy of the project that melt renders. Every playlist gets `autoclose`: without it melt keeps the decoder of every
 * clip it has passed, and a long 4K video runs out of memory. (Shotcut must not get it: it breaks going back.)
 *
 * `picture`: for the picture pass, whose sound is thrown away but which MLT would still compute on its only render thread.
 * Sound tracks become one blank of the same length, so that the track numbers stay, and sources lose their sound.
 */
export function renderCopy(root: Element, folder: string, picture: boolean): Element {
  const copy = structuredClone(root);
  copy.attrs["root"] ||= folder; // relative paths still start at the project's folder
  const all = [...walk(copy)];
  if (picture) {
    const playlists = new Map(all.filter((e) => e.tag === "playlist").map((e) => [e.attrs["id"], e]));
    for (const track of all.filter((e) => e.tag === "tractor").flatMap((e) => elements(e, "track"))) {
      const list = playlists.get(track.attrs["producer"]);
      if (!list || !["video", "both"].includes(track.attrs["hide"] ?? "")) continue;
      const length = elements(list).reduce((n, e) => n + (e.tag === "blank" ? Number(e.attrs["length"]) : e.tag === "entry" ? Number(e.attrs["out"]) - Number(e.attrs["in"]) + 1 : 0), 0);
      list.children = list.children.filter((e) => typeof e === "string" || (e.tag !== "blank" && e.tag !== "entry"));
      if (length) list.children.push(element("blank", { length: String(length) }));
    }
    for (const p of all) if ((p.tag === "producer" || p.tag === "chain") && isMedia(properties(p)["mlt_service"])) {
      const old = elements(p, "property").find((x) => x.attrs["name"] === "audio_index");
      if (old) old.children = ["-1"];
      else { const at = p.children.findLastIndex((c) => typeof c !== "string" && c.tag === "property"); p.children.splice(at + 1, 0, property("audio_index", "-1")); }
    }
  }
  for (const e of all) if (e.tag === "playlist") setProperty(e, "autoclose", "1");
  return copy;
}

/**
 * In a copy that is rendered: let held clips that have filters run to the end of their time on screen. MLT counts keyframes
 * by the producer's position, which stops at the producer's `out`: the source's last frame, or the only one of a still. The
 * project itself keeps that `out`, because only melty from v0.2.1 on can start on a held frame. Returns how many there are.
 */
export function extendHeld(copy: Element, apply = true): number {
  const ends = new Map<string | undefined, number>();
  for (const e of walk(copy)) if (e.tag === "entry") ends.set(e.attrs["producer"], Math.max(ends.get(e.attrs["producer"]) ?? 0, Number(e.attrs["out"])));
  let held = 0;
  for (const p of walk(copy)) {
    const end = ends.get(p.attrs["id"]);
    if (p.tag !== "producer" || end === undefined || !(end > Number(p.attrs["out"])) || !elements(p, "filter").length) continue;
    const { mlt_service: service, eof, length } = properties(p);
    if (!isMedia(service) || eof !== "pause" || !(Number(length) > end)) continue;
    if (apply) p.attrs["out"] = String(end);
    held++;
  }
  return held;
}

/**
 * Split frames 0..n-1 into pieces [first, last] for `jobs` renderers, taken in order. The last ones are a quarter as long:
 * parts of a video render at very different speeds, and small pieces at the end keep every renderer busy.
 */
export function planPieces(n: number, jobs: number, frames: number, gop = GOP): [number, number][] {
  if (jobs <= 1 || n <= gop) return [[0, n - 1]];
  const up = (f: number) => Math.max(gop, Math.ceil(f / gop) * gop), size = up(Math.min(frames, Math.ceil(n / (2 * jobs)))), small = up(Math.floor(size / 4));
  const tail = Math.min(n, 2 * jobs * small), out: [number, number][] = [];
  for (let a = 0; a < n;) { const step = a + size <= n - tail ? size : small; out.push([a, Math.min(a + step, n) - 1]); a += step; }
  return out;
}

export function pictureArgs(mlt: string, out: string, { vcodec, cq }: Encode, hlg: boolean, span?: readonly [number, number]): string[] {
  return [mlt, ...(span ? [`in=${span[0]}`, `out=${span[1]}`] : []), "-consumer", "qglsl", `0=avformat:${out}`, "terminate_on_pause=1", "real_time=-1",
    // Without this format movit converts BT.2020 to Rec.709 primaries while the file still says BT.2020: reds turn pink.
    "0.mlt_image_format=yuv420p10", "0.f=mp4", "0.an=1", `0.vcodec=${vcodec}`, "0.pix_fmt=p010le", `0.preset=${PRESET}`, "0.tune=hq", "0.rc=vbr", `0.multipass=${MULTIPASS}`, `0.cq=${cq}`, `0.g=${GOP}`, "0.vb=0", `0.vmaxrate=${MAXRATE}`, `0.vbufsize=${MAXRATE}`,
    // Never add colorspace=2020 here: it resets the format to PAL and leaks memory.
    ...(hlg ? ["0.color_primaries=bt2020", "0.color_trc=arib-std-b67"] : [])];
}

// ---- the watchdog

/** melt goes on printing frames after NVENC fails, and then hangs without an end. */
const ENCODER_ERROR = /[^\r\n]*(EncodePicture failed|error with video encode|OpenEncodeSessionEx failed|Failed locking bitstream buffer)[^\r\n]*/i;

/** Reads a melt's log as it grows: the last frame it printed, and the first encoder error. */
export class LogWatch {
  frame = -1;
  error: string | undefined;
  readonly #path: string;
  #at = 0;
  #rest = "";
  constructor(path: string) { this.#path = path; }

  async poll(): Promise<void> {
    let f: FileHandle | undefined;
    try {
      f = await open(this.#path, "r");
      const { size } = await f.stat();
      if (size <= this.#at) return;
      const b = Buffer.alloc(size - this.#at), { bytesRead } = await f.read(b, 0, b.length, this.#at);
      this.#at += bytesRead;
      const text = this.#rest + b.toString("latin1", 0, bytesRead);
      for (const m of text.matchAll(/Current Frame:\s*(\d+)/g)) this.frame = Math.max(this.frame, Number(m[1]));
      this.error ??= ENCODER_ERROR.exec(text)?.[0].trim();
      this.#rest = text.slice(-256); // a line split between two reads is still found
    } catch { /* not there yet */ } finally { await f?.close(); }
  }
}

export interface Piece { label: string; span?: readonly [number, number]; frames: number; out: string; log: string }
export interface WatchOptions {
  stallSeconds: number;
  retries: number;
  retryDelay?: number;
  poll?: number;
  grace?: number;
  /** Runs when a piece is finished and right. */
  done?: (piece: Piece) => Promise<void>;
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const ended = (p: ChildProcess): boolean => p.pid === undefined || p.exitCode !== null || p.signalCode !== null;

/** SIGTERM, then SIGKILL. A program stuck in the graphics driver may survive both; it is then left behind. */
async function stop(p: ChildProcess, log: Log, grace: number): Promise<void> {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (ended(p)) return;
    p.kill(signal);
    for (const end = Date.now() + grace; !ended(p) && Date.now() < end;) await wait(50);
  }
  if (!ended(p)) log(`warning: melt (process ${p.pid}) did not stop, maybe stuck in the graphics driver; going on without it`);
}

/**
 * Run a melt for every piece, `jobs` at a time and in order. One is stopped and run again, `retries` times at most, when
 * its log has an encoder error, when neither its frame counter nor its file has grown for `stallSeconds`, or when it ends
 * with an error or the wrong number of frames. The log of every failed try is kept. One that was killed ran out of memory
 * (with the graphics memory full, the driver moves textures into the RAM): then its piece waits for the others, with one
 * renderer less from there on, and that try doesn't count.
 */
export async function runPieces(pieces: readonly Piece[], jobs: number, run: (piece: Piece, log: number) => ChildProcess, count: (file: string) => Promise<number>, o: WatchOptions, log: Log): Promise<void> {
  const { retryDelay = 10, poll = 500, grace = 10_000 } = o, queue = pieces.map((piece) => ({ piece, attempt: 1, after: 0 }));
  let failed = false, active = Math.max(1, jobs);
  const tryLog = (p: Piece, n: number) => p.log.replace(/(\.\w+)$/, `.attempt${n}$1`);

  const once = async (piece: Piece, attempt: number): Promise<{ why: string; hint: string; killed?: boolean } | undefined> => {
    const file = await open(piece.log, "w"), t0 = Date.now(), watch = new LogWatch(piece.log);
    let p: ChildProcess | undefined, moved = t0, frame = -1, size = -1;
    try {
      p = run(piece, file.fd);
      let broken: Error | undefined;
      p.on("error", (e) => { broken = e; });
      for (;;) {
        for (const end = Date.now() + poll; Date.now() < end && !ended(p) && !broken;) await wait(Math.min(100, poll));
        const over = ended(p) || !!broken;
        await watch.poll();
        const now = Date.now(), bytes_ = await stat(piece.out).then((s) => s.size, () => -1);
        if (watch.frame > frame || bytes_ > size) [frame, size, moved] = [Math.max(frame, watch.frame), Math.max(size, bytes_), now];
        if (isStopping()) { failed = true; throw new MeltorError("stopped"); }
        if (failed) return { why: "another piece failed", hint: "" };
        if (watch.error) return { why: `encoder error: ${watch.error}`, hint: " (does another program use the encoder?)" };
        if (broken) return { why: broken.message, hint: "" };
        if (!over) {
          if (o.stallSeconds && now - moved > o.stallSeconds * 1000) return { why: `no progress for ${Math.round((now - moved) / 1000)} s (last frame ${frame}; --stall-seconds ${o.stallSeconds})`, hint: "" };
          continue;
        }
        const code = p.exitCode ?? p.signalCode, killed = code === 137 || code === "SIGKILL", got = await count(piece.out);
        if (code !== 0 || (piece.span ? got !== piece.frames : got < piece.frames))
          return { why: `melt ended with ${code}, ${Math.max(0, got)} of ${piece.frames} frames`, killed, hint: killed ? " (out of memory? fewer --jobs, a higher --memory-max, or close other programs)" : "" };
        const s = Math.max((now - t0) / 1000, 0.001);
        if (piece.span) log(`  ${piece.label}: ${s.toFixed(0)} s (${(piece.frames / s).toFixed(1)} fps)${attempt > 1 ? `, attempt ${attempt}` : ""}`);
        return undefined;
      }
    } finally {
      if (p) await stop(p, log, grace);
      await file.close();
    }
  };

  const worker = async (): Promise<void> => {
    while (queue.length && !failed) {
      const i = queue.findIndex((q) => q.after <= Date.now());
      if (i < 0) { await wait(Math.min(100, poll)); continue; }
      const { piece, attempt } = queue.splice(i, 1)[0]!, shared = active > 1, bad = await once(piece, attempt);
      if (!bad) { await o.done?.(piece); continue; }
      if (failed) continue;
      const crowded = bad.killed && shared; // others were at work when it began, also if they are done by now
      if (attempt > o.retries && !crowded) {
        failed = true;
        const earlier = Array.from({ length: attempt - 1 }, (_, k) => tryLog(piece, k + 1));
        throw new MeltorError(`${piece.label} failed ${attempt} time${attempt > 1 ? "s" : ""}, last: ${bad.why}${bad.hint}. Log: ${piece.log}${earlier.length ? ` (earlier: ${earlier.join(", ")})` : ""}`);
      }
      const kept = tryLog(piece, attempt), delay = retryDelay * attempt;
      await rename(piece.log, kept);
      await rm(piece.out, { force: true });
      if (crowded) {
        // No await from here on: the others look into the queue when they are done, and end when it is empty.
        const last = active === 1;
        if (!last) active--;
        queue.unshift({ piece, attempt, after: 0 });
        log(`  ${piece.label}: ${bad.why}, probably out of memory; going on with ${active} at a time (log ${kept})`);
        if (last) continue;
        return;
      }
      log(`  ${piece.label}: ${bad.why}; stopped, try ${attempt + 1} of ${o.retries + 1} in ${delay} s (log ${kept})${bad.hint}`);
      queue.unshift({ piece, attempt: attempt + 1, after: Date.now() + delay * 1000 });
    }
    active--;
  };
  const results = await Promise.allSettled(Array.from({ length: Math.max(1, jobs) }, worker));
  for (const r of results) if (r.status === "rejected") throw r.reason;
}

// ---- the render

interface PictureJob { mlt: string; out: string; frames: number; info: ProjectInfo; encode: Encode; plan: Plan; work: string; fonts: string | undefined; store: PieceStore; again?: boolean }

async function picture(engine: Engine, job: PictureJob, log: Log): Promise<void> {
  const { mlt, out, frames, info, encode, plan, work, fonts, store, again } = job;
  const low = lowMemory(plan.memoryMax);
  if (low) log(low);
  const jobs = plan.jobs || await autoJobs(plan.memoryMax, log), first = plan.frames?.[0] ?? 0;
  await store.open();
  const { used, missing } = choosePieces(plan.reuse ? await store.current() : [], [first, first + frames - 1], GOP);
  const spans = missing.flatMap(([from, to]) => planSpan(from, to, jobs, roundEven(CHUNK_SECONDS * info.fps)));
  const run = (memory: { slice?: string | undefined; memoryMax?: string }) => (p: Piece, fd: number) => startMelt(engine, pictureArgs(mlt, p.out, encode, info.hlg, p.span), { log: fd, cwd: work, decoderThreads: plan.decoderThreads, fonts, ...memory });
  const count = (f: string) => (existsSync(f) ? countFrames(engine, f) : Promise.resolve(-1));
  if (!used.length && spans.length === 1) {
    await rm(out, { force: true });
    await runPieces([{ label: "the picture", ...(plan.frames ? { span: plan.frames } : {}), frames, out, log: join(work, "melt-picture.log") }], 1, run({ memoryMax: plan.memoryMax }), count, plan, log);
    return;
  }
  const time = (f: number) => short(f / info.fps), length = ([a, b]: readonly [number, number]) => b - a + 1, all = used.map(({ span, path }) => ({ span, path }));
  if (used.length) log(`picture: ${time(used.reduce((n, u) => n + length(u.span), 0))} of ${time(frames)} s are unchanged and used again`);
  if (spans.length) {
    const slice = await memorySlice(plan.memoryMax), share = bytes(plan.memoryMax);
    log(`picture: ${spans.length} piece${spans.length === 1 ? "" : "s"} of up to ${Math.max(...spans.map(length))} frames, ${Math.min(jobs, spans.length)} at a time`);
    const pieces = spans.map((span, i): Piece & { span: readonly [number, number] } => {
      const name = join(store.dir, String(i).padStart(4, "0"));
      return { label: `piece ${i + 1} (${time(span[0])}-${time(span[1] + 1)} s)`, span, frames: length(span), out: `${name}.mp4`, log: `${name}.log` };
    });
    await store.see(spans);
    let peak: number | undefined;
    const done = async ({ span, out }: Piece): Promise<void> => { all.push({ span: span!, path: await store.keep(span!, out) }); };
    try { await runPieces(pieces, jobs, run(slice ? { slice } : { memoryMax: share === undefined ? plan.memoryMax : String(Math.floor(share / jobs)) }), count, { ...plan, done }, log); } finally { if (slice) peak = endSlice(slice); }
    if (peak) log(`picture: at most ${peak.toFixed(1)} GB of memory`);
  }
  const list = join(store.dir, "list.txt");
  await writeFile(list, all.sort((x, y) => x.span[0] - y.span[0]).map((p) => `file '${p.path.replaceAll("'", "'\\''")}'\n`).join(""));
  try {
    await must("joining the pieces", engine.ffmpeg, ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-map", "0:v:0", "-c", "copy", out]);
    const got = await countFrames(engine, out);
    if (got !== frames) throw new MeltorError(`the joined picture has ${got} frames instead of ${frames}`);
  } catch (e) {
    if (!used.length || again || isStopping()) throw e; // once: this time every piece is new or was just made
    log(`${message(e)}; a piece from an earlier render may be damaged, so they are made again`);
    for (const u of used) await rm(u.path, { force: true });
    return picture(engine, { ...job, again: true }, log);
  }
  await store.tidy(all.map((p) => p.span));
}

/** HDR10 from the HLG file `src`, which changes: for what melt can't write as PQ. */
async function hlgToHdr10(engine: Engine, src: string, dst: string, { vcodec, cq }: Encode, rate: string, md: HdrMetadata | undefined): Promise<void> {
  const av1 = vcodec === "av1_nvenc", encoded = av1 ? `${dst}.encoded.mp4` : dst;
  if (md && !av1) await addMetadata(src, md); // hevc_nvenc copies it from there
  await must("the HDR10 encoding", engine.ffmpeg, ["-v", "error", "-nostdin", "-y", "-i", src, "-map", "0:v:0", ...encodeArgs(vcodec, cq, GOP, PRESET), encoded]);
  if (av1) { await finishAv1(engine, encoded, dst, rate, md); await rm(encoded); }
}

/** The check before an HDR10 render: a few small frames the whole way. `pq`: the engine that writes PQ, or undefined where HLG comes first. */
const tryHdr10 = (engine: Engine, pq: Engine | undefined, encode: Encode): Promise<void> => checkHdr10(engine, encode.vcodec, async (hlg, dir, md) => {
  const out = join(dir, "out.mp4"), mlt = join(dir, "check.mlt"), raw = join(dir, "raw.mp4"), log = join(dir, "melt.log");
  if (!pq) { await hlgToHdr10(engine, hlg, out, encode, "30/1", md); return out; }
  const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: true });
  p.add(p.track("grey", "video"), { path: hlg, start: 0, frames: CHECK_FRAMES });
  await writeFile(mlt, p.toXml());
  const fd = await open(log, "w");
  try {
    const melt = startMelt(pq, pictureArgs(mlt, raw, encode, true), { log: fd.fd, cwd: dir, decoderThreads: 1 }), code = await new Promise<number>((done) => { melt.on("close", (c) => done(c ?? 1)); melt.on("error", () => done(1)); });
    if (code) throw new MeltorError(`melt ended with ${code}:\n${lastLines((await readFile(log, "latin1")).replace(/\r/g, "\n"), 5)}`);
  } finally { await fd.close(); }
  await finishAv1(engine, raw, out, "30/1", md);
  return out;
});

/** Writes the SDR table and returns ffmpeg's options to attach it. */
async function attachLut(plan: Plan, work: string, log: Log): Promise<string[]> {
  if (!plan.lut) return [];
  const cube = join(work, LUT_NAME), { text, size } = await readLut(plan.lut);
  await writeFile(cube, text);
  log(`SDR table: ${plan.lut} (${size} points)${size === LUT_SIZE ? "" : `; only ${LUT_SIZE} points have worked on YouTube`}`);
  if (!plan.metadata) log("warning: YouTube has only been seen using the table when the HDR metadata is there too");
  return ["-attach", cube, "-metadata:s:t", `mimetype=${LUT_MIME}`];
}

/** Render `mlt` to `out`, which must not exist. `work` holds the logs and the files in between. */
export async function render(engine: Engine, mlt: string, out: string, settings: RenderSettings, work: string, log: Log): Promise<Plan & { total: number; info: ProjectInfo; fades: Stretch[] }> {
  work = resolve(work); // melt runs in it, and finds its own program and its fonts there
  if (existsSync(out)) throw new MeltorError(`${out} exists already`);
  const { root, info } = await readProject(mlt), plan = planRender(settings, out, info.hlg), frames = windowFrames(plan.frames, info);
  if (plan.lut) await readLut(plan.lut);
  const folder = dirname(resolve(mlt)), name = plain(basename(mlt, ".mlt"));
  await mkdir(work, { recursive: true });
  log(`rendering ${frames} frames (${short(frames / info.fps)} s), ${info.hlg ? (plan.pq ? "HLG to HDR10" : "HLG") : "SDR"}`);
  const made = pictureTag(out, await pictureId(engine, root, folder, plan.frames)); // before the render: a file may change while it runs
  const soundMlt = join(work, `${name}.sound.mlt`), pictureMlt = join(work, `${name}.picture.mlt`), wav = join(work, "sound.wav"), opus = join(work, "sound.mka"), video = join(work, "picture.mp4");
  const sounds = renderCopy(root, folder, false), stretched = join(work, "speed");
  await rm(stretched, { recursive: true, force: true });
  await mkdir(stretched);
  await stretchSound(engine, sounds, folder, stretched, mixedFrames(plan.frames, info.fps));
  await writeFile(soundMlt, formatXml(await withLinks(sounds, folder, work, "links-sound")));
  const copy = renderCopy(root, folder, true);
  ownSources(copy);
  if (extendHeld(copy, engine.holdsFrames) && !engine.holdsFrames) log("warning: this engine is older than melty v0.2.1: keyframes stop where a clip's source ends, also in stills of clips that are not rendered");
  await lutsToGpu(copy, folder, hasGpuLut(engine), log);
  const look = ffprobe(engine);
  if (hasGpuShadows(engine)) await shadowsToGpu(copy, engine, log, look);
  const fonts = await svgFonts(copy, folder, join(work, "svg"), log);
  await blackBelow(copy, engine, folder, work, info, look);
  let twice: string | undefined, melty = engine;
  if (plan.pq) {
    twice = plan.vcodec === "av1_nvenc" ? pqInOnePass(copy) : plan.vcodec;
    if (twice) log(`HDR10 in two steps, which is slower, because of ${twice}: an HLG file, then PQ`);
    else melty = await pqEngine(engine, join(work, "pq-engine"));
    await tryHdr10(engine, twice ? undefined : melty, plan);
  }
  await writeFile(pictureMlt, formatXml(await withLinks(copy, folder, work, "links")));
  await rm(wav, { force: true });

  const t0 = Date.now(), seconds = () => (Date.now() - t0) / 1000, sound = await startMix(engine, soundMlt, wav, join(work, "melt-sound.log"), plan, info.fps);
  try {
    const encode = twice ? plan.hlg : plan, store = new PieceStore(work, await encodeKey(engine, [...pictureArgs("", "", encode, info.hlg), melty === engine ? "" : "pq"]), engine, copy, folder);
    await picture(melty, { mlt: pictureMlt, out: video, frames, info, encode, plan, work, fonts, store }, log);
    log(`picture: ${seconds().toFixed(0)} s (${(frames / seconds()).toFixed(1)} fps)`);
    await sound.done();
  } finally { await sound.stop(); }

  const level = plan.lufs === null && plan.peak === null ? undefined : levels(await loudness(engine, wav), plan);
  if (level) log(describeLevels(level));
  await encodeSound(engine, wav, opus, level ?? { gain: 0, limited: false, limit: null }, plan.abitrate, log);
  let finished = video;
  if (plan.pq) {
    const t1 = Date.now(), { width, height } = (await probe(engine, video)).video!, md = plan.metadata === "auto" ? await measure(engine, video, width, height, !twice, log) : plan.metadata;
    finished = join(work, "picture-hdr10.mp4");
    await (twice ? hlgToHdr10(engine, video, finished, plan, info.rate, md) : finishAv1(engine, video, finished, info.rate, md));
    await rm(video);
    log(`HDR10 ${twice ? `(${plan.vcodec})` : "metadata"}: ${((Date.now() - t1) / 1000).toFixed(0)} s`);
  }
  await mux(engine, finished, opus, out, frames, [...made, ...await attachLut(plan, work, log)]);
  for (const f of [finished, wav, opus]) await rm(f); // as big as the video; the logs stay
  await rm(stretched, { recursive: true, force: true });
  await rm(join(work, "pq-engine"), { recursive: true, force: true });
  const second = (frame: number) => (frame - (plan.frames?.[0] ?? 0)) / info.fps;
  return { ...plan, total: frames, info, fades: fadesOf(root).map(([a, b]) => ({ from: second(a), to: second(b + 1) })) };
}
