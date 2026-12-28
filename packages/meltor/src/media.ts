/** Reading and converting media files with the engine's ffmpeg. */
import { availableParallelism } from "node:os";
import { pipeline } from "node:stream/promises";
import type { ClipOutput, VideoFormat } from "./clip.ts";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { exec, lastLines, must, start } from "./process.ts";
import { rate, type Rate } from "./time.ts";

export interface MediaInfo {
  /** Seconds, 0 for a still image or where the file doesn't tell. Of the picture, or of the sound in a file with nothing else. */
  duration: number;
  audio: boolean;
  /** Seconds of its first sound track, which can be longer or shorter than the picture. */
  sound: number;
  /** The file ends in the middle, as after a stopped download or recording. */
  cut?: true;
  video?: { codec: string; width: number; height: number; fps: Rate; transfer: string; matrix: string; pixelFormat: string; alpha: boolean; image: boolean;
    /** It is shown turned by 90 degrees, with its width and height the other way round. */
    turned?: true };
}

const IMAGE_CODECS = new Set(["png", "mjpeg", "webp", "bmp", "tiff", "jpegxl", "svg", "exr"]);
const fraction = (s: string | undefined): Rate => { const [n, d] = (s ?? "0/1").split("/").map(Number); return [n || 0, d || 1]; };

/** FFmpeg's options to read a file. In the name of an image, %d would stand for a number and find another file. */
export const input = (file: string): string[] => [...(/%\d*d/.test(file) && /\.(png|jpe?g|webp|bmp|tiff?|jxl|exr)$/i.test(file) ? ["-f", "image2", "-pattern_type", "none"] : []), "-i", file];

export async function probe(engine: Engine, file: string): Promise<MediaInfo> {
  const r = await exec(engine.ffprobe, ["-v", "error", "-show_streams", "-show_format", "-of", "json", ...input(file)]);
  if (r.code) throw new MeltorError(`${file} can't be read as media:\n${lastLines(r.stderr, 3)}`);
  interface Stream { codec_type: string; codec_name: string; width: number; height: number; r_frame_rate: string; avg_frame_rate: string; color_transfer?: string; color_space?: string; pix_fmt?: string; duration?: string; nb_frames?: string; tags?: Record<string, string>; disposition?: { attached_pic?: number }; side_data_list?: { rotation?: number }[] }
  const { streams, format } = JSON.parse(r.stdout.toString()) as { streams?: Stream[]; format?: { duration?: string; start_time?: string; format_name?: string } };
  const v = streams?.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic), pix = v?.pix_fmt ?? "", type = format?.format_name ?? "";
  const image = !!v && ((/(^|,)(image2|\w+_pipe)(,|$)/.test(type) && IMAGE_CODECS.has(v.codec_name)) || (v.codec_name === "gif" && v.nb_frames === "1"));
  const a = streams?.find((s) => s.codec_type === "audio");
  if (!v && !a) throw new MeltorError(`${file} has no picture and no sound`);
  // Matroska has no length of a stream, only the time when it ends, as a tag. A time like that counts from 0, and the file can start later.
  const seconds = (s: Stream | undefined): number => {
    if (s?.duration !== undefined) return Number(s.duration);
    const [h, min, sec] = (s?.tags?.["DURATION"] ?? "").split(":").map(Number), end = h! * 3600 + min! * 60 + sec!;
    return Math.max(0, (end || Number(format?.duration ?? 0)) - (Number(format?.start_time) || 0));
  };
  // Its header still has the whole length then. Reading at the end shows it.
  const cut = /matroska/.test(type) && /ended prematurely/.test((await exec(engine.ffprobe, ["-v", "error", "-read_intervals", "99999999%+#1", "-show_entries", "packet=pts", "-i", file])).stderr.toString());
  return {
    duration: image ? 0 : seconds(v ?? a), audio: !!a, sound: a ? seconds(a) : 0, ...(cut ? { cut } : {}),
    ...(v ? { video: {
      codec: v.codec_name, width: v.width, height: v.height, fps: fraction(v.r_frame_rate), transfer: v.color_transfer ?? "unknown", matrix: v.color_space ?? "unknown", pixelFormat: pix, image,
      alpha: /^(yuva|rgba|bgra|argb|abgr|gbrap|ya\d|pal8)/.test(pix) || v.tags?.["alpha_mode"] === "1",
      ...(v.side_data_list?.some((s) => Math.abs(s.rotation ?? 0) % 180 === 90) ? { turned: true } : {}),
    } } : {}),
  };
}

/** Sizes NVENC can encode as 4:2:0. */
export const videoSize = (w: number, h: number): boolean => w % 2 === 0 && h % 2 === 0 && Math.min(w, h) >= 160 && Math.max(w, h) <= 8192;

export async function countFrames(engine: Engine, file: string): Promise<number> {
  const r = await exec(engine.ffprobe, ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]);
  const n = parseInt(r.stdout.toString(), 10);
  return Number.isNaN(n) ? -1 : n;
}

// Rec.709 to HLG with SDR white at 203 nits (BT.2408), the way HLG editors place graphics.
const TO_HLG = "format=gbrpf32le,zscale=tin=bt709:pin=bt709:min=bt709:rin=tv:t=arib-std-b67:p=bt2020:m=bt2020nc:r=tv:npl=203:dither=error_diffusion,format=yuv420p10le";
// The same for pictures with straight alpha (RGB in, RGB out). zscale would count the alpha into the colours, so it gets them without it.
const APART = (colour: string) => `split[c][a];[c]${colour},format=gbrp16le[colour];[a]alphaextract[alpha];[colour][alpha]alphamerge`;
const TO_HLG_ALPHA = `format=gbrap16le,${APART("format=gbrp16le,zscale=tin=bt709:pin=bt709:min=gbr:rin=pc:t=arib-std-b67:p=bt2020:m=gbr:r=pc:npl=203")}`;
/**
 * MLT hands pictures with transparency to movit as Rec.709 primaries, and movit converts them to BT.2020 in what it takes
 * for linear light: the HLG signal through the Rec.709 camera curve. So this writes the clip through the inverse of that.
 * (zscale can't: its bt709 is the display curve, gamma 2.4, which leaves saturated colours off by up to 5 %.)
 */
const MOVIT_ALPHA = (() => {
  const all = (f: string) => `lutrgb=r='${f}':g='${f}':b='${f}'`, v = "val/maxval";
  return ["format=gbrap16le", all(`maxval*if(lt(${v},0.081),${v}/4.5,pow((${v}+0.099)/1.099,1/0.45))`),
    "colorchannelmixer=rr=1.6605:rg=-0.5876:rb=-0.0728:gr=-0.1246:gg=1.1329:gb=-0.0083:br=-0.0182:bg=-0.1006:bb=1.1187",
    all(`maxval*if(lt(${v},0.018),${v}*4.5,1.099*pow(${v},0.45)-0.099)`),
    "setparams=color_primaries=bt709:color_trc=arib-std-b67:colorspace=gbr:range=pc"].join(",");
})();
// 4:4:4 first: zscale takes no odd size in 4:2:0.
const HLG_ALPHA_IN = "format=yuva444p16le,zscale=pin=bt2020:tin=arib-std-b67:min=bt2020nc:rin=tv:p=bt2020:t=arib-std-b67:m=gbr:r=pc,";

/**
 * Whatever a clip with transparency is stored as, MLT hands it to movit as RGBA of 8 bits, made with these flags. Stored
 * that way and without loss (PNG), the render reads the same bytes, from a file that is smaller than ProRes 4444 and quicker to decode.
 */
const RGBA = "scale=flags=neighbor+accurate_rnd+full_chroma_int,format=rgba";
const PNG = (hlg: boolean) => ["-c:v", "png", "-color_primaries", "bt709", "-color_trc", hlg ? "arib-std-b67" : "bt709", "-colorspace", "rgb", "-color_range", "pc"];
/** Without a maximum of its own, NVENC keeps to its level's (40 Mbit/s at 4K60), whatever `-cq` asks for: detailed pictures lose quality. */
export const MAXRATE = "800M";
const HEVC = (hlg: boolean) => ["-c:v", "hevc_nvenc", "-preset", "p6", "-rc", "vbr", "-cq", "16", "-b:v", "0", "-maxrate", MAXRATE, "-bufsize", MAXRATE, "-pix_fmt", "p010le",
  ...(hlg ? ["-colorspace", "bt2020nc", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67"]
    : ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]), "-color_range", "tv", "-tag:v", "hvc1"];

export interface Conversion {
  /** `matrix`: how to read a file that doesn't say its YUV matrix. */
  source: Pick<ClipOutput, "color" | "alpha" | "intermediate"> & { fps: number | Rate; matrix?: "bt709" | "smpte170m" };
  video: VideoFormat;
  /** A file of the user's: take only this part of it, keep its sound, and go by its timestamps (it may have a variable rate). */
  part?: { from: number; frames: number };
}

const close = (a: Rate, b: Rate, tolerance: number) => Math.abs((a[0] * b[1]) / (a[1] * b[0]) - 1) < tolerance;

/** Can the timeline use this file as it is? */
export function fits({ source, video }: Conversion): boolean {
  return source.color === video.color && !source.matrix && !source.alpha && !source.intermediate && close(rate(source.fps), video.fps, 1e-6);
}

/**
 * FFmpeg's options for the sound of a file from second `from` on, by its timestamps: it starts at that moment, with silence where
 * the file has no sound yet. A seek alone is not that exact. It goes to a key frame of the picture, and the sound that belongs
 * there can lie before it in an MKV; Opus drops its first samples after a seek too. Samples, and melt, take what is
 * left as if nothing were missing, so all of it would be early. So this reads from a second before, more than sound and
 * picture are apart in a good file, and cuts by the timestamps.
 */
export function soundFrom(from: number): { seek: string[]; filter: string } {
  const seek = Math.max(0, from - 1);
  // `first_pts` fills what is missing at the start with silence.
  return { seek: seek ? ["-ss", String(seek)] : [], filter: `aresample=async=1:first_pts=0,atrim=start=${from - seek},asetpts=PTS-STARTPTS` };
}

/** Rewrite a clip in the video's colour space and frame rate. Rates within 0.2 % (60 and 59.94) keep every frame. */
/** For transparent 4K: with one thread per core of a big processor FFmpeg holds 7 GB of frames, with 16 it is as fast and holds 5. */
const THREADS = ["-threads", String(Math.min(16, availableParallelism()))];

export async function convert(engine: Engine, file: string, out: string, c: Conversion): Promise<void> {
  const { source, video } = c, [n, d] = video.fps;
  if (source.color === "hlg" && video.color === "sdr") throw new MeltorError(`${file} is HLG but the video is SDR. Set color: "hlg" in video(), or convert the file first`);
  const time = !c.part && close(rate(source.fps), video.fps, 0.002) ? `setpts=N*${d}/${n}/TB` : `fps=${n}/${d},setpts=N*${d}/${n}/TB`;
  const same = source.color === video.color, hlg = video.color === "hlg";
  const color = source.alpha ? [...(hlg ? [same ? HLG_ALPHA_IN + MOVIT_ALPHA : `${TO_HLG_ALPHA},${MOVIT_ALPHA}`] : []), RGBA].join(",")
    : !same ? TO_HLG : hlg ? "null" : "scale=out_color_matrix=bt709:out_range=tv";
  const codec = source.alpha ? PNG(hlg) : HEVC(hlg);
  const sound = c.part && soundFrom(c.part.from); // the file once more, because the picture needs another seek
  // No seek to 0: FFmpeg finds nothing after one in a JPG, and in some other files.
  const part = c.part && { in: c.part.from > 0 ? ["-ss", String(c.part.from)] : [], sound: [...sound!.seek, "-vn", "-i", file], out: ["-map", "1:a:0?", "-af", sound!.filter, "-c:a", "pcm_s24le", "-frames:v", String(c.part.frames), "-t", String((c.part.frames * d) / n)] };
  await must(`converting ${file}`, engine.ffmpeg, ["-v", "error", "-y", ...(part?.in ?? []), ...(source.alpha ? THREADS : []), ...input(file), ...(part?.sound ?? []),
    "-filter_complex", `[0:v:0]${source.matrix ? `setparams=colorspace=${source.matrix},` : ""}${time},${color}[v]`, "-map", "[v]", "-r", `${n}/${d}`, ...codec, ...(source.alpha ? THREADS : []), ...(part?.out ?? ["-an"]), out]);
}

/** A converted clip with alpha whose picture `i` stays for `holds[i]` frames. The same PNG is written again, not made again. */
export async function hold(engine: Engine, input: string, out: string, holds: readonly number[], fps: Rate): Promise<void> {
  const from = start(engine.ffmpeg, ["-v", "error", "-i", input, "-map", "0:v:0", "-c", "copy", "-f", "image2pipe", "-"], { stdio: ["ignore", "pipe", "pipe"] });
  const to = start(engine.ffmpeg, ["-v", "error", "-y", "-f", "png_pipe", "-framerate", fps.join("/"), "-i", "-", "-c", "copy", out], { stdio: ["pipe", "ignore", "pipe"] });
  let said = "", n = 0;
  const ends = [from, to].map((p) => { p.stderr!.on("data", (d) => { said += d; }); return new Promise<number>((done) => { p.on("error", (e) => { said ||= e.message; done(1); }); p.on("close", (c) => done(c ?? 1)); }); });
  const pictures = async function* (): AsyncGenerator<Buffer> {
    let have: Buffer = Buffer.alloc(0);
    for await (const pictures of from.stdout!) {
      have = Buffer.concat([have, pictures as Buffer]);
      // A PNG: 8 bytes, then chunks of length, name, data and checksum; the last one is IEND.
      for (let at = 8; at + 8 <= have.length;) {
        const last = have.toString("latin1", at + 4, at + 8) === "IEND";
        at += 12 + have.readUInt32BE(at);
        if (at > have.length) break;
        if (last) { const png = have.subarray(0, at), times = holds[n++] ?? 0; have = have.subarray(at); at = 8; for (let i = 0; i < times; i++) yield png; }
      }
    }
  };
  await pipeline(pictures, to.stdin!).catch((e: Error) => { said ||= e.message; from.kill(); });
  if ((await Promise.all(ends)).some(Boolean) || n !== holds.length) throw new MeltorError(`holding the pictures of ${input}: ${lastLines(said) || `${n} pictures instead of ${holds.length}`}`);
}

/** One still picture (sRGB PNG) of a clip as a video of one frame, coloured like the rendered clip. MLT holds that frame. */
export async function stillClip(engine: Engine, png: string, out: string, output: ClipOutput, video: VideoFormat): Promise<void> {
  if (output.color === "hlg") throw new MeltorError("a still of an HLG clip is not supported");
  await convert(engine, png, out, { source: { color: "sdr", alpha: !!output.alpha, fps: video.fps }, video, part: { from: 0, frames: 1 } });
}

const W = 480, H = 270, BLOCK = 12;

/**
 * Seconds [from, to] where the picture has a solid block of pure black: what a browser leaves when it hands over a
 * screenshot before every tile is painted. The frame count is right then, and a few stills miss it, so this reads every frame.
 */
export async function blackBlocks(engine: Engine, file: string, fps: Rate): Promise<[number, number][]> {
  const p = start(engine.ffmpeg, ["-nostdin", "-v", "error", "-i", file, "-an", "-vf", `scale=${W}:${H}:flags=neighbor,format=gray`, "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise<number>((done) => p.on("close", (c) => done(c ?? 1)));
  let err = "", rest: Buffer = Buffer.alloc(0), n = 0;
  p.stderr!.on("data", (x) => { err += x; });
  const runs: [number, number][] = [];
  for await (const chunk of p.stdout as AsyncIterable<Buffer>) {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    let at = 0;
    for (; rest.length - at >= W * H; at += W * H, n++) {
      if (!hasBlock(rest.subarray(at, at + W * H))) continue;
      const last = runs.at(-1);
      if (last && n - last[1] <= 3) last[1] = n; else runs.push([n, n]);
    }
    rest = rest.subarray(at);
  }
  if (await closed || !n) throw new MeltorError(`${file} could not be read:\n${lastLines(err)}`);
  return runs.map(([a, b]) => [(a * fps[1]) / fps[0], ((b + 1) * fps[1]) / fps[0]]);
}

/** Is there a BLOCK x BLOCK square of black? `side[x]` is the largest black square whose lower right corner is here. */
export function hasBlock(gray: Uint8Array): boolean {
  const side = new Uint16Array(W + 1);
  for (let y = 0; y < H; y++) {
    let diagonal = 0;
    for (let x = 1; x <= W; x++) {
      const above = side[x]!;
      side[x] = gray[y * W + x - 1]! <= 1 ? Math.min(above, side[x - 1]!, diagonal) + 1 : 0;
      if (side[x]! >= BLOCK) return true;
      diagonal = above;
    }
  }
  return false;
}
