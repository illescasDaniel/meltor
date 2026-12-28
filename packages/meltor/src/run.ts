/** What the `meltor` command does with a video file: plan, render the clips, write the .mlt, render it, check it. */
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isClip, isSoundClip, type RenderContext, type SoundClip, soundId } from "./clip.ts";
import { Clips, type Job, type SoundJob, type Unused } from "./clips.ts";
import { type Engine, findEngine } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import { gpuLock, type Lock } from "./lock.ts";
import { stillClip } from "./media.ts";
import { keptPieces } from "./pieces.ts";
import { capSelf, defaultMemoryMax } from "./melt.ts";
import { must } from "./process.ts";
import type { Project } from "./project.ts";
import { planRender, readProject, render, type RenderSettings } from "./render.ts";
import { checkReplacement, measureSound, replaceSound, type SoundReport } from "./sound.ts";
import { roundEven, short, toFrames } from "./time.ts";
import { type Still, Timeline, UnknownLength } from "./timeline.ts";
import { validate } from "./validate.ts";
import { svgTextWarnings } from "./svg-text.ts";
import { finish, toneMap } from "./verify.ts";
import { isVideoFile, type Video, type VideoFile } from "./video.ts";
import { readLut } from "./hdr10.ts";
import { type Element, parseXml } from "./xml.ts";

export interface RunOptions {
  out?: string;
  /** Folder for clips, logs and the .mlt. Default: .meltor next to the video file. */
  work?: string;
  engine?: string;
  browser?: string;
  /** Scenes drawn at the same time. Default: 2, or 1 when the memory that is free is not enough. */
  scenes?: number | undefined;
  /** Put this process and everything it starts under the memory cap while scenes are drawn (the command does). */
  capMemory?: boolean;
  /** Render these clips again (names), or all of them. */
  force?: readonly string[] | true;
  overwrite?: boolean;
  /** Options for the final render. */
  render?: RenderSettings;
  /** Render only this part of the video, in seconds. */
  range?: readonly [from: number, to: number];
  /** After a render, look through the picture for black, still and flashing parts. Default true. */
  look?: boolean;
  log?(line: string): void;
}

/** Runs a video file and returns what it describes. */
export const loadVideo = async (file: string): Promise<Video> => (await importVideo(file)).load();

async function importVideo(file: string): Promise<VideoFile> {
  const path = resolve(file);
  if (!existsSync(path)) throw new MeltorError(`${path} does not exist`);
  if (/\.[jt]sx$/.test(path)) throw new MeltorError(`${basename(path)}: Node can't run ${extname(path)} files. Write the video in a .ts file and pass scenes as paths: remotion("./scene.tsx")`);
  let module: { default?: unknown };
  try { module = await import(pathToFileURL(path).href) as typeof module; } catch (e) {
    if (e instanceof MeltorError) throw e;
    throw new MeltorError(`${path} could not be loaded: ${e instanceof Error ? (e.stack ?? e.message).split("\n").slice(0, 6).join("\n") : String(e)}`);
  }
  if (!isVideoFile(module.default)) throw new MeltorError(`${path} must export a video by default: export default video({ size: "4k" }, (v) => { ... })`);
  return module.default;
}

/** All clips of a video that are only sound, also those that other clips are made from. */
function soundClips(video: Video): SoundClip[] {
  const sources = video.tracks.flatMap((t) => [...t.items.map((p) => p.source), ...(t.voice?.cuts.map((c) => c.path) ?? [])]);
  return [...video.timed, ...sources.flatMap((s) => (isClip(s) ? s.sounds ?? [] : s)).filter(isSoundClip)];
}

type Log = (line: string) => void;

/** Stops on errors in a project; shows its warnings. */
export async function checkProject(engine: Engine, mlt: string, log: Log): Promise<void> {
  const { errors, warnings } = await validate(mlt, engine);
  for (const w of warnings) log(`warning: ${w}`);
  if (errors.length) throw new MeltorError(`${basename(mlt)} has errors:\n${errors.map((e) => `  ${e}`).join("\n")}`);
}

/** The settings with a range in seconds as frames of the project. */
export async function withRange(mlt: string, settings: RenderSettings, range: RunOptions["range"]): Promise<RenderSettings> {
  if (!range) return settings;
  const { frames, fps } = (await readProject(mlt)).info;
  return { ...settings, frames: [roundEven(range[0] * fps), Math.min(frames, roundEven(range[1] * fps)) - 1] };
}

/** Render a checked project and check the result. The file gets its name only when it is finished and right. */
export async function renderProject(engine: Engine, mlt: string, out: string, work: string, settings: RenderSettings, range: RunOptions["range"], log: Log, look = true): Promise<void> {
  const ranged = await withRange(mlt, settings, range);
  await finish(engine, out, async (part) => {
    const done = await render(engine, mlt, part, ranged, work, log);
    return { transfer: done.pq ? "pq" : done.info.hlg ? "hlg" : "sdr", frames: done.total, lut: !!done.lut, metadata: !!done.metadata, limit: done.peak, look };
  }, log);
}

/** The file for the picture of `old` with new sound. Its default name ends like the old one's. */
export async function replacementFile(input: string, old: string, o: Pick<RunOptions, "out" | "overwrite">): Promise<string> {
  const out = resolve(o.out ?? join(dirname(input), basename(input).replace(/\.\w+$/, "") + extname(old)));
  await checkReplacement(old, out);
  return outputFile(input, { ...o, out });
}

/** The output file; an error if it is there already. */
export function outputFile(input: string, o: Pick<RunOptions, "out" | "overwrite" | "render">): string {
  const lut = o.render?.sdrLut, out = resolve(o.out ?? join(dirname(input), `${basename(input).replace(/\.\w+$/, "")}${lut && lut !== "none" ? ".mkv" : ".mp4"}`));
  if (existsSync(out) && !o.overwrite) throw new MeltorError(`${out} exists. Use --overwrite to replace it, or --out for another name`);
  return out;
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

  /**
   * `make`: clips that are only sound are made now, because the length of the others and their place can depend on them.
   * `prepare`: clips with a picture may first make files they need, such as the words of a recording.
   */
  async #open(make = false, before?: (video: Video) => void, prepare = make): Promise<{ timeline: Timeline; clips: Clips; jobs: Job[] }> {
    const file = await importVideo(this.file);
    let video = await file.load();
    before?.(video);
    const { width, height, fps, color } = video.format;
    await mkdir(this.work, { recursive: true });
    if (!existsSync(join(this.work, ".gitignore"))) await writeFile(join(this.work, ".gitignore"), "*\n");
    this.log(`${basename(this.file)}: ${width}x${height}, ${short(fps[0] / fps[1])} fps, ${color.toUpperCase()}`);
    const clips = new Clips({ engine: this.engine, dir: dirname(this.file), work: this.work, video: video.format, log: this.log, scenes: this.#o.scenes, memoryMax: this.#o.render?.memoryMax, ...(this.#o.browser ? { browser: this.#o.browser } : {}) });
    video = await this.#sounds(file, video, clips, make);
    const timeline = new Timeline(video, dirname(this.file), this.engine, clips);
    await timeline.open(prepare ? this.#gpu : undefined);
    const jobs = [...timeline.jobs.values()];
    const names = this.#o.force;
    const known = new Set([...jobs, ...clips.sounds.values()].map((j) => j.clip.name));
    if (Array.isArray(names)) for (const n of names) if (!known.has(n)) throw new MeltorError(`--force ${n}: no such clip. Clips: ${[...known].join(", ") || "none"}`);
    return { timeline, clips, jobs };
  }

  /** Finds the finished sounds, or makes them, and builds the video again with their times if it asks for them. */
  async #sounds(file: VideoFile, first: Video, clips: Clips, make: boolean): Promise<Video> {
    let video = first;
    for (let round = 1; ; round++) {
      const jobs: SoundJob[] = [];
      for (const c of soundClips(video)) if (!clips.sounds.has(soundId(c))) jobs.push(await clips.planSound(c));
      const todo = make ? jobs.filter((j) => !j.done || this.#forced(j.clip.name)) : [];
      if (todo.length) await clips.makeSounds(todo, this.#gpu);
      if (!jobs.some((j) => j.done) || !video.timed.size) return video;
      if (round === 10) throw new MeltorError(`${basename(this.file)} asks for other sound clips each time it runs. Make them the same way every time`);
      video = await file.load((c) => clips.sounds.get(soundId(c))?.done?.timing);
    }
  }

  #forced = (name: string): boolean => this.#o.force === true || !!this.#o.force?.includes(name);

  async #write(project: Project, to: string): Promise<string> {
    await mkdir(dirname(to), { recursive: true });
    await writeFile(`${to}.tmp`, project.toXml());
    await rename(`${to}.tmp`, to);
    return to;
  }

  async #validate(mlt: string): Promise<void> {
    await checkProject(this.engine, mlt, this.log);
  }

  /** List what would run and check everything that can be checked without a render. */
  async check(): Promise<{ render: string[] }> {
    const { timeline, clips, jobs } = await this.#open(), render: string[] = [];
    for (const j of clips.sounds.values()) {
      const again = !j.done || this.#forced(j.clip.name);
      if (again) render.push(j.clip.name);
      this.log(`  sound "${j.clip.name}" (${j.clip.plugin}, ${j.clip.file}): ${again ? `make, ${j.why || "forced"}` : "current"}; ${j.done ? "" : "about "}${(j.done?.timing ?? j.clip.estimate).duration.toFixed(1)} s`);
    }
    const guessed = [...clips.sounds.values()].filter((j) => !j.done).length;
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
      (await svgTextWarnings((await readProject(mlt)).root, this.work)).forEach((w) => this.log(w));
      await rm(mlt);
      this.log(`timeline: ${project.length} frames, ${short(project.toSeconds(project.length))} s, ${project.tracks.length} tracks; no errors${guessed ? `. ${guessed} sound${guessed === 1 ? " is" : "s are"} not made yet, so times are a guess` : ""}`);
    } catch (e) {
      if (!(e instanceof UnknownLength)) throw e;
      this.log(`timeline not checked: ${e.message}`);
    }
    this.log(render.length ? `to render: ${render.join(", ")}` : "every clip is current");
    return { render };
  }

  /** List the clips in the work folder that this video doesn't use, such as older versions of its scenes, and delete them if asked. */
  async clean(remove = false): Promise<Unused[]> {
    try {
      if (remove) await this.#gpu(); // so that no other run is writing clips
      const { timeline, clips, jobs } = await this.#open();
      try { await timeline.build({ lock: this.#gpu, dry: true }); } catch (e) {
        throw e instanceof UnknownLength ? new MeltorError(`${message(e)}. Render it first: until then Meltor can't tell what the video uses`) : e;
      }
      const unused = await clips.unused(jobs), size = (n: number) => (n < 1e8 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(1)} GB`);
      for (const u of unused) {
        if (remove) for (const f of u.files) await rm(f, { force: true });
        this.log(`  ${size(u.bytes).padStart(9)}  ${u.name}, last used ${new Date(u.used).toLocaleString("sv").slice(0, 16)}`);
      }
      const what = `${unused.length} unused clip${unused.length === 1 ? "" : "s"}, ${size(unused.reduce((n, u) => n + u.bytes, 0))}`, waiting = [...jobs, ...clips.sounds.values()].filter((j) => !j.done).map((j) => j.clip.name);
      if (!unused.length) this.log("no unused clips");
      else if (remove) this.log(`deleted ${what}`);
      else this.log(`${what}, in ${join(this.work, "clips")}. Delete them with --clean --delete, unless another video file or a saved .mlt uses them`);
      const kept = await keptPieces(join(this.work, "render"));
      if (remove) for (const k of kept) await rm(k.path, { force: true });
      if (kept.length) this.log(`${remove ? "deleted" : "besides"} ${size(kept.reduce((n, k) => n + k.bytes, 0))} of finished pieces of the picture${remove ? "" : ", which make the next render shorter; --clean --delete deletes them too"}`);
      if (waiting.length) this.log(`not rendered as they are now, so the newest older version stays: ${waiting.join(", ")}`);
      return unused;
    } finally { await this.#free(); }
  }

  /** Render the clips that need it and write the project. Returns its path. */
  async project(to = join(this.work, `${this.name}.mlt`), before?: (video: Video) => void): Promise<{ mlt: string; project: Project }> {
    try {
      const { timeline, clips, jobs } = await this.#open(true, before);
      const current = jobs.filter((j) => j.done && !this.#forced(j.clip.name));
      if (jobs.length) this.log(`${current.length} of ${jobs.length} clips are current`);
      const draws = jobs.some((j) => j.clip.gpu && !current.includes(j));
      const uncap = this.#o.capMemory && draws ? await capSelf(this.#o.render?.memoryMax ?? defaultMemoryMax()) : undefined;
      try { await clips.render(jobs, this.#gpu, (c) => this.#forced(c.name)); } finally { await uncap?.().catch(() => {}); }
      const project = await timeline.build({ lock: this.#gpu, listen: true });
      await clips.tidy(jobs);
      const mlt = await this.#write(project, to);
      await this.#validate(mlt);
      this.log(`project: ${relative(process.cwd(), mlt)} (${project.length} frames, ${short(project.toSeconds(project.length))} s; it opens in Shotcut)`);
      return { mlt, project };
    } finally { await this.#free(); }
  }

  /** The whole thing: clips, project, final render, checks. */
  async render(): Promise<string> {
    const settings = this.#o.render ?? {}, out = outputFile(this.file, this.#o);
    // Mistakes in the settings show before the clips are rendered, not after.
    if (settings.sdrLut && settings.sdrLut !== "none") await readLut(settings.sdrLut);
    const { mlt } = await this.project(undefined, (v) => { planRender(settings, out, v.format.color === "hlg"); });
    try {
      await this.#gpu();
      await renderProject(this.engine, mlt, out, join(this.work, "render", this.name), settings, this.#o.range, this.log, this.#o.look);
    } finally { await this.#free(); }
    this.log(`done: ${out}`);
    return out;
  }

  /**
   * The project for its sound only. Plugin clips with a picture have no sound, so they are not rendered, and media files that are not
   * converted for the picture yet are read as they are.
   */
  async #forSound<T>(use: (mlt: string, settings: RenderSettings, picture: () => Promise<Element>) => Promise<T>): Promise<T> {
    let timeline: Timeline, project: Project;
    try { ({ timeline } = await this.#open(true, undefined, false)); } finally { await this.#free(); }
    try { project = await timeline.build({ lock: this.#gpu, dry: true, listen: true }); } catch (e) {
      throw e instanceof UnknownLength ? new MeltorError(`${message(e)}. Until then the sound after it has no place: render it first, or give it a duration`) : e;
    }
    const mlt = await this.#write(project, join(this.work, `${this.name}.sound.mlt`));
    try {
      await this.#validate(mlt);
      return await use(mlt, await withRange(mlt, this.#o.render ?? {}, this.#o.range), async () => parseXml((await timeline.build({ lock: this.#gpu, dry: "names" })).toXml()));
    } finally { await rm(mlt, { force: true }); }
  }

  /** Mix only the sound and measure it. Renders no picture and no clip. */
  sound(): Promise<SoundReport> {
    return this.#forSound((mlt, settings) => measureSound(this.engine, mlt, settings, this.work));
  }

  /** Write the picture of `old`, a finished render of this video, with the sound the video has now. Returns the new file. */
  async replaceSound(old: string): Promise<string> {
    const from = resolve(old), out = await replacementFile(this.file, from, this.#o);
    await this.#forSound(async (mlt, settings, picture) => replaceSound(this.engine, mlt, from, out, settings, this.work, this.log, await picture()));
    this.log(`done: ${out}`);
    return out;
  }

  /** PNGs of the finished picture at some seconds. Clips that are not rendered give one frame instead of a full render. */
  async stills(seconds: readonly number[]): Promise<string[]> {
    const { timeline, clips, jobs } = await this.#open(true).catch(async (e: unknown) => { await this.#free(); throw e; }), { fps, color } = timeline.video.format;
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
        await checkProject(this.engine, mlt, (l) => lines.push(l));
        await render(this.engine, mlt, video, { frames: [frame, frame], jobs: 1, lufs: null }, join(dir, `.${id}.work`), (l) => { lines.push(l); if (l.startsWith("warning:")) this.log(l); })
          .catch((e: unknown) => { throw new MeltorError(`the still at ${s} s failed: ${message(e)}\n${lines.join("\n")}`); });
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
