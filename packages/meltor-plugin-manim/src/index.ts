/** Manim scenes as clips: maths and explainer animations written in Python (https://www.manim.community). */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { type Clip, MeltorError, type PlanContext } from "@danielxir96/meltor";
import { draw, type Scene, sceneInfo } from "./render.ts";

export interface ManimOptions {
  /** The class to draw. Needed when the file has more than one scene. */
  scene?: string;
  /** Values for the scene: `import meltor`, then `meltor.props["name"]`. Must survive JSON; a change renders the clip again. */
  props?: Record<string, unknown>;
  /** Keep the background transparent. */
  alpha?: boolean;
  /** Size in pixels. Default: the video's. */
  width?: number;
  height?: number;
  /**
   * More files and folders that decide the picture. The modules a scene imports and the images, SVGs and data it opens are
   * found by themselves; files that LaTeX reads are not.
   */
  inputs?: readonly string[];
  /** Folder that relative paths in the scene and `manim.cfg` start from. Default: the scene's folder. */
  cwd?: string;
  /** Short name for messages and files. Default: the scene's name, or the file's. */
  name?: string;
  /** How many processes draw the scene together. Default: 1 to 8, as many as help. 1 for a scene that is not the same every time it runs. */
  processes?: number;
}

const { version: VERSION } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

/**
 * A Manim scene, drawn by the Manim on this computer. It is as long as its animations: a shorter `duration` on the timeline
 * cuts it, and for a longer one add() needs `hold: true`, which stays on the last frame.
 */
export function manim(path: string, options: ManimOptions = {}): Clip {
  if (typeof path !== "string" || !path.endsWith(".py")) throw new MeltorError(`manim() takes the path of a .py file, not ${String(path)}`);
  const { name, inputs = [], processes, cwd, ...picture } = options;
  if (processes !== undefined && !(Number.isInteger(processes) && processes > 0)) throw new MeltorError(`processes ${processes}: use a whole number above 0`);
  const scene = (ctx: PlanContext): Scene => {
    const file = ctx.resolve(path);
    if (!existsSync(file)) throw new MeltorError(`the scene ${file} does not exist`);
    return {
      file, scene: options.scene, props: options.props ?? {}, alpha: !!options.alpha, cwd: cwd === undefined ? dirname(file) : ctx.resolve(cwd),
      width: options.width ?? ctx.video.width, height: options.height ?? ctx.video.height, inputs: inputs.map((f) => ctx.resolve(f)), processes,
    };
  };

  return {
    name: name ?? options.scene ?? basename(path, ".py"),
    plugin: `meltor-plugin-manim ${VERSION}`,
    recipe: "meltor-plugin-manim 0.1.0",
    file: path,
    options: { ...picture, cwd },
    gpu: false, // Manim draws on the processor
    tiles: false, // not browser screenshots
    inputs: async (ctx) => {
      const s = scene(ctx), { files, warnings } = await sceneInfo(ctx, s);
      for (const w of warnings) ctx.log(w);
      return [...files, ...s.inputs];
    },
    output: async (ctx) => {
      const s = scene(ctx);
      return { width: s.width, height: s.height, frames: (await sceneInfo(ctx, s)).frames, color: "sdr", intermediate: true, ...(s.alpha ? { alpha: true } : {}) };
    },
    render: (out, ctx) => draw(ctx, scene(ctx), out),
    still: (second, out, ctx) => draw(ctx, scene(ctx), out, second),
  };
}
