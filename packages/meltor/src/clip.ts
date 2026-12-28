/** The plugin interface. A plugin is a function that returns a Clip: something Meltor can render to a video file. */
import type { Engine } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import type { Rate } from "./time.ts";

export type Color = "sdr" | "hlg";

export interface VideoFormat { width: number; height: number; fps: Rate; color: Color }

export interface ClipOutput {
  width: number;
  height: number;
  /** Default: the video's. Meltor converts other rates. */
  fps?: number | Rate;
  /** Exact number of frames `render` will write. Leave it out when only the finished file can tell (a terminal recording). */
  frames?: number;
  /** What `render` writes: "sdr" (Rec.709) or "hlg" (BT.2020 HLG, 10-bit). Meltor converts SDR clips in an HLG video. */
  color: Color;
  /** The file has transparency (write ProRes 4444; Meltor stores it smaller). */
  alpha?: boolean;
  /**
   * What `render` writes is only a step on the way, lossless and large: Meltor always encodes the clip that it keeps, also
   * when size, rate and colour are right already. Default: a file that fits is kept as it is.
   */
  intermediate?: boolean;
}

export interface PlanContext {
  /** Folder of the video file: relative paths in it start here. */
  dir: string;
  resolve(path: string): string;
  video: VideoFormat;
  /** Frames the timeline asks for (from + duration), if the video file gives a duration. */
  frames?: number;
  /** A folder the clip can use for bundles, copies and other files it can make again. */
  cache: string;
  /** Meltor's browser (chrome-headless-shell, or the one of --browser). */
  browser(): string;
  engine: Engine;
  /** One of the clip's `sounds`: its length and words, and the finished file. Without `file` it isn't made yet, and the times are a guess. */
  sound(clip: SoundClip): SoundTiming & { file?: string };
  /** `--stall-seconds`: a scene that gives no sign of life for this long has to end with an error; 0: never. Meltor 0.2.7 and older leave it out. */
  stallSeconds?: number;
  log(line: string): void;
}

export interface RenderContext extends PlanContext {
  /** What output() said, with `fps` filled in. */
  output: ClipOutput & { fps: number | Rate };
}

/** What clips with a picture and clips with sound have in common: what decides if one has to be made again. */
export interface ClipSource {
  /** Short name for messages and file names, e.g. the scene's file name without its extension. */
  name: string;
  /** The plugin's name and version. Without a `recipe`, another version renders the clip again. */
  plugin: string;
  /** The plugin's name and the version that last changed how clips look: with it, other new versions keep the finished clips. */
  recipe?: string;
  /** The file the clip is made from, for messages. */
  file: string;
  /** Everything besides files that changes the result (plugin options, props). Must survive JSON. */
  options?: unknown;
  /** Every file or folder that decides if the clip must render again. Absolute paths, or relative to the video file. */
  inputs(ctx: PlanContext): Promise<string[]> | string[];
  /** Uses the graphics card: Meltor runs these under a lock other programs can take too, and at most two at a time. */
  gpu: boolean;
}

export interface Clip extends ClipSource {
  /**
   * Make files that the clip needs before Meltor looks at its inputs, such as the words of a recording. Called before a render and
   * stills, not with --check, and each time: return at once if there is nothing to do. `gpu()` waits for the graphics card.
   */
  prepare?(ctx: PlanContext, gpu: () => Promise<void>): Promise<void>;
  /** Sound clips this one is made from, such as the sentence a person says in it. Meltor makes them first; `inputs` lists their files. */
  sounds?: readonly SoundClip[];
  /** Size, length and colour of what render() writes. Asked only when the clip has to be rendered. */
  output: ClipOutput | ((ctx: PlanContext) => Promise<ClipOutput> | ClipOutput);
  /** `render` may run next to that of another clip with `parallel`, of another scene file. Only for clips with `gpu`. */
  parallel?: boolean;
  /** false: the frames are not browser screenshots, so don't look for the black blocks a missing browser tile leaves. */
  tiles?: boolean;
  /** The black areas in this clip are real picture: skip that check. */
  allowBlack?: boolean;
  /**
   * Write the whole clip to `out` (.mp4, or .mov with alpha). A clip with alpha that stands still most of the time can write each
   * different picture once and answer with `holds`: for how many frames each of them stays. They add up to the clip's length.
   */
  render(out: string, ctx: RenderContext): Promise<{ holds: readonly number[] } | void>;
  /** Write one frame as a PNG to `out`, in the clip's own size. */
  still?(second: number, out: string, ctx: RenderContext): Promise<void>;
}

/** A spoken word, in seconds from the start of its clip. */
export interface Word { text: string; start: number; end: number }
export interface SoundTiming { duration: number; words?: readonly Word[] }

/** A clip that is only sound, such as a spoken sentence. It goes on an audio track or into voice(). */
export interface SoundClip extends ClipSource {
  kind: "sound";
  /** A guess of its length, and of the times of its words: `--check` and v.timing() go by it until the clip is made. */
  estimate: SoundTiming;
  /** Clips with the same maker are made in one call, so that a large model is loaded once. */
  maker: SoundMaker;
}

export interface SoundPart {
  clip: SoundClip;
  /** Write a WAV here. */
  out: string;
  /** Call it when `out` is finished, with the times of its words if they are known. The clip is kept even if a later one fails. */
  done(words?: readonly Word[]): Promise<void>;
}
export interface SoundMaker { make(parts: readonly SoundPart[], ctx: PlanContext): Promise<void> }

export const isSoundClip = (x: unknown): x is SoundClip =>
  typeof x === "object" && x !== null && (x as SoundClip).kind === "sound" && typeof (x as SoundClip).maker?.make === "function";
/** The same for two clips that say the same thing: the build function makes new ones each time it runs. */
export const soundId = (c: SoundClip): string => toJson(c, [c.name, c.recipe ?? c.plugin, c.file, c.options ?? null]);

/** JSON of something with the options of a clip in it. */
export function toJson(clip: ClipSource, value: unknown): string {
  try { return JSON.stringify(value); } catch (e) { throw new MeltorError(`clip "${clip.name}" (${clip.file}): its options and props must be JSON values: ${message(e).split("\n")[0]}`); }
}

export const isClip = (x: unknown): x is Clip =>
  typeof x === "object" && x !== null && typeof (x as Clip).render === "function" && typeof (x as Clip).name === "string";
