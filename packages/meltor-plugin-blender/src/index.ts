/** Blender scenes as clips: written in TypeScript or Python, or made by hand in a .blend file. */
import { existsSync, readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { type Clip, type ClipOutput, MeltorError, type PlanContext } from "@danielxir96/meltor";
import { bundleScene, SceneFile } from "@danielxir96/meltor/browser";
import type { Bpy } from "./bpy.ts";
import { blendInfo, draw, program, readMeta } from "./render.ts";

export type * as types from "./bpy.ts";
export type { Bpy };

/** What a scene file can say about itself: `export const meta: SceneMeta = { duration: 5 }`. */
export interface SceneMeta {
  /** Seconds. Default: the length on the timeline. */
  duration?: number;
  /** Size in pixels. Default: the video's. */
  width?: number;
  height?: number;
  /** Keep the background transparent. */
  alpha?: boolean;
  /** "eevee" (fast) or "cycles" (path tracing). Default: what the .blend file says, else "eevee". */
  engine?: "eevee" | "cycles";
  /** Samples per pixel. Default: Blender's, or the .blend file's. */
  samples?: number;
}

export interface BlenderOptions extends SceneMeta {
  /** Values for the scene. Must survive JSON; a change renders the clip again. Not for .blend files. */
  props?: Record<string, unknown>;
  /** Short name for messages and files. Default: the file's name. Give one when you use a scene twice with other props. */
  name?: string;
  /**
   * More files and folders that decide the picture. Imports of a TypeScript scene, the assets and the files a .blend uses
   * are found by themselves; modules a Python script imports and simulation caches are not.
   */
  inputs?: readonly string[];
  /** Folder with textures, models and fonts for the scene. Default: `public` next to the video file, if it exists. */
  publicDir?: string;
  /** The files or folders of publicDir this scene uses. Default: all of them, so a change of any renders the scene again. */
  assets?: readonly string[];
  /** Import names to replace in a TypeScript scene, e.g. { "@lib": "./lib" }. */
  alias?: Record<string, string>;
}

/** What a scene's default export gets. */
export interface Stage<Props = Record<string, unknown>> {
  /** Blender's Python API. Named arguments go in an object at the end: `bpy.ops.mesh.primitive_cube_add({ size: 1 })`. */
  bpy: Bpy;
  width: number;
  height: number;
  fps: number;
  /** Seconds. */
  duration: number;
  /** Frame 0 is the first one, so second `t` is frame `t * fps`: use that for keyframes. */
  frames: number;
  props: Props;
  /** Absolute path of a file in publicDir. */
  asset(path: string): string;
  /** Runs Python code in Blender with these variables and gives back what it puts in `result`. */
  python<T = any>(code: string, vars?: Record<string, unknown>): T;
  /** A Python module: `module("bmesh")`. */
  module(name: string): any;
}

/** Moves the scene to second `t`, for what is easier to compute than to animate with keyframes. The same `t` must give the same picture. */
export type Update = (t: number, frame: number) => void | Promise<void>;

/** The default export of a scene file: builds the scene once, starting from an empty one. */
export type Scene<Props = Record<string, unknown>> = (stage: Stage<Props>) => void | Update | Promise<void | Update>;

const { version: VERSION } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const META = ["duration", "width", "height", "alpha", "engine", "samples"] as const;
export type Kind = "scene" | "python" | "blend";

const kindOf = (path: string): Kind => {
  const x = extname(path).toLowerCase();
  if (/^\.[cm]?[jt]s$/.test(x)) return "scene";
  if (x === ".py" || x === ".blend") return x === ".py" ? "python" : "blend";
  throw new MeltorError(`blender() takes a .ts, .js, .py or .blend file, not ${path}`);
};

/**
 * A Blender scene, drawn by the Blender on this computer. In TypeScript, the default export builds it:
 *
 *     export const meta = { duration: 5 };
 *     export default (({ bpy }) => {
 *       bpy.ops.mesh.primitive_monkey_add();
 *       const monkey = bpy.context.object;
 *       ...
 *       return (t) => { monkey.rotation_euler.z = t; };   // or use keyframes and return nothing
 *     }) satisfies Scene;
 */
export function blender(path: string, options: BlenderOptions = {}): Clip {
  if (typeof path !== "string") throw new MeltorError("blender() takes the path of a scene, not an import: \"./scenes/robot.ts\"");
  const { name, inputs = [], publicDir, assets, alias, ...picture } = options, kind = kindOf(path);
  if (kind === "blend" && options.props) throw new MeltorError(`${path}: a .blend file can't read props`);
  const scene = new SceneFile(path, { ...(publicDir === undefined ? {} : { publicDir }), ...(assets ? { assets } : {}), ...(alias ? { alias } : {}) });
  const modules = (ctx: PlanContext) => scene.modules(ctx, fileURLToPath(import.meta.url));
  const file = (ctx: PlanContext): string => {
    const f = scene.file(ctx);
    if (!existsSync(f)) throw new MeltorError(`the scene ${f} does not exist`);
    return f;
  };
  const source = async (ctx: PlanContext, out?: string) => bundleScene({ scene: file(ctx), alias: scene.alias(ctx), modules: modules(ctx), ...(out ? { out } : {}) });
  /** The scene's meta, and the options, which win. */
  const settings = async (ctx: PlanContext): Promise<SceneMeta> => {
    const meta: SceneMeta = kind === "scene" ? await readMeta((out) => source(ctx, out)) : {}, unknown = Object.keys(meta).filter((k) => !(META as readonly string[]).includes(k));
    if (unknown.length) throw new MeltorError(`meta has unknown fields: ${unknown.join(", ")}. It can have ${META.join(", ")}`);
    for (const k of META) if (options[k] !== undefined) Object.assign(meta, { [k]: options[k] });
    if (meta.engine !== undefined && meta.engine !== "eevee" && meta.engine !== "cycles") throw new MeltorError(`engine "${meta.engine}": use "eevee" or "cycles"`);
    if (meta.samples !== undefined && !(Number.isInteger(meta.samples) && meta.samples > 0)) throw new MeltorError(`samples ${meta.samples}: use a whole number above 0`);
    return meta;
  };
  const paint = async (out: string, ctx: Parameters<Clip["render"]>[1], second?: number) => draw({
    ctx, out, kind, file: file(ctx), settings: await settings(ctx), props: options.props ?? {}, assets: kind === "blend" ? [] : scene.assets(ctx),
    bundle: (dir) => source(ctx, dir), ...(second === undefined ? {} : { second }),
  });

  return {
    name: name ?? basename(path).replace(/\.\w+$/, ""),
    plugin: `meltor-plugin-blender ${VERSION}`,
    recipe: "meltor-plugin-blender 0.1.0",
    file: path,
    options: picture,
    gpu: true,
    tiles: false, // not browser screenshots
    inputs: async (ctx) => {
      const f = file(ctx), own = kind === "scene" ? (await source(ctx)).files : kind === "blend" ? [f, ...(await blendInfo(ctx, f)).files] : [f];
      return [...own, ...(kind === "blend" ? [] : scene.assets(ctx).map(([, a]) => a)), ...inputs.map((i) => ctx.resolve(i)), program()];
    },
    output: async (ctx) => {
      const meta = await settings(ctx), size = { width: meta.width ?? ctx.video.width, height: meta.height ?? ctx.video.height, color: "sdr" as const, ...(meta.alpha ? { alpha: true } : {}) };
      if (kind === "blend") { // keeps its own rate, which its keyframes count in; Meltor converts it
        const { fps, frames } = await blendInfo(ctx, file(ctx));
        return { ...size, fps, frames: meta.duration === undefined ? frames : Math.round((meta.duration * fps[0]) / fps[1]) };
      }
      const [n, d] = ctx.video.fps, frames = meta.duration === undefined ? ctx.frames : Math.round((meta.duration * n) / d);
      if (!frames) throw new MeltorError(`the scene ${path} has no length. Give add() a duration, or ${kind === "scene" ? "export const meta = { duration: 5 } from the scene" : "blender() one"}`);
      return { ...size, frames } satisfies ClipOutput;
    },
    render: (out, ctx) => paint(out, ctx),
    still: (second, out, ctx) => paint(out, ctx, second),
  };
}
