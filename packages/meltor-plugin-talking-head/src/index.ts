/** A person who says something else than in the recording: only the mouth's part of the face is drawn anew (TBDub: https://github.com/TaoLiveAIGC/TBDub). */
import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Clip, exec, isSoundClip, MeltorError, type PlanContext, rate, type SoundClip } from "@danielxir96/meltor";
import { runPython } from "@danielxir96/meltor/python";
import { tools } from "./setup.ts";

/** Part of a file, in seconds. */
export interface Part { path: string; /** Default 0. */ from?: number; /** Default: to its end. */ duration?: number }
export interface TalkingHeadOptions {
  /**
   * Real recordings of one person who looks at the camera: your own face, or one you have permission for. Several are shown one
   * after another, with a cut between them. Where the sound is longer, all of it runs backwards, then forwards again.
   */
  takes: string | Part | readonly (string | Part)[];
  /** What the person says: a sound file, a part of one, or a sound clip such as a sentence of `meltor-plugin-voice`. The clip is as long as this, with `before` and `after`. */
  sound: string | Part | SoundClip;
  /** Seconds of silence before and after the sound, with the mouth closed. Default 0. Start the sound on its audio track `before` seconds later. */
  before?: number;
  after?: number;
  /** Pixels. Default: 720 on the shorter side, in the shape of the first take. With both, takes of another shape are cropped around the face. */
  width?: number;
  height?: number;
  /** 1.5 shows the face 1.5 times as large. Default 1. */
  zoom?: number;
  /** Another number draws the mouth a little differently. Default 1. */
  seed?: number;
  /** Short name for messages and files. Default: that of the sound. */
  name?: string;
}

const SCRIPT = fileURLToPath(new URL("../python/meltor_talking_head.py", import.meta.url));
const { version: VERSION } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const SHORTER_SIDE = 720;

export function talkingHead({ takes: given, sound, before = 0, after = 0, width, height, zoom = 1, seed = 1, name }: TalkingHeadOptions): Clip {
  const takes = (Array.isArray(given) ? given : [given]).map((t) => part(t as string | Part, "takes"));
  if (!takes.length) throw new MeltorError("talkingHead() needs takes: at least one recording of a face");
  const spoken = isSoundClip(sound) ? sound : undefined, file = spoken ? undefined : part(sound as string | Part, "sound");
  for (const [k, n] of Object.entries({ width, height })) if (n !== undefined && !(Number.isInteger(n) && n >= 160 && n % 2 === 0)) throw new MeltorError(`talkingHead(): ${k} ${n} is not an even whole number of at least 160`);
  for (const [k, n] of Object.entries({ before, after })) if (!(n >= 0 && n < Infinity)) throw new MeltorError(`talkingHead(): ${k} ${n} is not a length in seconds`);
  if (!(zoom >= 1 && zoom <= 8)) throw new MeltorError(`talkingHead(): zoom ${zoom} is not between 1 and 8`);
  if (!Number.isInteger(seed)) throw new MeltorError(`talkingHead(): seed ${seed} is not a whole number`);
  const length = async (ctx: PlanContext): Promise<number> => {
    if (spoken) return ctx.sound(spoken).duration;
    return within(file!, (await look(ctx, file!.path, "audio")).duration);
  };
  const size = async (ctx: PlanContext): Promise<{ width: number; height: number; looks: Look[] }> => {
    const looks = await Promise.all(takes.map((t) => look(ctx, t.path, "video"))), { width: w, height: h } = looks[0]!, even = (n: number) => Math.round(n / 2) * 2;
    if (width && height) return { width, height, looks };
    if (width || height) return { width: width ?? even((height! * w) / h), height: height ?? even((width! * h) / w), looks };
    const k = Math.min(1, SHORTER_SIDE / Math.min(w, h));
    return { width: even(w * k), height: even(h * k), looks };
  };
  const hlg = (ctx: PlanContext, looks: readonly Look[]) => ctx.video.color === "hlg" && looks.every((l) => l.hlg);
  return {
    name: name ?? (spoken?.name ?? basename(file!.path, extname(file!.path))), plugin: `meltor-plugin-talking-head ${VERSION}`, recipe: "meltor-plugin-talking-head 0.1.0",
    file: basename(takes[0]!.path), gpu: true, tiles: false, allowBlack: true, // real footage may have black areas
    options: { takes, sound: file ?? "clip", before, after, width, height, zoom, seed },
    ...(spoken ? { sounds: [spoken] } : {}),
    // Until the sentence is spoken there is no file of it, and so no finished clip.
    inputs: (ctx) => [...new Set([...takes.map((t) => t.path), spoken ? ctx.sound(spoken).file : file!.path])].filter((p) => p !== undefined).map((p) => ctx.resolve(p)),
    async output(ctx) {
      const { width, height, looks } = await size(ctx), [n, d] = ctx.video.fps;
      return { width, height, frames: Math.max(1, Math.round((before + (await length(ctx)) + after) * n / d)), color: hlg(ctx, looks) ? "hlg" : "sdr" };
    },
    async render(out, ctx) {
      const { python, models: [student, ears, pictures, between, face] } = tools.installed() as { python: string; models: [string, string, string, string, string] };
      const { looks } = await size(ctx), { width, height, frames, color } = ctx.output, path = spoken ? ctx.sound(spoken).file : file!.path;
      if (!path) throw new MeltorError(`the sound "${spoken!.name}" is not made yet`);
      await runPython(python, SCRIPT, {
        ffmpeg: ctx.engine.ffmpeg, out, width, height, fps: rate(ctx.output.fps), frames, color, zoom, seed, encode: encode(color === "hlg"),
        takes: takes.map((t, i) => { const { duration, ...l } = looks[i]!; return { path: ctx.resolve(t.path), start: t.from ?? 0, duration: within(t, duration), ...l }; }),
        sound: { path: ctx.resolve(path), before, from: file?.from ?? 0, duration: await length(ctx) },
        models: {
          student: join(student, "tbdub_student_int8.safetensors"), prompt: join(student, "null_prompt_emb.pt"), hubert: ears, encoder: join(pictures, "taew2_2.safetensors"), decoder: join(pictures, "taew2_2_super.safetensors"),
          rife_param: join(between, "flownet.param"), rife_bin: join(between, "flownet.bin"), detector: join(face, "blaze_face_full_range.tflite"), landmarks: join(face, "face_landmarker.task"),
        },
      }, ctx, { failed: "the face could not be drawn", stopped: "stopped" }, () => {});
    },
  };
}

function part(x: string | Part, what: string): Part {
  const p = typeof x === "string" ? { path: x } : x;
  if (typeof p?.path !== "string" || !p.path) throw new MeltorError(`talkingHead() needs ${what}: the path of a file, or { path, from, duration }`);
  if (!((p.from ?? 0) >= 0)) throw new MeltorError(`talkingHead(): ${p.path}: from ${p.from} is not a time in seconds`);
  if (p.duration !== undefined && !(p.duration > 0)) throw new MeltorError(`talkingHead(): ${p.path}: duration ${p.duration} is not a length in seconds`);
  return p;
}

/** Seconds of a part of a file that is `whole` seconds long. */
function within({ path, from = 0, duration }: Part, whole: number): number {
  if (from >= whole || from + (duration ?? 0) > whole + 0.1) throw new MeltorError(`${path} is ${whole.toFixed(2)} s long, so there is nothing at ${(from >= whole ? from : from + duration!).toFixed(2)} s`);
  return Math.min(duration ?? Infinity, whole - from);
}

interface Look { duration: number; width: number; height: number; matrix: string; full: boolean; hlg: boolean }
interface Stream { codec_type: string; width?: number; height?: number; duration?: string; color_transfer?: string; color_space?: string; color_range?: string; disposition?: { attached_pic?: number }; side_data_list?: { rotation?: number }[] }
const MATRICES = new Set(["bt709", "smpte170m", "bt470bg", "bt2020nc"]);

/** Size, length and colour of a file, with a phone's rotation applied as FFmpeg does. */
async function look(ctx: PlanContext, path: string, kind: "video" | "audio"): Promise<Look> {
  const file = ctx.resolve(path);
  if (!existsSync(file)) throw new MeltorError(`${path} does not exist`);
  const r = await exec(ctx.engine.ffprobe, ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]);
  if (r.code) throw new MeltorError(`${path} can't be read as media: ${r.stderr.trim().split("\n").at(-1)}`);
  const { streams = [], format } = JSON.parse(r.stdout.toString()) as { streams?: Stream[]; format?: { duration?: string } };
  const s = streams.find((x) => x.codec_type === kind && !x.disposition?.attached_pic), duration = Number(s?.duration ?? format?.duration ?? 0), transfer = s?.color_transfer;
  if (!s || !(duration > 0)) throw new MeltorError(`${path} has no ${kind === "video" ? "moving picture" : "sound"}`);
  if (transfer === "smpte2084") throw new MeltorError(`${path} is PQ (HDR10). Takes can be SDR or HLG: convert it first`);
  const turned = Math.abs(s.side_data_list?.find((x) => x.rotation !== undefined)?.rotation ?? 0) % 180 === 90, w = s.width ?? 0, h = s.height ?? 0, hlg = transfer === "arib-std-b67";
  return { duration, width: turned ? h : w, height: turned ? w : h, matrix: MATRICES.has(s.color_space ?? "") ? s.color_space! : hlg ? "bt2020nc" : "bt709", full: s.color_range === "pc", hlg };
}

/** RGB of 12 bits to what Meltor keeps as it is. */
function encode(hlg: boolean): string[] {
  const [matrix, primaries, transfer] = hlg ? ["bt2020nc", "bt2020", "arib-std-b67"] : ["bt709", "bt709", "bt709"];
  return ["-vf", `setparams=colorspace=gbr:range=pc:color_primaries=${primaries}:color_trc=${transfer},zscale=m=${matrix}:r=tv:d=ordered,format=p010le`,
    "-c:v", "hevc_nvenc", "-preset", "p6", "-rc", "vbr", "-cq", "16", "-b:v", "0", "-maxrate", "800M", "-bufsize", "800M",
    "-colorspace", matrix!, "-color_primaries", primaries!, "-color_trc", transfer!, "-color_range", "tv", "-tag:v", "hvc1"];
}
