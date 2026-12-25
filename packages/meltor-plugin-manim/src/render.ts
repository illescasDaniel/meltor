/** Starts Manim: once to learn what a scene needs and how long it is, then to draw it, in several processes. */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism, freemem, homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exec, MeltorError, must, type PlanContext, type RenderContext, rate, which } from "@danielxir96/meltor";

const SCRIPT = fileURLToPath(new URL("../python/meltor_manim.py", import.meta.url));

export interface Scene {
  file: string;
  scene: string | undefined;
  props: Record<string, unknown>;
  alpha: boolean;
  cwd: string;
  width: number;
  height: number;
  inputs: string[];
  processes: number | undefined;
}

/** MELTOR_MANIM, the virtual environment of the project (`.venv` next to the scene or the video, or in a folder above), or PATH. */
function program(ctx: PlanContext, s: Scene): string {
  const own = process.env["MELTOR_MANIM"];
  if (own) {
    if (!existsSync(own)) throw new MeltorError(`MELTOR_MANIM: ${own} does not exist`);
    return own;
  }
  for (const start of [dirname(s.file), ctx.dir])
    for (let dir = start, last = ""; dir !== last; last = dir, dir = dirname(dir)) {
      const f = join(dir, ".venv/bin/manim");
      if (existsSync(f)) return f;
    }
  const f = which("manim");
  if (!f) throw new MeltorError("Manim was not found: no .venv/bin/manim in the project and no manim on PATH. Install it with `uv tool install manim`, see https://docs.manim.community/en/stable/installation.html. If it is somewhere else, set MELTOR_MANIM to its path");
  return f;
}

async function temporary<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "meltor-manim-"));
  try { return await work(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const read = (file: string): Promise<string> => readFile(file, "utf8").catch(() => "");
const last = (s: string, n: number): string => s.trim().split("\n").slice(-n).map((l) => `  ${l}`).join("\n");
const sha = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);

const stamp = (f: string): string => { const s = statSync(f, { throwIfNoEntry: false }); return s ? `${s.size} ${s.mtimeMs} ${s.ctimeMs}` : ""; };
/** The same for a folder with everything in it. */
const stampAll = (f: string): string => (statSync(f, { throwIfNoEntry: false })?.isDirectory() ? sha(readdirSync(f, { recursive: true, encoding: "utf8" }).sort().map((n) => [n, stamp(join(f, n))])) : stamp(f));

/** Formulas and texts that Manim made into shapes. It knows them by their source, so files that LaTeX reads need another folder when they change. */
const media = (ctx: PlanContext, s: Scene): string => join(ctx.cache, "manim", s.inputs.length ? sha(s.inputs.map((f) => [f, stampAll(f)])) : "media");

/** One Manim process. The config is in a file, because its command has no place for it. */
async function run(ctx: PlanContext, s: Scene, dir: string, config: { mode: "info" | "render" | "still"; worker?: number } & Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  const f = join(dir, `config-${config.worker ?? 0}.json`), manim = program(ctx, s);
  await writeFile(f, JSON.stringify({ temp: dir, media: media(ctx, s), file: s.file, scene: s.scene, props: s.props, alpha: s.alpha, width: s.width, height: s.height, fps: ctx.video.fps, worker: 0, workers: 1, ...config }));
  const r = await exec(manim, ["render", SCRIPT], {
    cwd: s.cwd, ...(signal ? { signal } : {}),
    // One thread each: NumPy would start one per core in every process. The hash seed fixes the order of sets.
    env: { ...process.env, MELTOR_MANIM_CONFIG: f, PYTHONDONTWRITEBYTECODE: "1", PYTHONHASHSEED: "0", OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1", MKL_NUM_THREADS: "1" },
  });
  if (r.code) throw new MeltorError(await read(join(dir, "error")) || `${manim} failed (exit code ${r.code}):\n${last(r.stderr || r.stdout.toString(), 12)}`);
}

export interface SceneInfo {
  frames: number;
  /** Seconds that Manim takes to draw a frame, about. */
  draw: number;
  files: string[];
  warnings: string[];
}

const asking = new Map<string, Promise<SceneInfo>>();
/** Length and files of a scene. Remembered until one of them changes: Manim runs the scene for it, which takes seconds. */
export async function sceneInfo(ctx: PlanContext, s: Scene): Promise<SceneInfo> {
  const manim = program(ctx, s), { processes: _, ...what } = s, id = sha([ctx.cache, manim, what, ctx.video.fps]);
  const busy = asking.get(id);
  if (busy) return busy;
  const answer = ask(ctx, s, manim, id).finally(() => asking.delete(id));
  asking.set(id, answer);
  return answer;
}

async function ask(ctx: PlanContext, s: Scene, manim: string, id: string): Promise<SceneInfo> {
  const cache = join(ctx.cache, "manim", `scene-${id}.json`);
  let known: { stamps: Record<string, string>; info: SceneInfo } | undefined;
  try { known = JSON.parse(await read(cache)); } catch { /* ask Manim */ }
  if (known && existsSync(media(ctx, s)) && Object.entries(known.stamps).every(([f, x]) => stampAll(f) === x)) return known.info;
  // Taken before Manim reads them: a file that is saved meanwhile makes it ask again.
  const settings = [manim, SCRIPT, s.file, join(s.cwd, "manim.cfg"), join(homedir(), ".config/manim/manim.cfg"), ...s.inputs], stamps = Object.fromEntries(settings.map((f) => [f, stampAll(f)]));
  await mkdir(media(ctx, s), { recursive: true });
  return temporary(async (dir) => {
    const out = join(dir, "info.json");
    await run(ctx, s, dir, { mode: "info", info: out });
    const said = JSON.parse(await read(out)) as { frames: number; draw: number; files: string[]; package: string }, files = [...said.files, said.package];
    const lines = (await read(join(dir, "log"))).split("\n").filter(Boolean), info = { frames: said.frames, draw: said.draw, files, warnings: [...new Set(lines.filter((l) => l.startsWith("warning: ")))] };
    for (const l of lines) if (l.startsWith("[scene] ")) ctx.log(l);
    for (const f of files) stamps[f] ??= stampAll(f);
    await writeFile(`${cache}.${process.pid}`, JSON.stringify({ stamps, info }));
    await rename(`${cache}.${process.pid}`, cache);
    return info;
  });
}

/** As many as draw the frames as fast as one ffmpeg can take them (about 2 GB/s). More than 8 are not faster: each runs the scene's code for all frames. */
function processes(s: Scene, { frames, draw }: SceneInfo): number {
  const frame = s.width * s.height * 4, memory = freemem() / (300e6 + frame * 8);
  return s.processes ?? Math.max(1, Math.floor(Math.min(8, draw / (frame / 2e9) + 1, availableParallelism() / 2, frames / 10, memory / 2)));
}

export async function draw(ctx: RenderContext, s: Scene, out: string, second?: number): Promise<void> {
  const { output, engine } = ctx, [n, d] = rate(output.fps), frames = output.frames!;
  return temporary(async (dir) => {
    await mkdir(media(ctx, s), { recursive: true });
    if (second !== undefined) {
      await run(ctx, s, dir, { mode: "still", still: out, frame: Math.min(frames - 1, Math.max(0, Math.round((second * n) / d))) });
      if (!existsSync(out)) throw new MeltorError(`Manim drew no picture at ${second} s`);
      return;
    }
    const workers = processes(s, await sceneInfo(ctx, s)), pipe = join(dir, "frames"), turns = Array.from({ length: workers }, (_, i) => join(dir, `turn-${i}`));
    await must("mkfifo", "mkfifo", [pipe, ...turns]);
    const hold = await open(pipe, "r+"); // while this is open the pipe has no end, even when no process writes
    const stop = new AbortController();
    let failed: unknown, shown = 0, closed = false;
    const close = async () => { if (!closed) { closed = true; await hold.close(); } };
    const fail = (e: unknown) => { failed ??= e; stop.abort(); };
    const progress = setInterval(async () => {
      const quarter = Math.floor((Number(await read(join(dir, "progress"))) / frames) * 4);
      if (quarter > shown && quarter < 4) ctx.log(`${(shown = quarter) * 25} %`);
    }, 500);
    try {
      const encoder = must("encoding the scene", engine.ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", s.alpha ? "rgba" : "rgb0", "-s", `${s.width}x${s.height}`, "-framerate", `${n}/${d}`, "-i", pipe, ...codec(ctx), out], { signal: stop.signal }).catch(fail);
      await Promise.all(turns.map((_, worker) => run(ctx, s, dir, { mode: "render", worker, workers, pipe, turns, frames }, stop.signal).catch(fail)));
      await close();
      await encoder;
      if (failed) throw failed;
    } finally { clearInterval(progress); await close(); }
  });
}

/**
 * Lossless, and made on the processor: these clips don't hold the lock of the graphics card while they are drawn, and an
 * encoder on the card can fail when another program has filled its memory. Meltor makes the clip that it keeps from this file.
 */
function codec({ output, video }: RenderContext): string[] {
  // The threads limit the memory for 4K frames.
  if (output.alpha) return ["-vf", "setparams=color_primaries=bt709:color_trc=bt709", "-c:v", "png", "-pred", "sub", "-compression_level", "1", "-threads", "16", "-color_primaries", "bt709", "-color_trc", "bt709"];
  // In an SDR video Meltor would keep a Rec.709 file as it is. It converts one that doesn't name its YUV matrix, and reads that as BT.601.
  const hlg = video.color === "hlg", [matrix, tags] = hlg ? ["bt709", ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]] : ["smpte170m", ["-colorspace", "unknown"]];
  return ["-vf", `scale=out_color_matrix=${matrix}:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv444p10le${hlg ? "" : ",setparams=colorspace=unknown"}`,
    "-c:v", "ffv1", "-level", "3", "-g", "1", "-slices", "24", "-coder", "rice", "-context", "0", "-threads", "16", ...tags, "-f", "matroska"];
}
