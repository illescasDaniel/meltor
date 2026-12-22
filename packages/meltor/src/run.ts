/** What the `meltor` command does with a video file: plan, render the clips, write the .mlt, render it, check it. */
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { RenderContext } from "./clip.ts";
import { Clips, type Job } from "./clips.ts";
import { type Engine, findEngine } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import { gpuLock, type Lock } from "./lock.ts";
import { stillClip } from "./media.ts";
import { must } from "./process.ts";
import type { Project } from "./project.ts";
import { pymlt } from "./pymlt.ts";
import { short, toFrames } from "./time.ts";
import { type Still, Timeline, UnknownLength } from "./timeline.ts";
import { isVideoFile, type Video } from "./video.ts";

export interface RunOptions {
  out?: string;
  /** Folder for clips, logs and the .mlt. Default: .meltor next to the video file. */
  work?: string;
  engine?: string;
  browser?: string;
  /** Render these clips again (names), or all of them. */
  force?: readonly string[] | true;
  overwrite?: boolean;
  /** Options for the final render. */
  render?: { youtube?: boolean; args?: readonly string[] };
  log?(line: string): void;
}

export async function loadVideo(file: string): Promise<Video> {
  const path = resolve(file);
  if (!existsSync(path)) throw new MeltorError(`${path} does not exist`);
  if (/\.[jt]sx$/.test(path)) throw new MeltorError(`${basename(path)}: Node can't run ${extname(path)} files. Write the video in a .ts file and pass scenes as paths: remotion("./scene.tsx")`);
  let module: { default?: unknown };
  try { module = await import(pathToFileURL(path).href) as typeof module; } catch (e) {
    if (e instanceof MeltorError) throw e;
    throw new MeltorError(`${path} could not be loaded: ${e instanceof Error ? (e.stack ?? e.message).split("\n").slice(0, 6).join("\n") : String(e)}`);
  }
  if (!isVideoFile(module.default)) throw new MeltorError(`${path} must export a video by default: export default video({ size: "4k" }, (v) => { ... })`);
  return module.default.load();
}

export class Run {
  readonly file: string;
  readonly name: string;
  readonly work: string;
  readonly engine: Engine;
  readonly #o: RunOptions;
  readonly log: (line: string) => void;
  #lock: Promise<Lock> | undefined;

  constructor(file: string, options: RunOptions = {}) {
    this.file = resolve(file);
    this.name = basename(this.file).replace(/\.\w+$/, "");
    this.#o = options;
    this.log = options.log ?? console.log;
    this.engine = findEngine(options.engine);
    this.work = resolve(options.work ?? join(dirname(this.file), ".meltor"));
  }

  #gpu = (): Promise<Lock> => (this.#lock ??= gpuLock(this.log));
  async #free(): Promise<void> { const l = this.#lock; this.#lock = undefined; if (l) await (await l).release(); }

  async #open(): Promise<{ timeline: Timeline; clips: Clips; jobs: Job[] }> {
    const video = await loadVideo(this.file), { width, height, fps, color } = video.format;
    await mkdir(this.work, { recursive: true });
    if (!existsSync(join(this.work, ".gitignore"))) await writeFile(join(this.work, ".gitignore"), "*\n");
    this.log(`${basename(this.file)}: ${width}x${height}, ${short(fps[0] / fps[1])} fps, ${color.toUpperCase()}`);
    const clips = new Clips({ engine: this.engine, dir: dirname(this.file), work: this.work, video: video.format, log: this.log, ...(this.#o.browser ? { browser: this.#o.browser } : {}) });
    const timeline = new Timeline(video, dirname(this.file), this.engine, clips);
    await timeline.open();
    const jobs = [...timeline.jobs.values()];
    const names = this.#o.force;
    if (Array.isArray(names)) for (const n of names) if (!jobs.some((j) => j.clip.name === n)) throw new MeltorError(`--force ${n}: no such clip. Clips: ${[...new Set(jobs.map((j) => j.clip.name))].join(", ") || "none"}`);
    return { timeline, clips, jobs };
  }

  #forced = (name: string): boolean => this.#o.force === true || !!this.#o.force?.includes(name);

  async #write(project: Project, to: string): Promise<string> {
    await mkdir(dirname(to), { recursive: true });
    await writeFile(`${to}.tmp`, project.toXml());
    await rename(`${to}.tmp`, to);
    return to;
  }

  async #validate(mlt: string): Promise<void> {
    const lines: string[] = [];
    if (await pymlt(this.engine, ["validate", mlt], (l) => lines.push(l))) throw new MeltorError(`the project has errors:\n${lines.filter((l) => l.startsWith("ERROR")).map((l) => `  ${l}`).join("\n")}`);
    for (const l of lines) if (l.startsWith("WARN")) this.log(l);
  }

  /** List what would run and check everything that can be checked without a render. */
  async check(): Promise<{ render: string[] }> {
    const { timeline, clips, jobs } = await this.#open(), render: string[] = [];
    for (const j of jobs) {
      const again = !j.done || this.#forced(j.clip.name);
      if (again) render.push(j.clip.name);
      const o = await clips.describe(j), frames = j.done?.frames ?? o.frames;
      this.log(`  clip "${j.clip.name}" (${j.clip.plugin}, ${j.clip.file}): ${again ? `render, ${j.why || "forced"}` : "current"}; ${o.width}x${o.height}, ${frames ? `${frames} frames` : "length known after its render"}${o.alpha ? ", transparent" : ""}`);
    }
    try {
      const project = await timeline.build({ lock: this.#gpu, dry: true });
      const mlt = await this.#write(project, join(this.work, `${this.name}.check.mlt`));
      await this.#validate(mlt);
      await rm(mlt);
      this.log(`timeline: ${project.length} frames, ${short(project.toSeconds(project.length))} s, ${project.tracks.length} tracks; no errors`);
    } catch (e) {
      if (!(e instanceof UnknownLength)) throw e;
      this.log(`timeline not checked: ${e.message}`);
    }
    this.log(render.length ? `to render: ${render.join(", ")}` : "every clip is current");
    return { render };
  }

  /** Render the clips that need it and write the project. Returns its path. */
  async project(to = join(this.work, `${this.name}.mlt`)): Promise<{ mlt: string; project: Project }> {
    try {
      const { timeline, clips, jobs } = await this.#open();
      const current = jobs.filter((j) => j.done && !this.#forced(j.clip.name));
      if (jobs.length) this.log(`${current.length} of ${jobs.length} clips are current`);
      await clips.render(jobs, this.#gpu, (c) => this.#forced(c.name));
      const project = await timeline.build({ lock: this.#gpu });
      await clips.tidy(jobs);
      const mlt = await this.#write(project, to);
      await this.#validate(mlt);
      this.log(`project: ${relative(process.cwd(), mlt)} (${project.length} frames, ${short(project.toSeconds(project.length))} s; it opens in Shotcut)`);
      return { mlt, project };
    } finally { await this.#free(); }
  }

  /** The whole thing: clips, project, final render, checks. */
  async render(): Promise<string> {
    const youtube = this.#o.render?.youtube, out = resolve(this.#o.out ?? join(dirname(this.file), `${this.name}${youtube ? ".mkv" : ".mp4"}`));
    if (existsSync(out) && !this.#o.overwrite) throw new MeltorError(`${out} exists. Use --overwrite to replace it, or --out for another name`);
    const { mlt } = await this.project(), ext = extname(out), part = join(dirname(out), `.${basename(out, ext)}.part${ext}`);
    try {
      await this.#gpu();
      await rm(part, { force: true });
      const args = ["render", mlt, part, "--work", join(this.work, "render", this.name), ...(youtube ? ["--youtube"] : []), ...(this.#o.render?.args ?? [])];
      if (await pymlt(this.engine, args, this.log)) throw new MeltorError("the final render failed (see the lines above)");
      await rename(part, out);
    } finally { await this.#free(); }
    this.log(`done: ${out}`);
    return out;
  }

  /** PNGs of the finished picture at some seconds. Clips that are not rendered give one frame instead of a full render. */
  async stills(seconds: readonly number[]): Promise<string[]> {
    const { timeline, clips, jobs } = await this.#open(), { fps, color } = timeline.video.format;
    const dir = join(this.work, "stills"), files: string[] = [];
    await mkdir(dir, { recursive: true });
    for (const j of jobs) if (!j.done && !j.clip.still) this.log(`  clip "${j.clip.name}" can't give single frames: it is missing from the stills until it is rendered (${j.why})`);
    try {
      for (const s of seconds) {
        const frame = toFrames(s, fps), made: string[] = [];
        const picture: Still["picture"] = async (job, output, k) => {
          if (!job.clip.still) return undefined;
          const png = join(dir, `.${job.clip.name}-${job.key}-${k}.png`), file = png.replace(/png$/, output.alpha ? "mov" : "mp4");
          await job.clip.still((k * fps[1]) / fps[0], png, clips.renderContext(job, output as RenderContext["output"]));
          await this.#gpu();
          await stillClip(this.engine, png, file, output, timeline.video.format);
          made.push(png, file);
          return file;
        };
        const project = await timeline.build({ lock: this.#gpu, dry: true, still: { frame, picture } });
        if (frame >= project.length) throw new MeltorError(`--stills ${s}: the video ends at ${short(project.toSeconds(project.length))} s`);
        const id = `${this.name}-${short(s)}`, mlt = await this.#write(project, join(dir, `.${id}.mlt`)), video = join(dir, `.${id}.mp4`), png = join(dir, `${id}.png`);
        await this.#gpu();
        await rm(video, { force: true });
        const lines: string[] = [];
        if (await pymlt(this.engine, ["render", mlt, video, "--work", join(dir, `.${id}.work`), "--frames", `${frame}:${frame}`, "--jobs", "1", "--lufs", "nan"], (l) => lines.push(l)) && !existsSync(video))
          throw new MeltorError(`the still at ${s} s failed:\n${lines.join("\n")}`);
        const tone = color === "hlg" ? `${toneMap("arib-std-b67")},` : "";
        await must(`the still at ${s} s`, this.engine.ffmpeg, ["-v", "error", "-y", "-i", video, "-frames:v", "1", "-vf", `${tone}scale='min(1920,iw)':-2`, png]);
        for (const f of [...made, mlt, video, join(dir, `.${id}.work`)]) await rm(f, { recursive: true, force: true });
        this.log(`${short(s)} s: ${png}`);
        files.push(png);
      }
    } catch (e) { throw e instanceof UnknownLength ? new MeltorError(`${message(e)}. Render it first, or give it a duration`) : e; } finally { await this.#free(); }
    return files;
  }
}

/** HDR to an SDR picture for looking at it on a normal screen. */
export const toneMap = (transfer: string): string => `setparams=color_primaries=bt2020:color_trc=${transfer}:colorspace=bt2020nc:range=tv,` +
  "zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=hable,zscale=t=bt709:m=bt709:r=tv,format=yuv420p";
