/// <reference lib="dom" preserve="true" />
/** Plain Three.js scenes as clips: the scene draws on a canvas, one frame at a time, on a clock that Meltor moves. */
import { type SceneMeta, SceneFile, type SceneOptions } from "@danielxir96/meltor/browser";
import type { Clip } from "@danielxir96/meltor";
import { capture } from "./capture.ts";

export type { SceneMeta };
export type ThreejsOptions = SceneOptions;

/** What a scene's default export gets. */
export interface Stage<Props = Record<string, unknown>> {
  /** Give it to the renderer: `new WebGLRenderer({ canvas, antialias: true })`. It has the clip's size already. */
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  fps: number;
  /** Seconds. */
  duration: number;
  frames: number;
  props: Props;
  /** URL of a file in publicDir, for loaders. */
  asset(path: string): string;
}

/** Draws the picture at second `t`. The same `t` must always give the same picture. */
export type Update = (t: number, frame: number) => void | Promise<void>;

/** The default export of a scene file: builds the scene once and returns the function that draws it. */
export type Scene<Props = Record<string, unknown>> = (stage: Stage<Props>) => Update | Promise<Update>;

/**
 * A Three.js scene file. Its default export builds the scene and returns `(t) => void`, which draws second `t`:
 *
 *     export const meta = { duration: 5 };
 *     export default (({ canvas, width, height }) => {
 *       const renderer = new WebGLRenderer({ canvas, antialias: true });
 *       ...
 *       return (t) => { mesh.rotation.y = t; renderer.render(scene, camera); };
 *     }) satisfies Scene;
 */
export function threejs(path: string, options: ThreejsOptions = {}): Clip {
  const scene = new SceneFile(path, options);
  return {
    ...scene.clip({ name: "meltor-plugin-threejs", recipe: "0.1.1", url: import.meta.url }),
    tiles: false, // the pixels come straight from the canvas
    render: (out, ctx) => capture(scene, ctx, { out }),
    still: (second, out, ctx) => capture(scene, ctx, { out, second }),
  };
}
