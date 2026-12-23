/** Starts Blender, and for a TypeScript scene also the Node process that tells it what to do. */
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exec, MeltorError, must, type PlanContext, type Rate, rate, type RenderContext, which } from "@danielxir96/meltor";
import type { Kind, SceneMeta } from "./index.ts";
import type { RunnerConfig } from "./runner.ts";

const SCRIPT = fileURLToPath(new URL("../python/meltor_blender.py", import.meta.url));
const RUNNER = fileURLToPath(new URL(`./runner${extname(import.meta.url)}`, import.meta.url));

export function program(): string {
  const own = process.env["MELTOR_BLENDER"], f = own ? (existsSync(own) ? own : undefined) : which("blender");
  if (!f) throw new MeltorError(own ? `MELTOR_BLENDER: ${own} does not exist` : "Blender is not installed or not on PATH: https://www.blender.org/download/. If it is somewhere else, set MELTOR_BLENDER to its path");
  return f;
}

/** Factory settings: nothing of the user's own Blender changes the picture. No scripts out of .blend files. */
const blenderArgs = (config: string): string[] => ["-b", "--factory-startup", "-Y", "--python-exit-code", "1", "-P", SCRIPT, "--", config];

async function temporary<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "meltor-blender-"));
  try { return await work(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
/** Blender, with its own temporary files in `dir` too: it leaves them behind when it is stopped. */
const startBlender = (dir: string, config: string, signal?: AbortSignal) =>
  exec(program(), blenderArgs(config), { env: { ...process.env, TMPDIR: dir }, ...(signal ? { signal } : {}) });
const read = (file: string): Promise<string> => readFile(file, "utf8").catch(() => "");
const last = (s: string, n: number): string => s.trim().split("\n").slice(-n).map((l) => `  ${l}`).join("\n");

const runner = async (dir: string, config: RunnerConfig, signal?: AbortSignal) => {
  const f = join(dir, "runner.json");
  await writeFile(f, JSON.stringify(config));
  return exec(process.execPath, ["--enable-source-maps", "--disable-warning=ExperimentalWarning", RUNNER, f], signal ? { signal } : {});
};

export function readMeta(bundle: (out: string) => Promise<{ exports: string[] }>): Promise<SceneMeta> {
  return temporary(async (dir) => {
    if (!(await bundle(dir)).exports.includes("meta")) return {};
    await module(dir);
    const out = join(dir, "meta.json"), r = await runner(dir, { scene: join(dir, "scene.js"), meta: out });
    if (r.code) throw new MeltorError(`the scene's meta could not be read: ${r.stderr.trim()}`);
    const meta = JSON.parse(await read(out)) as unknown;
    if (typeof meta !== "object" || meta === null || Array.isArray(meta)) throw new MeltorError(`meta is ${JSON.stringify(meta)}, not an object`);
    return meta;
  });
}
/** The bundle is an ES module. */
const module = (dir: string): Promise<void> => writeFile(join(dir, "package.json"), '{"type":"module"}');

export interface BlendInfo { fps: Rate; frames: number; files: string[] }

/** Length, rate and files of a .blend. Remembered until it, or one of the files, changes: asking Blender takes a second. */
export async function blendInfo(ctx: PlanContext, file: string): Promise<BlendInfo> {
  const cache = join(ctx.cache, `blend-${createHash("sha256").update(file).digest("hex").slice(0, 16)}.json`);
  const stamp = (f: string): string => { const s = statSync(f, { throwIfNoEntry: false }); return s ? `${s.size} ${s.mtimeMs} ${s.ctimeMs}` : ""; };
  let known: { stamps: Record<string, string>; info: BlendInfo; missing: string[] } | undefined;
  try { known = JSON.parse(await read(cache)); } catch { /* ask Blender */ }
  if (!known || Object.entries(known.stamps).some(([f, s]) => stamp(f) !== s)) {
    const said = await temporary(async (dir) => {
      const config = join(dir, "config.json"), info = join(dir, "info.json");
      await writeFile(config, JSON.stringify({ mode: "info", file, info, temp: dir }));
      const r = await startBlender(dir, config);
      if (r.code || !existsSync(info)) throw new MeltorError(`Blender could not read ${file}: ${await read(join(dir, "error")) || last(r.stderr || r.stdout.toString(), 8)}`);
      return JSON.parse(await read(info)) as { first: number; last: number; fps: number; base: number; files: string[] };
    });
    // The rate is fps / base, with a rounded base for 29.97 and the like.
    const exact = said.fps / said.base, ntsc = (Math.round(exact) * 1000) / 1001;
    const fps: Rate = Math.abs(exact - Math.round(exact)) < 1e-4 ? [Math.round(exact), 1] : Math.abs(exact - ntsc) < 1e-3 ? [Math.round(exact) * 1000, 1001] : [Math.round(exact * 1000), 1000];
    const files = said.files.filter((f) => existsSync(f));
    known = { stamps: Object.fromEntries([file, ...said.files].map((f) => [f, stamp(f)])), info: { fps, frames: said.last - said.first + 1, files }, missing: said.files.filter((f) => !existsSync(f)) };
    await mkdir(ctx.cache, { recursive: true });
    await writeFile(`${cache}.${process.pid}`, JSON.stringify(known));
    await rename(`${cache}.${process.pid}`, cache);
  }
  for (const f of known.missing) ctx.log(`warning: ${f}, which ${file} uses, was not found`);
  return known.info;
}

export interface Drawing {
  ctx: RenderContext;
  out: string;
  kind: Kind;
  file: string;
  settings: SceneMeta;
  props: Record<string, unknown>;
  assets: [string, string][];
  bundle(dir: string): Promise<unknown>;
  /** Only the frame at this second, as a PNG. */
  second?: number;
}

export function draw({ ctx, out, kind, file, settings, props, assets, bundle, second }: Drawing): Promise<void> {
  const { output, engine } = ctx, { width, height, alpha = false } = output, fps = rate(output.fps), [n, d] = fps, frames = output.frames!, still = second !== undefined;
  const first = still ? Math.min(frames - 1, Math.max(0, Math.round((second * n) / d))) : 0, count = still ? 1 : frames, duration = (frames * d) / n;
  return temporary(async (dir) => {
    const config = join(dir, "config.json"), requests = join(dir, "requests"), answers = join(dir, "answers");
    await writeFile(config, JSON.stringify({
      mode: kind, file, temp: dir, requests, answers, width, height, alpha, fps, frames, duration, first, count, props, assets, engine: settings.engine, samples: settings.samples,
      ...(still ? { still: out } : { encoder: [engine.ffmpeg, "-v", "error", "-y", "-f", "image2pipe", "-c:v", "png", "-framerate", `${n}/${d}`, "-i", "-", ...codec(ctx), out] }),
    }));
    if (kind === "scene") {
      await Promise.all([bundle(dir), must("mkfifo", "mkfifo", [requests, answers])]);
      await module(dir);
    }
    let shown = 0;
    const progress = setInterval(async () => {
      const quarter = Math.floor((Number(await read(join(dir, "progress"))) / count) * 4);
      if (quarter > shown && quarter < 4) ctx.log(`${(shown = quarter) * 25} %`);
    }, 500);
    try {
      // Each of the two waits for the other, so when one fails the other has to be stopped.
      const stopScene = new AbortController(), stopBlender = new AbortController(), aborted = { code: -1, stdout: Buffer.alloc(0), stderr: "" };
      const quiet = (e: unknown): typeof aborted => { if ((e as Error).name === "AbortError") return aborted; throw e; };
      const scene = kind !== "scene" ? undefined : runner(dir, { scene: join(dir, "scene.js"), requests, answers, assets, stage: { width, height, fps: n / d, duration, frames, props }, first, count }, stopScene.signal)
        .catch(quiet).then((r) => { if (r.code) stopBlender.abort(); return r; });
      const blender = startBlender(dir, config, stopBlender.signal)
        .catch(quiet).then((r) => { setTimeout(() => stopScene.abort(), 2000).unref(); return r; });
      const [s, b] = await Promise.all([scene, blender]);
      for (const line of [...(s?.stdout.toString() ?? "").split("\n").map((l) => l && `[scene] ${l}`), ...(await read(join(dir, "log"))).split("\n")]) if (line) ctx.log(line);
      const error = await read(join(dir, "error"));
      const crashed = b.code === -1 ? "it was stopped" : `Blender failed (exit code ${b.code}): ${error || `\n${last(b.stderr || b.stdout.toString(), 12)}`}`;
      if (s?.code && s.stderr && !/^Error: Blender stopped/.test(s.stderr)) throw new MeltorError(s.stderr.trim());
      if (b.code || s?.code) throw new MeltorError(kind === "python" && error ? error : crashed);
      if (!existsSync(out)) throw new MeltorError(`Blender wrote no picture:\n${last(b.stdout.toString(), 12)}`);
    } finally { clearInterval(progress); }
  });
}

function codec({ output, video }: RenderContext): string[] {
  // The PNGs are tagged sRGB; the clips of all plugins say Rec.709.
  const tags = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"], tagged = "setparams=color_primaries=bt709:color_trc=bt709";
  if (output.alpha) return ["-vf", `scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le,${tagged}`, "-c:v", "prores_ks", "-profile:v", "4444", ...tags];
  // For an HLG video this file is only a step on the way, so it keeps all the colour detail; for an SDR one it is used as it is.
  const [pixels, qp] = video.color === "hlg" ? ["yuv444p", "8"] : ["yuv420p", "14"];
  return ["-vf", `scale=out_color_matrix=bt709:out_range=tv,format=${pixels},${tagged}`, "-c:v", "hevc_nvenc", "-preset", "p4", "-rc", "constqp", "-qp", qp, "-g", "60", "-tag:v", "hvc1", ...tags];
}
