/** Draws frames of a page without FFmpeg and without a graphics card. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { findBrowser, type PlanContext } from "@danielxir96/meltor";
import { Browser, SceneFile, type SceneOptions } from "@danielxir96/meltor/browser";
import { FILES } from "../src/page.ts";
import { serve } from "../src/server.ts";

let executable: string | undefined;
try { executable = findBrowser(); } catch { /* the tests are skipped */ }
export const skip = executable ? false : "needs the browser of meltor setup";
export const width = 160, height = 90, fps = 30;

export type Files = Record<string, string | Buffer>;

export function folder(files: Files): { dir: string; ctx: PlanContext; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), "meltor-html-"));
  for (const [name, data] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), data); }
  const ctx = { dir, cache: join(dir, ".cache"), resolve: (p: string) => resolve(dir, p), video: { width, height, fps: [fps, 1], color: "sdr" }, browser: () => executable!, log() {} } as unknown as PlanContext;
  return { dir, ctx, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface Drawing {
  /** Which frames each tab draws. */
  tabs: number[][];
  options?: SceneOptions;
  format?: string;
  scale?: number;
  size?: [width: number, height: number];
  /** Called with each frame that arrives; the tab gets its answer when this is done. */
  arrived?(frame: number): Promise<void>;
  log?(line: string, bad: boolean): void;
}

/** `files["page.html"]` is the page. Answers its frames as RGBA (or as `format`). */
export async function draw(files: Files, { tabs, options = {}, format = "rgba", scale = 1, size: [w, h] = [width, height], log = () => {}, arrived = async () => {} }: Drawing): Promise<{ frames: Map<number, Buffer>; format: string; renderer: string }> {
  const { ctx, remove } = folder(files), scene = new SceneFile("page.html", options), frames = new Map<number, Buffer>();
  const server = await serve(scene, ctx, join(ctx.cache, "bundle"), tabs.length, async (f, pixels) => { frames.set(f, Buffer.concat(pixels)); await arrived(f); return true; }).catch((e: unknown) => { remove(); throw e; });
  const browser = await Browser.launch(executable!);
  let started = { format: "", renderer: "" };
  try {
    await Promise.all(tabs.map(async (list, tab) => {
      const page = await browser.page({ width: w, height: h, log });
      await page.goto(server.urls[tab]!);
      const stage = { width: w, height: h, fps, frames: 90, duration: 3, props: options.props ?? {}, alpha: !!options.alpha };
      started = await page.evaluate(`meltor.start(${JSON.stringify(stage)}, ${JSON.stringify(FILES + scene.file(ctx))}, ${scale}, ${JSON.stringify(format)})`);
      server.check();
      await page.evaluate(`meltor.draw(${JSON.stringify(list)})`);
      server.check();
    }));
    return { frames, ...started };
  } catch (e) {
    server.check();
    throw new Error((await server.original((e as Error).message)).replaceAll(`${ctx.dir}/`, ""));
  } finally { await browser.close(); server.close(); remove(); }
}

/** RGBA of one point. */
export const at = (picture: Buffer | undefined, x: number, y: number): number[] => [...picture!.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
/** The first column in row `y` that is mostly red. */
export function redFrom(picture: Buffer | undefined, y: number): number {
  for (let x = 0; x < width; x++) { const [r, g] = at(picture, x, y); if (r! > 200 && g! < 60) return x; }
  return -1;
}
