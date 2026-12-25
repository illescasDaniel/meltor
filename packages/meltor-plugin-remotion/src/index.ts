/** Remotion scenes as clips, Three.js inside Remotion included. Remotion itself is the user's own install. */
import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Clip, findBrowser, MeltorError, type PlanContext, rate, type RenderContext } from "@danielxir96/meltor";
import { type GraphicsMemory, isSoftware, requireGpu, sceneCache, SceneFile, type SceneMeta, type SceneOptions, withGraphicsMemory } from "@danielxir96/meltor/browser";

export type { SceneMeta };

export interface RemotionOptions extends SceneOptions {
  /** Browser tabs that draw at the same time. Default: 8, or 4 for scenes with Three.js, which fill the graphics memory. */
  tabs?: number;
}

const HERE = fileURLToPath(import.meta.url), START = process.cwd();

/** Remotion's bundler changes the folder of the process while it runs, so one bundle at a time. */
let bundling: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = bundling.then(work);
  bundling = mine.catch(() => {});
  return mine;
}

/** The user's copy of a package: near the scene first, then near the video, then near this plugin. */
function locate(name: string, scene: SceneFile, ctx: PlanContext): string {
  for (const from of [scene.file(ctx), join(ctx.dir, "x"), join(START, "x"), HERE]) {
    try { return createRequire(from).resolve(name); } catch { /* next */ }
  }
  throw new MeltorError(`${name.replace(/\/package\.json$/, "")} is not installed. Remotion is not part of Meltor (it has its own licence, https://remotion.dev/license): npm install remotion @remotion/bundler @remotion/renderer react react-dom`);
}

/**
 * Remotion's own build of the same browser gives it the pixels as they are, without a JPEG or PNG in between: twice as fast.
 * The project's copy if it has one, or else one for all projects, downloaded once. One that the user chose (--browser, MELTOR_BROWSER) wins.
 */
async function withFastBrowser<C extends PlanContext>(scene: SceneFile, ctx: C): Promise<C> {
  const given = ctx.browser();
  if (process.env["MELTOR_BROWSER"] || given !== findBrowser()) return ctx;
  const file = locate("@remotion/renderer", scene, ctx);
  let found = installed.get(file);
  // Not in Remotion's public interface: if it moves, Meltor's browser draws.
  if (!found) installed.set(file, found = import(pathToFileURL(join(dirname(file), "get-local-browser-executable.js")).href).then((m) => {
    const own = (m.getLocalBrowserExecutable ?? m.default.getLocalBrowserExecutable)({ preferredBrowserExecutable: null, logLevel: "error", indent: false, chromeMode: "headless-shell" }) as string;
    return OWN.test(own) ? own : undefined;
  }).catch(() => undefined).then((own) => own ?? download(file, join(dirname(given), "../../remotion"), (l) => ctx.log(l))));
  const own = await found;
  return own ? Object.create(ctx, { browser: { value: () => own } }) as C : ctx;
}
/** Asked once: Remotion looks from the folder of the process, which its bundler changes later. */
const installed = new Map<string, Promise<string | undefined>>();
/** In the path of Remotion's build. The others are Google's, like Meltor's. */
const OWN = /\d-remotion-v\d/;

/** Remotion installs into the folder it runs in, so it runs in one of its own. It answers with the browser, or with nothing if it has no build for this system. */
const ENSURE = `const { dirname, join } = require("node:path"), renderer = process.argv[1], options = { chromeMode: "headless-shell", version: null };
const { getRevisionInfo } = require(join(dirname(renderer), "browser/BrowserFetcher.js")), { executablePath, local } = getRevisionInfo(options);
process.on("unhandledRejection", () => {}); // a failed download has one too many, which would end this before the answer
if (${OWN}.test(executablePath)) (async () => {
  if (!local) { console.error("start"); await require(renderer).ensureBrowser({ chromeMode: "headless-shell", logLevel: "error", onBrowserDownload: () => ({ version: null, onProgress() {} }) }); }
  console.log(getRevisionInfo(options).executablePath);
})().catch((e) => { console.error("failed " + e.message.split("\\n")[0].replace(/[: ]+$/, "")); process.exitCode = 1; });`;

async function download(renderer: string, dir: string, log: (line: string) => void): Promise<string | undefined> {
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), "{}\n"); // Remotion looks for the nearest one
  } catch { return undefined; }
  const p = spawn(process.execPath, ["-e", ENSURE, renderer], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { if (!err && String(d).startsWith("start")) log("downloading Remotion's own browser, once (108 MB, 243 MB on the disk): it draws about twice as fast"); err += d; });
  const code = await new Promise<number | null>((done) => { p.on("close", done); p.on("error", () => done(1)); });
  if (!code) return out.trim() || undefined;
  const why = /^failed (.*)$/m.exec(err)?.[1];
  if (why) log(`Remotion's own browser could not be installed (${why}). Meltor's draws, slower`);
  return undefined;
}

/**
 * A Remotion scene: a .tsx file whose default export is the component. Length and size come from `duration` in add(), or
 * from `export const meta = { duration: 5, width, height, alpha }` in the scene. `useVideoConfig()` has the final values,
 * and the component gets `props`.
 */
export function remotion(path: string, options: RemotionOptions = {}): Clip {
  const { tabs, ...shared } = options, scene = new SceneFile(path, shared);
  let three = false;
  const base = scene.clip({
    name: "meltor-plugin-remotion", recipe: "0.1.1", url: import.meta.url,
    files: (ctx) => ["remotion/package.json", "@remotion/renderer/package.json", "@remotion/bundler/package.json"].map((p) => locate(p, scene, ctx)),
  });
  return {
    ...base,
    // Two scenes with Three.js can fill the graphics memory. Then they lose their 3D picture, and are slower too.
    get parallel() { return !three; },
    inputs: async (ctx) => {
      const files = await base.inputs(await withFastBrowser(scene, ctx));
      three = files.some((f) => f.includes(`${sep}node_modules${sep}three${sep}`));
      return files;
    },
    render: async (out, ctx) => draw(scene, await withFastBrowser(scene, ctx), out, { tabs: tabs ?? Math.min(three ? 4 : 8, Math.max(1, availableParallelism() - 2)) }),
    still: async (second, out, ctx) => draw(scene, await withFastBrowser(scene, ctx), out, { second }),
  };
}

/** Transparent 4K: with one thread per core of a big processor FFmpeg holds 7 GB of frames, with 16 it is as fast and holds 5. */
const fewerThreads = ({ type, args }: { type: string; args: string[] }): string[] => {
  if (type !== "pre-stitcher") return args;
  const i = args.indexOf("-i"), t = ["-threads", String(Math.min(16, availableParallelism()))];
  return [...args.slice(0, i), ...t, ...args.slice(i, -1), ...t, ...args.slice(-1)];
};

async function draw(scene: SceneFile, ctx: RenderContext, out: string, { second, tabs = 1 }: { second?: number; tabs?: number }): Promise<void> {
  const { width, height } = ctx.output;
  await withGraphicsMemory({ width, height, pages: tabs, still: second !== undefined, log: ctx.log }, (n, memory) => drawWith(scene, ctx, out, { second, tabs: n }, memory));
}

async function drawWith(scene: SceneFile, ctx: RenderContext, out: string, { second, tabs }: { second: number | undefined; tabs: number }, memory: GraphicsMemory): Promise<void> {
  const { output } = ctx, [n, d] = rate(output.fps), fps = n / d, frames = output.frames!, still = second !== undefined, browserExecutable = ctx.browser();
  if (!still) await requireGpu(browserExecutable);
  const load = async <T>(name: string): Promise<T> => { const m = await import(pathToFileURL(locate(name, scene, ctx)).href) as T & { default?: T }; return "default" in m && m.default && Object.keys(m).length <= 2 ? m.default : m; };
  const { bundle } = await load<typeof import("@remotion/bundler")>("@remotion/bundler");
  const { makeCancelSignal, openBrowser, renderMedia, renderStill, selectComposition } = await load<typeof import("@remotion/renderer")>("@remotion/renderer");

  const file = scene.file(ctx), dir = sceneCache(ctx, file, `remotion-${process.pid}`), entry = join(dir, "entry.jsx"), props = scene.options.props ?? {};
  await mkdir(dir, { recursive: true });
  await writeFile(entry, `import React from "react";
import { Composition, registerRoot } from "remotion";
import * as module from ${JSON.stringify(file)};
const scene = { ...module };
const gl = document.createElement("canvas").getContext("webgl"), info = gl?.getExtension("WEBGL_debug_renderer_info");
console.log("[meltor gl] " + (gl ? gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : "none"));
gl?.getExtension("WEBGL_lose_context")?.loseContext();
if (typeof scene.default !== "function" && typeof scene.default !== "object") throw new Error("the scene must export a React component by default");
registerRoot(() => React.createElement(Composition, { id: "scene", component: scene.default, width: ${output.width}, height: ${output.height}, fps: ${fps},
  durationInFrames: ${frames}, defaultProps: ${JSON.stringify(props)}, calculateMetadata: scene.calculateMetadata }));
`);
  try {
    const publicDir = await scene.stage(ctx, sceneCache(ctx, file, "public"));
    const alias = scene.alias(ctx), folders = [...scene.modules(ctx, HERE)];
    const override = <C extends { resolve?: object; resolveLoader?: object }>(c: C): C => ({
      ...c,
      resolve: { ...c.resolve, modules: ["node_modules", ...folders], alias: { ...(c.resolve as { alias?: object } | undefined)?.alias, ...alias } },
      resolveLoader: { ...c.resolveLoader, modules: ["node_modules", ...folders] },
    });
    const serveUrl = await inTurn(() => bundle({
      entryPoint: entry, outDir: join(dir, "bundle"), publicDir, symlinkPublicDir: true, rspack: true, rootDir: dirname(file), ignoreRegisterRootWarning: true,
      enableCaching: false, webpackOverride: override, rspackOverride: override,
    })).catch((e: unknown) => { throw new MeltorError(`Remotion could not bundle ${file}: ${e instanceof Error ? e.message : String(e)}`); });

    let renderer = "", lost = false;
    const { cancel, cancelSignal } = makeCancelSignal();
    memory.onLow(cancel);
    const onBrowserLog = ({ text, type }: { text: string; type: string }) => {
      if (text.startsWith("[meltor gl] ")) renderer ||= text.slice(12);
      // Only a loss that the scene didn't ask for is restored: React Three Fiber gives up its context when a <Canvas> leaves.
      else if (text.includes("THREE.WebGLRenderer: Context Restored")) { if (!lost && !still) { lost = true; cancel(); } }
      else if (type === "error" || !/deprecated|THREE\.Clock|Download the React DevTools/.test(text)) ctx.log(`[scene] ${text.split("\n").slice(0, 4).join("\n")}`);
    };
    const chromiumOptions = { gl: "angle-egl" as const };
    const browser = await openBrowser("chrome", { browserExecutable, chromiumOptions });
    const common = { serveUrl, puppeteerInstance: browser, chromiumOptions, onBrowserLog, inputProps: props, logLevel: "error" as const, timeoutInMilliseconds: 90_000 };
    try {
      const found = await selectComposition({ ...common, id: "scene" });
      // The timeline counts on these numbers, whatever calculateMetadata says.
      const composition = { ...found, width: output.width, height: output.height, fps, durationInFrames: frames };
      if (still) {
        await renderStill({ ...common, composition, output: out, frame: Math.min(frames - 1, Math.max(0, Math.round(second * fps))), imageFormat: "png", overwrite: true });
        return;
      }
      if (isSoftware(renderer || "none")) throw new MeltorError(`the scene would be drawn without the graphics card (${renderer || "no WebGL"})`);
      let shown = 0;
      const rendered = renderMedia({
        ...common, cancelSignal, composition, outputLocation: out, overwrite: true, muted: true, concurrency: Math.min(tabs, frames), offthreadVideoCacheSizeInBytes: 2 * 1024 ** 3,
        ...(output.alpha ? { codec: "prores" as const, proResProfile: "4444" as const, imageFormat: "png" as const, pixelFormat: "yuva444p10le" as const, ffmpegOverride: fewerThreads }
          : { codec: "h264" as const, crf: 12, imageFormat: "jpeg" as const, jpegQuality: 100, pixelFormat: "yuv420p" as const, colorSpace: "bt709" as const, x264Preset: "veryfast" as const }),
        onProgress: ({ progress }) => { if (progress - shown >= 0.25 && progress < 1) ctx.log(`${Math.round((shown = Math.floor(progress * 4) / 4) * 100)} %`); },
      });
      await rendered.catch((e: unknown) => { if (!lost) throw e; });
      await memory.settle();
      if (lost) throw new MeltorError("the graphics card ran out of memory and the 3D picture was lost. Close other programs that use it, or draw with fewer `tabs`");
    } finally { await browser.close({ silent: true }); }
  } finally { await rm(dir, { recursive: true, force: true }); }
}
