/** Plain HTML pages as clips, one frame at a time, on a clock that Meltor moves. */
import type { Clip, ClipOutput } from "@danielxir96/meltor";
import { MeltorError } from "@danielxir96/meltor";
import { SceneFile, type SceneOptions } from "@danielxir96/meltor/browser";
import { capture } from "./capture.ts";
import { readMeta, readPage } from "./page.ts";

export interface HtmlOptions extends SceneOptions {
  /**
   * Pixels of the video for one CSS pixel. Default: the video's shorter side / 1080, so the page is laid out as for a
   * 1920x1080 screen, and looks the same (and sharp) in every size of the video.
   */
  scale?: number;
  /** Browser tabs that draw at the same time. Default: 3. */
  tabs?: number;
}

/** `window.meltor` in the page. */
export interface Meltor<Props = Record<string, unknown>> {
  props: Props;
  fps: number;
  /** Seconds. */
  duration: number;
  frames: number;
  /** `draw` draws second `t`. It is called only for the frames that are needed, so the same `t` must always give the same picture. */
  onFrame(draw: (t: number, frame: number) => void | Promise<void>): void;
  /** The video's clock stands still until the promise is done. fetch, images and fonts are waited for without this. */
  wait<T>(promise: Promise<T>): Promise<T>;
}

/**
 * An HTML file as a clip. CSS animations and transitions, the Web Animations API, SVG animations, timers,
 * `requestAnimationFrame`, `Date`, `Math.random()` and `<video>` follow the video's clock. The page gets `props` as
 * `meltor.props`. Its length comes from `duration` in add(), or from the page:
 *
 *     <meta name="meltor" content="duration=4, alpha">
 */
export function html(path: string, options: HtmlOptions = {}): Clip {
  const { tabs, ...shared } = options, scene = new SceneFile(path, shared), { scale } = options;
  if (scale !== undefined && !(scale > 0)) throw new MeltorError(`html("${path}"): scale is ${scale}, not a number above 0`);
  if (tabs !== undefined && !(Number.isInteger(tabs) && tabs > 0)) throw new MeltorError(`html("${path}"): tabs is ${tabs}, not a whole number above 0`);
  return {
    ...scene.clip({ name: "meltor-plugin-html", recipe: "0.1.0", url: import.meta.url }),
    tiles: false, // the page is painted in one go, not in the browser's tiles
    parallel: true,
    inputs: async (ctx) => [...(await readPage(scene, ctx)).files, ...scene.assets(ctx).map(([, f]) => f), ctx.browser()],
    output: (ctx) => {
      const meta = readMeta(scene.file(ctx)), { duration = meta.duration, width = meta.width ?? ctx.video.width, height = meta.height ?? ctx.video.height, alpha = meta.alpha } = options;
      const [n, d] = ctx.video.fps, frames = duration === undefined ? ctx.frames : Math.round((duration * n) / d);
      if (!frames) throw new MeltorError(`the page ${path} has no length. Give add() a duration, or put <meta name="meltor" content="duration=5"> in the page`);
      const out: ClipOutput = { width, height, frames, color: "sdr" };
      return alpha ? { ...out, alpha: true } : out;
    },
    render: (out, ctx) => capture(scene, ctx, { out, tabs: tabs ?? 3, scale }),
    still: (second, out, ctx) => capture(scene, ctx, { out, second, tabs: 1, scale }),
  };
}
