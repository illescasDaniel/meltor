/** The plugin interface. A plugin is a function that returns a Clip: something Meltor can render to a video file. */
import type { Engine } from "./engine.ts";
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
  log(line: string): void;
}

export interface RenderContext extends PlanContext {
  /** What output() said, with `fps` filled in. */
  output: ClipOutput & { fps: number | Rate };
}

export interface Clip {
  /** Short name for messages and file names, e.g. the scene's file name without its extension. */
  name: string;
  /** The plugin's name and version. Without a `recipe`, another version renders the clip again. */
  plugin: string;
  /** The plugin's name and the version that last changed how clips look: with it, other new versions keep the finished clips. */
  recipe?: string;
  /** The file the clip is made from, for messages. */
  file: string;
  /** Everything besides files that changes the picture (plugin options, props). Must survive JSON. */
  options?: unknown;
  /**
   * Make files that the clip needs before Meltor looks at its inputs, such as the words of a recording. Called before a render and
   * stills, not with --check, and each time: return at once if there is nothing to do. `gpu()` waits for the graphics card.
   */
  prepare?(ctx: PlanContext, gpu: () => Promise<void>): Promise<void>;
  /** Every file or folder that decides if the clip must render again. Absolute paths, or relative to the video file. */
  inputs(ctx: PlanContext): Promise<string[]> | string[];
  /** Size, length and colour of what render() writes. Asked only when the clip has to be rendered. */
  output: ClipOutput | ((ctx: PlanContext) => Promise<ClipOutput> | ClipOutput);
  /** Uses the graphics card: Meltor runs these under a lock other programs can take too, and at most two at a time. */
  gpu: boolean;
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

export const isClip = (x: unknown): x is Clip =>
  typeof x === "object" && x !== null && typeof (x as Clip).render === "function" && typeof (x as Clip).name === "string";
