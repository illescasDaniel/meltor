/** The part of a clip that is the same for every plugin that draws a scene file in the browser. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { copyFile, mkdir, rm, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Clip, ClipOutput, PlanContext } from "../clip.ts";
import { MeltorError, message } from "../errors.ts";
import { Browser } from "./browser.ts";
import { bundleScene, moduleFolders } from "./bundle.ts";

/** What a scene file can say about itself: `export const meta: SceneMeta = { duration: 5 }`. */
export interface SceneMeta {
  /** Seconds. */
  duration?: number;
  /** Size in pixels. Default: the video's. */
  width?: number;
  height?: number;
  /** Keep the transparent background. */
  alpha?: boolean;
}

export interface SceneOptions extends SceneMeta {
  /** Values for the scene. Must survive JSON; a change renders the clip again. */
  props?: Record<string, unknown>;
  /** Short name for messages and files. Default: the file's name. Give one when you use a scene twice with other props. */
  name?: string;
  /** Folder with fonts, images and footage for the scene. Default: `public` next to the video file, if it exists. */
  publicDir?: string;
  /**
   * The files or folders of publicDir this scene uses. Default: all of them, so a change of any renders the scene again.
   * With a list, the scene can't load anything else from there.
   */
  assets?: readonly string[];
  /** Import names to replace in the scene, e.g. { "@lib": "./lib" }. */
  alias?: Record<string, string>;
  /** The black areas are real picture: skip the check for missing browser tiles. */
  allowBlack?: boolean;
}

/** Where the command was started. Not asked later: Remotion's bundler changes the folder of the process while it runs. */
const START = process.cwd();

export type SceneClip = Omit<Clip, "render" | "still">;

export class SceneFile {
  readonly path: string;
  readonly options: SceneOptions;
  constructor(path: string, options: SceneOptions) {
    if (typeof path !== "string") throw new MeltorError("a scene is passed as a path, not as an import: \"./scenes/price.tsx\"");
    [this.path, this.options] = [path, options];
  }

  file(ctx: PlanContext): string { return ctx.resolve(this.path); }
  alias(ctx: PlanContext): Record<string, string> {
    return Object.fromEntries(Object.entries(this.options.alias ?? {}).map(([k, v]) => [k, /^\.{0,2}\//.test(v) ? ctx.resolve(v) : v]));
  }
  /** Where packages are looked for when they are not above the importing file: near the scene, the video, the plugin. */
  modules(ctx: PlanContext, plugin: string): string[] { return moduleFolders(dirname(this.file(ctx)), ctx.dir, START, dirname(plugin)); }

  publicDir(ctx: PlanContext): string | undefined {
    const { publicDir } = this.options, dir = ctx.resolve(publicDir ?? "public");
    if (existsSync(dir)) return dir;
    if (publicDir !== undefined) throw new MeltorError(`publicDir ${dir} does not exist`);
    return undefined;
  }

  /** Files of publicDir the scene may use, as [path inside publicDir, real path]. */
  assets(ctx: PlanContext): [string, string][] {
    const dir = this.publicDir(ctx), found: [string, string][] = [];
    if (!dir) { if (this.options.assets?.length) throw new MeltorError(`assets: there is no ${ctx.resolve("public")} folder`); return found; }
    const add = (p: string, listed: boolean): void => {
      const f = join(dir, p);
      let s;
      try { s = statSync(f); } catch {
        if (listed) throw new MeltorError(`asset "${p}" is not in ${dir}`);
        ctx.log(`warning: ${f} is a dead link`);
        return;
      }
      if (s.isDirectory()) for (const n of readdirSync(f).sort()) add(join(p, n), false); else found.push([p, f]);
    };
    if (this.options.assets) for (const a of this.options.assets) add(a, true); else for (const n of readdirSync(dir).sort()) add(n, false);
    return found;
  }

  /** Real copies of the assets (links followed; free on file systems with reflinks) in a folder that holds nothing else. */
  async stage(ctx: PlanContext, dir: string): Promise<string> {
    const wanted = new Map(this.assets(ctx));
    await mkdir(dir, { recursive: true });
    for (const n of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const f = join(n.parentPath, n.name);
      if (!n.isDirectory() && !wanted.has(relative(dir, f))) await rm(f);
    }
    for (const [p, from] of wanted) {
      const to = join(dir, p), [a, b] = await Promise.all([stat(from), stat(to).catch(() => undefined)]);
      if (b && b.size === a.size && b.mtimeMs >= a.mtimeMs && b.mtimeMs >= a.ctimeMs) continue;
      await mkdir(dirname(to), { recursive: true });
      await rm(to, { force: true });
      await copyFile(from, to, constants.COPYFILE_FICLONE);
    }
    return dir;
  }

  /** Everything of a Clip that doesn't depend on how the frames are made. `files`: more files that decide the picture. `recipe`: the plugin's version that last changed the picture. */
  clip(plugin: { name: string; url: string; recipe?: string; files?(ctx: PlanContext): string[] }): SceneClip {
    const { options } = this, { version } = JSON.parse(readFileSync(new URL("../package.json", plugin.url), "utf8")) as { version: string };
    const self = this;
    const { name, allowBlack, publicDir: _p, assets: _a, ...picture } = options;
    const modules = (ctx: PlanContext) => this.modules(ctx, new URL(plugin.url).pathname);
    return {
      name: name ?? basename(this.path).replace(/\.\w+$/, ""),
      plugin: `${plugin.name} ${version}`,
      ...(plugin.recipe ? { recipe: `${plugin.name} ${plugin.recipe}` } : {}),
      file: this.path,
      options: picture,
      gpu: true,
      ...(allowBlack === undefined ? {} : { allowBlack }),
      inputs: async (ctx) => {
        const { files } = await bundleScene({ scene: self.file(ctx), alias: self.alias(ctx), modules: modules(ctx) });
        return [...files, ...self.assets(ctx).map(([, f]) => f), ...(plugin.files?.(ctx) ?? []), ctx.browser()];
      },
      output: async (ctx) => {
        const meta = { ...await readMeta(self.file(ctx), self.alias(ctx), modules(ctx), ctx.browser(), ctx.stallSeconds), ...definedOnly({ duration: options.duration, width: options.width, height: options.height, alpha: options.alpha }) };
        const [n, d] = ctx.video.fps, frames = meta.duration === undefined ? ctx.frames : Math.round((meta.duration * n) / d);
        if (!frames) throw new MeltorError(`the scene ${self.path} has no length. Give add() a duration, or export const meta = { duration: 5 } from the scene`);
        const out: ClipOutput = { width: meta.width ?? ctx.video.width, height: meta.height ?? ctx.video.height, frames, color: "sdr" };
        return meta.alpha ? { ...out, alpha: true } : out;
      },
    };
  }
}

const definedOnly = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** The scene's `meta`, read by running the module in the browser: it may be computed from anything the scene imports. */
async function readMeta(scene: string, alias: Record<string, string>, modules: string[], browser: string, stallSeconds: number | undefined): Promise<SceneMeta> {
  const { exports, code } = await bundleScene({ scene, alias, modules, code: true });
  if (!exports.includes("meta")) return {};
  const b = await Browser.launch(browser, { stallSeconds });
  try {
    const page = await b.page({ width: 320, height: 180, log: () => {} });
    const url = `data:text/javascript;base64,${Buffer.from(code!).toString("base64")}`;
    const meta = await page.evaluate<unknown>(`import(${JSON.stringify(url)}).then((m) => m.meta)`);
    if (typeof meta !== "object" || meta === null) throw new MeltorError(`meta is ${JSON.stringify(meta)}, not an object`);
    const known = ["duration", "width", "height", "alpha"], unknown = Object.keys(meta).filter((k) => !known.includes(k));
    if (unknown.length) throw new MeltorError(`meta has unknown fields: ${unknown.join(", ")}. It can have ${known.join(", ")}`);
    return meta;
  } catch (e) { throw new MeltorError(`the scene ${scene} could not be read: ${message(e)}`); } finally { await b.close(); }
}

export const sceneCache = (ctx: PlanContext, scene: string, ...more: string[]): string => resolve(ctx.cache, basename(scene).replace(/\W+/g, "-"), ...more);
