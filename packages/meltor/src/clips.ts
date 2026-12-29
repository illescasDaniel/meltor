/**
 * Renders the clips that plugins make, and only the ones that need it.
 *
 * A finished clip is stored under a name that contains the hash of everything it was made from: its input files, the
 * plugin's recipe and options, the video's format and RECIPE. A change gives another name, so an outdated clip can't be used
 * by accident, and going back to an earlier version finds its clip again. Next to each clip, a small record says how it
 * ended; without one (an interrupted render) the clip counts as missing.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { type Clip, type ClipOutput, type ClipSource, type PlanContext, type RenderContext, type SoundClip, soundId, type SoundTiming, toJson, type VideoFormat, type Word } from "./clip.ts";
import { type Engine, findBrowser } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import type { Lock } from "./lock.ts";
import { type Conversion, blackBlocks, convert, countFrames, fits, hold, probe, videoSize } from "./media.ts";
import { autoScenes, defaultMemoryMax, roomForScene } from "./melt.ts";
import { isStopping, Turns } from "./process.ts";
import { drawSvg } from "./svg-text.ts";
import { type Rate, rate, rateAt, short, toSeconds } from "./time.ts";

/** Raise it when Meltor changes how finished clips look (codec, colour): every clip is then rendered again. */
const RECIPE = 3;
/** The same for clips of HLG videos: since 4, the transparent ones have their right colours. */
const HLG_RECIPE = 4;
/** The same for clips that are only sound. */
const SOUND_RECIPE = 1;
const KEEP_DAYS = 14;
/** How Meltor names its files: the name of the clip and its key, then what they are. The groups after the first are for files that are being made. */
const FILE = /^(.+-[0-9a-f]{16}(?:-\d+)?)(?:(\.(?:raw|part))?\.(?:mp4|mov|wav)|\.json(\.tmp)?)$/;
/** Left out of folders that are listed as inputs. */
const SKIP = new Set(["node_modules", ".git", ".meltor"]);

type Inputs = Record<string, string>;
interface Record_ {
  state: "ok" | "black";
  name: string;
  inputs: Inputs;
  output: ClipOutput;
  frames: number;
  size: number;
  black?: [number, number][];
}

interface SoundRecord extends Pick<Record_, "name" | "inputs" | "size"> { state: "ok"; timing: SoundTiming }

/** A clip that is only sound: `file` is there once `done` is set. */
export interface SoundJob { clip: SoundClip; key: string; inputs: Inputs; file: string; done?: SoundRecord; why: string }

/** One clip of the timeline: what it needs, and the finished file once there is one. */
export interface Job {
  clip: Clip;
  frames: number | undefined;
  key: string;
  /** The clip took its length from the timeline, so another length is another clip. */
  byLength?: boolean;
  output?: RenderContext["output"];
  inputs: Inputs;
  file: string;
  /** Set when the finished clip is there. */
  done?: Record_;
  /** It was rendered, but the black-block check stopped it. */
  black?: boolean;
  why: string;
}

/** Make nothing. "names": converted files count as made, to know what the picture is made from. */
export type Dry = boolean | "names";

export interface ClipsOptions {
  engine: Engine;
  dir: string;
  work: string;
  video: VideoFormat;
  browser?: string;
  /** Scenes drawn at the same time. Default: as many as fit in the memory. */
  scenes?: number | undefined;
  memoryMax?: string | undefined;
  /** For PlanContext. */
  stallSeconds?: number | undefined;
  log(line: string): void;
}

export interface Unused {
  name: string;
  files: string[];
  bytes: number;
  /** When it was last used or written, in ms. */
  used: number;
}

export class Clips {
  readonly #o: ClipsOptions;
  readonly #dir: string;
  #hashes: Record<string, [stamp: string, hash: string]> | undefined;
  #saves = 0;
  /** The clips that are only sound, by soundId. */
  readonly sounds = new Map<string, SoundJob>();
  /** Converted media files that were asked for, without their extension. */
  readonly #media = new Set<string>();
  /** SVG files that are drawn already. */
  readonly #svgs = new Map<string, string>();
  /** One conversion at a time: each holds gigabytes of frames. */
  readonly #converting = new Turns(1);

  constructor(options: ClipsOptions) {
    this.#o = options;
    this.#dir = join(options.work, "clips");
  }

  /** `asked` is called when the clip looks at `frames`: only then does the length on the timeline decide its picture. */
  context(clip: ClipSource, frames?: number, asked = () => {}): PlanContext {
    const { dir, video, engine, browser, log, work, stallSeconds } = this.#o, said = new Set<string>();
    return {
      dir, video, engine, resolve: (p) => resolve(dir, p), browser: () => findBrowser(browser), cache: join(work, "cache"), ...(stallSeconds === undefined ? {} : { stallSeconds }),
      sound: (c) => { const { done, file } = this.sounds.get(soundId(c)) ?? {}; return done ? { ...done.timing, file: file! } : c.estimate; },
      log: (l) => { if (!said.has(l)) log(`  ${clip.name}: ${l}`); said.add(l); }, // every tab prints the same warnings
      get frames() { asked(); return frames; },
    };
  }

  async prepare(clip: Clip, frames: number | undefined, lock: () => Promise<Lock>): Promise<void> {
    if (clip.prepare) await named(clip, () => clip.prepare!(this.context(clip, frames), async () => { await lock(); }));
  }

  /** Hash the clip's inputs and look for a finished file. */
  async plan(clip: Clip, frames?: number): Promise<Job> {
    checkFile(clip);
    const { video, dir } = this.#o, ctx = this.context(clip, frames);
    const files = await named(clip, () => clip.inputs(ctx)), inputs = await this.#hashAll(clip, files.map((f) => resolve(dir, f)));
    const key = sha(toJson(clip, [video.color === "hlg" ? HLG_RECIPE : RECIPE, clip.recipe ?? clip.plugin, clip.options ?? null, video, Object.entries(inputs).sort()])).slice(0, 16);
    const job: Job = { clip, frames, key, inputs, file: "", why: "" };
    let done: Record_ | undefined;
    for (const byLength of [false, true]) {
      done = await readRecord(`${this.#base({ ...job, byLength })}.json`);
      if (done) { job.byLength = byLength; break; }
    }
    if (done) {
      job.file = this.#base(job) + extension(done.output);
      const size = await stat(job.file).then((s) => s.size, () => -1);
      if (size !== done.size) job.why = size < 0 ? "its rendered file is gone" : "its rendered file is not the one Meltor wrote";
      else if (!(await this.#hasSize(job.file, done.output))) job.why = "its rendered file has another size than its scene";
      else if (done.state === "black" && !clip.allowBlack) [job.why, job.black] = [`it had black blocks at ${seconds(done.black!)}`, true];
      else job.done = done;
    } else job.why = await this.#reason(clip, inputs);
    return job;
  }

  /** Like plan(), for a clip that is only sound. It doesn't depend on the video's format. */
  async planSound(clip: SoundClip): Promise<SoundJob> {
    checkFile(clip);
    const { dir } = this.#o, ctx = this.context(clip), files = await named(clip, () => clip.inputs(ctx)), inputs = await this.#hashAll(clip, files.map((f) => resolve(dir, f)));
    const key = sha(toJson(clip, ["sound", SOUND_RECIPE, clip.recipe ?? clip.plugin, clip.options ?? null, Object.entries(inputs).sort()])).slice(0, 16);
    const job: SoundJob = { clip, key, inputs, file: "", why: "" }, base = this.#base(job), done = await readRecord<SoundRecord>(`${base}.json`);
    job.file = `${base}.wav`;
    if (done && (await stat(job.file).then((s) => s.size, () => -1)) === done.size) job.done = done;
    else job.why = done ? "its file is gone or not the one Meltor wrote" : await this.#reason(clip, inputs);
    this.sounds.set(soundId(clip), job);
    return job;
  }

  /** Make these sounds, all of one maker in one call. */
  async makeSounds(jobs: readonly SoundJob[], lock: () => Promise<Lock>): Promise<void> {
    await mkdir(this.#dir, { recursive: true });
    for (const [maker, all] of Map.groupBy(new Map(jobs.map((j) => [j.file, j])).values(), (j) => j.clip.maker)) {
      const { clip } = all[0]!, made = new Set<SoundJob>(), about = all.length === 1 ? clip : { ...clip, name: clip.plugin };
      if (all.some((j) => j.clip.gpu)) await lock();
      this.#o.log(`making ${all.length === 1 ? `the sound "${clip.name}" (${all[0]!.why || "forced"})` : `${all.length} sounds: ${all.map((j) => j.clip.name).join(", ")}`}`);
      const parts = all.map((job) => {
        const out = job.file.replace(/wav$/, "part.wav");
        return { clip: job.clip, out, done: async (words?: readonly Word[]) => { await this.#keepSound(job, out, words); made.add(job); } };
      });
      await named(about, () => maker.make(parts, this.context(about)));
      const missing = all.find((j) => !made.has(j));
      if (missing) throw new MeltorError(`clip "${missing.clip.name}" (${missing.clip.file}): the plugin did not make it`);
    }
  }

  async #keepSound(job: SoundJob, out: string, words?: readonly Word[]): Promise<void> {
    const { duration, audio } = await probe(this.#o.engine, out), record = job.file.replace(/wav$/, "json");
    if (!audio || !(duration > 0)) throw new MeltorError(`clip "${job.clip.name}" (${job.clip.file}): the plugin wrote no sound`);
    await rm(record, { force: true });
    await rename(out, job.file);
    job.done = { state: "ok", name: job.clip.name, inputs: job.inputs, size: (await stat(job.file)).size, timing: { duration, ...(words ? { words } : {}) } };
    await writeFile(`${record}.tmp`, JSON.stringify(job.done, null, 1));
    await rename(`${record}.tmp`, record);
  }

  #base({ clip, key, frames, byLength }: Pick<Job, "key" | "byLength"> & { clip: ClipSource; frames?: number | undefined }): string {
    return join(this.#dir, `${fileName(clip.name)}-${key}${byLength ? `-${frames}` : ""}`);
  }

  async #newest(clip: ClipSource): Promise<{ record: Record_; file: string } | undefined> {
    let newest: { record: Record_; file: string } | undefined, at = 0;
    for (const n of (await readdir(this.#dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json"))) {
      const file = join(this.#dir, n), record = await readRecord(file), t = record?.name === clip.name ? (await stat(file)).mtimeMs : 0;
      if (record && t > at) [newest, at] = [{ record, file }, t];
    }
    return newest;
  }

  /** Why there is no finished file: compare with the newest one of the same name. */
  async #reason(clip: ClipSource, inputs: Inputs): Promise<string> {
    const newest = (await this.#newest(clip))?.record;
    if (!newest) return "not rendered yet";
    const old = newest.inputs, changed = [...new Set([...Object.keys(old), ...Object.keys(inputs)])].filter((f) => old[f] !== inputs[f]);
    if (!changed.length) return "its options or length, or the video's format changed";
    return `changed: ${changed.slice(0, 4).map((f) => relative(this.#o.dir, f) || f).join(", ")}${changed.length > 4 ? ` and ${changed.length - 4} more files` : ""}`;
  }

  /** The clip's size, length and colour, with the checks every plugin would need. */
  async describe(job: Job): Promise<RenderContext["output"]> {
    if (job.output) return job.output;
    if (job.done) return withRate(job.done.output, this.#o.video);
    const { clip } = job, ctx = this.#jobContext(job);
    const out = withRate(await named(clip, () => (typeof clip.output === "function" ? clip.output(ctx) : clip.output)), this.#o.video);
    for (const k of ["width", "height"] as const)
      if (!Number.isInteger(out[k]) || out[k] < 2 || out[k] % 2) throw new MeltorError(`clip "${clip.name}" (${clip.file}): ${k} ${out[k]} is not an even whole number`);
    if (out.frames !== undefined && !(Number.isInteger(out.frames) && out.frames > 0)) throw new MeltorError(`clip "${clip.name}" (${clip.file}): it has no length. Give a duration`);
    return job.output = out;
  }

  /** Where the finished clip is, or will be. */
  fileOf(job: Job, output: ClipOutput): string { return job.done ? job.file : this.#base(job) + extension(output); }

  #jobContext(job: Job): PlanContext { return this.context(job.clip, job.frames, () => { job.byLength = true; }); }
  /** What render() and still() get. */
  renderContext(job: Job, output: RenderContext["output"]): RenderContext { return Object.assign(this.#jobContext(job), { output }); }

  /** Render the clips that have no finished file. `lock` is taken before the first job for the graphics card. */
  async render(jobs: readonly Job[], lock: () => Promise<Lock>, force: (clip: Clip) => boolean = () => false): Promise<void> {
    let left = jobs.filter((j) => !j.done || force(j.clip));
    for (const j of left) if (j.black && !force(j.clip))
      throw new MeltorError(`clip "${j.clip.name}" (${j.clip.file}): ${j.why}. Look at ${j.file}. If the black is real picture, set allowBlack: true on the clip; if parts are missing, render it again with --force ${j.clip.name}`);
    const finished = new Map<string, Job>();
    // Mostly one round. A clip that looks at its length only while it renders needs another one for its other lengths.
    while (left.length) {
      await this.#sameLength(left);
      const todo = [...new Map(left.map((j) => [this.#base(j), j])).values()];
      await this.#renderRound(todo, lock);
      for (const j of todo) finished.set(this.#base(j), j);
      await this.#sameLength(left);
      left = left.filter((j) => {
        const same = finished.get(this.#base(j));
        if (same) [j.done, j.file] = [same.done!, same.file];
        return !same;
      });
    }
  }

  /** One scene can be on the timeline with several lengths. Ask if its picture depends on them: if not, all uses share one file. */
  async #sameLength(jobs: readonly Job[]): Promise<void> {
    for (const same of Map.groupBy(jobs, (j) => `${j.key} ${j.clip.name}`).values()) {
      if (same.every((j) => j.frames === same[0]!.frames)) continue;
      await this.describe(same[0]!);
      if (same.some((j) => j.byLength)) for (const j of same) j.byLength = true;
    }
  }

  async #renderRound(todo: readonly Job[], lock: () => Promise<Lock>): Promise<void> {
    // Clips that don't use the graphics card go first, one by one: a terminal recording runs in real time.
    await this.#renderAll(todo.filter((j) => !j.clip.gpu), 1, 1, lock);
    const scenes = todo.filter((j) => j.clip.gpu).toSorted((a, b) => Number(!!b.clip.parallel) - Number(!!a.clip.parallel)), most = scenes.filter((j) => j.clip.parallel).length < 2 ? 1 : this.#o.scenes || await autoScenes(this.#o.memoryMax ?? defaultMemoryMax());
    if (most > 1) this.#o.log(`drawing ${most} scenes at a time`);
    // One more than are drawn: while it waits for its turn, it converts and checks the scene it drew before, or reads the next one.
    await this.#renderAll(scenes, most, most + 1, lock);
  }

  /** `drawn` at a time, and `workers` in all: the others prepare, convert and check. After a failure the ones that are running still end, so their work is kept. */
  async #renderAll(jobs: readonly Job[], drawn: number, workers: number, lock: () => Promise<Lock>): Promise<void> {
    const todo = [...jobs], turns = new Turns(drawn, roomForScene), places = new Map<string, Turns>(), errors: MeltorError[] = [];
    let running = 0;
    /** Plugins keep files of a scene in a folder with its name, so two clips of one scene are not drawn at the same time. */
    const place = (name: string): Turns => { let t = places.get(name); if (!t) places.set(name, t = new Turns(1)); return t; };
    const drawing = new Set<string>(), scene = (j: Job) => basename(j.clip.file);
    const worker = async (): Promise<void> => {
      while (todo.length && !errors.length) {
        const [job] = todo.splice(Math.max(0, todo.findIndex((j) => !drawing.has(scene(j)))), 1) as [Job], name = scene(job);
        drawing.add(name);
        running++;
        try {
          const render = (alone: boolean) => this.#render(job, lock, (work) => place(name).take(() => turns.take(work, alone)).finally(() => { drawing.delete(name); }), (base, work) => place(base).take(work));
          await render(!job.clip.parallel).catch((e: unknown) => {
            if (drawn < 2 || running < 2 || errors.length || isStopping()) throw e;
            this.#o.log(`  ${job.clip.name} failed next to other scenes (${message(e).split("\n")[0]!.slice(0, 160)}); drawing it once more by itself`);
            return render(true);
          });
        } catch (e) {
          const about = `clip "${job.clip.name}" (${job.clip.file})`, said = message(e);
          errors.push(new MeltorError(said.startsWith(about) ? said : `${about} was not rendered: ${said}`, { cause: e }));
          if (running > 1 && errors.length === 1 && !isStopping()) this.#o.log(`  ${job.clip.name} failed; finishing the clips that were started`);
        } finally { running--; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, worker));
    if (errors.length) throw errors[0]!;
  }

  /** `draw` waits for a turn to draw; `alone` keeps two jobs from writing the same file. */
  async #render(job: Job, lock: () => Promise<Lock>, draw: (work: () => Promise<void>) => Promise<void>, alone: (base: string, work: () => Promise<void>) => Promise<void>): Promise<void> {
    await this.describe(job);
    await alone(this.#base(job), () => this.#renderAlone(job, lock, draw));
  }

  async #renderAlone(job: Job, lock: () => Promise<Lock>, draw: (work: () => Promise<void>) => Promise<void>): Promise<void> {
    const { clip } = job, { engine, video, log } = this.#o;
    await mkdir(this.#dir, { recursive: true });
    const output = await this.describe(job), ext = extension(output), raw = `${this.#base(job)}.raw${ext}`, part = `${this.#base(job)}.part${ext}`;
    let black: [number, number][] = [];
    for (let attempt = 1; attempt <= 2; attempt++) {
      let took = 0, holds: readonly number[] | undefined;
      await draw(async () => {
        if (clip.gpu) await lock();
        if (attempt === 1) log(`rendering clip "${clip.name}" (${job.why || "forced"})${output.frames ? `, ${output.frames} frames` : ""}`);
        const t0 = performance.now();
        holds = (await settled(() => clip.render(raw, this.renderContext(job, output))) ?? undefined)?.holds;
        took = (performance.now() - t0) / 1000;
      });
      const pictures = await countFrames(engine, raw), got = holds ? holds.reduce((a, b) => a + b, 0) : pictures;
      if (pictures < 1) throw new MeltorError("the plugin wrote no readable video");
      const { width, height, matrix: tagged } = (await probe(engine, raw)).video!;
      if (width !== output.width || height !== output.height) throw new MeltorError(`the plugin wrote ${width}x${height} instead of ${output.width}x${output.height}`);
      if (holds && (!output.alpha || Math.abs(rateOf(output.fps) / rateOf(video.fps) - 1) >= 0.002 || holds.length !== pictures || holds.some((h) => !(Number.isInteger(h) && h > 0)))) throw new MeltorError(`holds: ${holds.length} numbers for ${pictures} pictures; it takes a clip with alpha in the video's frame rate, and one whole number above 0 for each`);
      if (output.frames !== undefined && got !== output.frames) throw new MeltorError(`the plugin wrote ${got} frames instead of ${output.frames}`);
      const seen = `${got} frames in ${took.toFixed(0)} s (${holds ? `${pictures} different pictures` : `${(got / took).toFixed(1)} fps`})`;
      // A file that doesn't say its YUV matrix was most likely made by an ffmpeg command from RGB, which uses BT.601.
      const matrix = output.color === "sdr" && tagged === "unknown" ? { matrix: "smpte170m" as const } : {};
      const c = { source: { ...output, ...matrix }, video };
      if (fits(c)) await rename(raw, part);
      else {
        await lock();
        await this.#converting.take(() => convert(engine, raw, part, c));
        if (holds) { await rename(part, raw); await hold(engine, raw, part, holds, video.fps); }
        await rm(raw);
      }
      const frames = await countFrames(engine, part);
      const same = Math.abs(rateOf(output.fps) / rateOf(video.fps) - 1) < 0.002;
      if (same && frames !== got) throw new MeltorError(`converting it gave ${frames} frames instead of ${got}`);
      // An input edited while the clip rendered may be in only some of its frames.
      const now = await this.#hashAll(clip, Object.keys(job.inputs)), moved = Object.keys(now).filter((f) => now[f] !== job.inputs[f]);
      if (moved.length) throw new MeltorError(`${moved.map((f) => relative(this.#o.dir, f)).join(", ")} changed while it rendered. Run Meltor again`);
      const before = black;
      black = clip.tiles === false || clip.allowBlack || output.alpha ? [] : await blackBlocks(engine, part, video.fps);
      // Only now: the clip may have looked at its length while it rendered, and until here an earlier finished file stays.
      const base = this.#base(job), record = `${base}.json`;
      job.file = base + ext;
      await rm(record, { force: true });
      await rename(part, job.file);
      job.done = { state: black.length ? "black" : "ok", name: clip.name, inputs: job.inputs, output, frames, size: (await stat(job.file)).size, ...(black.length ? { black } : {}) };
      await writeFile(`${record}.tmp`, JSON.stringify(job.done, null, 1));
      await rename(`${record}.tmp`, record);
      log(`  ${clip.name}: ${seen}`);
      if (!black.length) return;
      if (attempt === 1) { log(`  ${clip.name}: black blocks at ${seconds(black)}; rendering it once more to see if they are real`); continue; }
      job.done = undefined;
      throw new MeltorError(JSON.stringify(before) === JSON.stringify(black)
        ? `it has solid black blocks at ${seconds(black)}, the same in two renders, so they are probably real picture. Look at ${job.file}; if it is right, set allowBlack: true on the clip`
        : `it has solid black blocks at ${seconds(black)} (at ${seconds(before)} the first time): the browser gave pictures with missing parts. Look at ${job.file} and render again with fewer tabs (--force); if the black is real, set allowBlack: true on the clip`);
    }
  }

  /**
   * Convert one part of a media file of the user's to the video's colour, once. With a `speed`, the file gets just the pictures
   * that are shown: at half the frame rate for twice the speed. `from` and `frames` count those.
   */
  async media(path: string, source: Conversion["source"], from: number, frames: number, lock: () => Promise<Lock>, dry: Dry = false, sound = false, shown = path, speed = 1): Promise<string | undefined> {
    const { engine, log } = this.#o, video = speed === 1 ? this.#o.video : { ...this.#o.video, fps: rateAt(this.#o.video.fps, speed) };
    // The last one: files with sound that were converted before Meltor cut it by its timestamps are converted again.
    const key = sha(JSON.stringify([source.alpha && video.color === "hlg" ? HLG_RECIPE : RECIPE, await this.#hash(path), source, video, from, frames, ...(sound ? ["sound 2"] : [])])).slice(0, 16);
    const base = join(this.#dir, `${fileName(basename(path))}-${key}`), out = `${base}.mov`, record = `${base}.json`;
    this.#media.add(base);
    const old = await readRecord(record);
    if (old && (await stat(out).then((s) => s.size, () => -1)) === old.size) { await touch(record); return out; }
    if (dry) return dry === "names" ? out : undefined;
    await mkdir(this.#dir, { recursive: true });
    await lock();
    log(`converting ${relative(this.#o.dir, shown)} (${source.color.toUpperCase()}, ${frames === 1 ? "one frame" : `${short(toSeconds(frames, video.fps))} s`}) for the ${video.color.toUpperCase()} video`);
    const part = `${base}.part.mov`;
    let got: number;
    try {
      await convert(engine, path, part, { source, video, part: { from: toSeconds(from, video.fps), frames } });
      got = await countFrames(engine, part);
      if (got < frames - 1) throw new MeltorError(`${path}: only ${Math.max(0, got)} of ${frames} frames after ${short(toSeconds(from, video.fps))} s. If it is not complete or damaged, copy or download it again`);
    } catch (e) { await rm(part, { force: true }); throw e; }
    await rename(part, out);
    const done: Record_ = { state: "ok", name: basename(path), inputs: {}, output: { ...video, color: video.color }, frames: got, size: (await stat(out)).size };
    await writeFile(record, JSON.stringify(done, null, 1));
    return out;
  }

  /** An SVG file as a clip of one frame. It is drawn every time, because its picture also depends on the system's fonts and on other files. */
  async svg(path: string, lock: () => Promise<Lock>, dry: Dry = false): Promise<string> {
    const known = this.#svgs.get(path);
    if (known) return known;
    const { engine, work, video, log } = this.#o;
    await mkdir(work, { recursive: true });
    const dir = await mkdtemp(join(work, "svg-"));
    try {
      const { png, width, height, opaque } = await drawSvg(engine, path, dir, log);
      const file = (await this.media(png, { color: "sdr", alpha: !opaque || !videoSize(width, height), fps: video.fps }, 0, 1, lock, dry, false, path))!;
      if (!dry) this.#svgs.set(path, file);
      return file;
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  /**
   * The files Meltor made in its folder, each group with the path they share. Their names say so, and for finished clips the
   * record beside them (`recorded`). Everything else there may be the user's, who can choose any folder with --work.
   */
  async #files(): Promise<{ base: string; recorded: boolean; files: { path: string; rest: boolean; size: number; time: number }[] }[]> {
    const named = (await readdir(this.#dir).catch(() => [] as string[])).flatMap((f) => { const m = FILE.exec(f); return m ? [{ path: join(this.#dir, f), base: join(this.#dir, m[1]!), rest: !!(m[2] ?? m[3]) }] : []; });
    return Promise.all([...Map.groupBy(named, (f) => f.base)].map(async ([base, all]) => {
      const record = await readRecord(`${base}.json`), files = await Promise.all(all.map(async ({ path, rest }) => { const s = await lstat(path).catch(() => undefined); return s?.isFile() ? [{ path, rest, size: s.size, time: s.mtimeMs }] : []; }));
      return { base, recorded: (record?.state === "ok" || record?.state === "black") && typeof record.name === "string" && typeof record.size === "number", files: files.flat() };
    }));
  }

  /**
   * Finished clips that neither these jobs nor the timeline that was built use, and what stopped renders left. Largest first.
   * Of a clip that isn't rendered as it is now, the newest version is not in the list: it may be the one in a finished video.
   * `elsewhere`: the text of other projects; a clip whose key is in it is used too.
   */
  async unused(pictures: readonly Job[], elsewhere = ""): Promise<Unused[]> {
    const jobs = [...pictures, ...this.sounds.values()], used = new Set([...jobs.map((j) => this.#base(j)), ...this.#media]), found: Unused[] = [], hour = Date.now() - 36e5;
    for (const j of jobs) if (!j.done) { const last = await this.#newest(j.clip); if (last) used.add(last.file.replace(/\.json$/, "")); }
    for (const { base, recorded, files } of await this.#files()) {
      const keep = !recorded || used.has(base) || elsewhere.includes(/[0-9a-f]{16}(?:-\d+)?$/.exec(base)![0]);
      const old = files.filter((f) => (f.rest ? f.time <= hour : !keep)); // another run may be writing the rest
      if (old.length) found.push({ name: basename(base).replace(/-[0-9a-f]{16}(-\d+)?$/, ""), files: old.map((f) => f.path), bytes: old.reduce((n, f) => n + f.size, 0), used: Math.max(...old.map((f) => f.time)) });
    }
    return found.sort((a, b) => b.bytes - a.bytes);
  }

  /** Mark the clips as used now, and drop the ones no run has used for two weeks. */
  async tidy(jobs: readonly Job[]): Promise<void> {
    for (const j of [...jobs, ...this.sounds.values()]) if (j.file) await touch(j.file.replace(/\.\w+$/, ".json"));
    const old = Date.now() - KEEP_DAYS * 864e5;
    for (const { recorded, files } of await this.#files()) {
      const unused = recorded && files.every((f) => f.time < old);
      for (const f of files) if (unused || (f.rest && f.time < old)) await rm(f.path, { force: true });
    }
    await this.#saveHashes();
  }

  async #hashAll(clip: ClipSource, paths: readonly string[]): Promise<Inputs> {
    const inputs: Inputs = {};
    const add = async (p: string, listed: string): Promise<void> => {
      const s = await stat(p).catch(() => { throw new MeltorError(`clip "${clip.name}" (${clip.file}) needs ${listed}, which does not exist`); });
      if (s.isDirectory()) for (const f of (await readdir(p)).sort()) { if (!SKIP.has(f)) await add(join(p, f), join(p, f)); }
      else inputs[p] = await this.#hash(p);
    };
    for (const p of paths) await add(p, p);
    await this.#saveHashes();
    return inputs;
  }

  /** Content hash of a file, remembered by size and times, so that large footage is read once. */
  async #hash(path: string): Promise<string> {
    this.#hashes ??= await readRecord(join(this.#o.work, "hashes.json")) ?? {};
    const s = await stat(path), stamp = `${s.size} ${s.mtimeMs} ${s.ctimeMs} ${s.ino}`, known = this.#hashes![path];
    if (known?.[0] === stamp) return known[1];
    const h = createHash("sha256");
    await pipeline(createReadStream(path, { highWaterMark: 1 << 20 }), h);
    const hash = h.digest("hex").slice(0, 32);
    this.#hashes![path] = [stamp, hash];
    return hash;
  }

  /** Meltor 0.2.7 and older kept clips whose size was not what the plugin had said. Remembered like the hashes. */
  async #hasSize(path: string, { width, height }: ClipOutput): Promise<boolean> {
    this.#hashes ??= await readRecord(join(this.#o.work, "hashes.json")) ?? {};
    const { size, mtimeMs } = await stat(path), stamp = `${size} ${mtimeMs}`, id = `size of ${path}`;
    if (this.#hashes[id]?.[0] !== stamp) {
      const v = await probe(this.#o.engine, path).then((i) => i.video, () => undefined);
      this.#hashes[id] = [stamp, `${v?.width}x${v?.height}`];
      await this.#saveHashes();
    }
    return this.#hashes[id]![1] === `${width}x${height}`;
  }

  async #saveHashes(): Promise<void> {
    if (!this.#hashes) return;
    const f = join(this.#o.work, "hashes.json"), part = `${f}.${process.pid}.${++this.#saves}`;
    await mkdir(this.#o.work, { recursive: true });
    await writeFile(part, JSON.stringify(this.#hashes));
    await rename(part, f);
  }
}

/** A name as a part of a file name: any characters and any length. */
export const fileName = (name: string): string => name.replace(/[^\w.-]+/g, "-").slice(0, 80);
/** Written in TypeScript, a plugin can't forget it. */
function checkFile({ name, file }: ClipSource): void {
  if (typeof file !== "string") throw new MeltorError(`clip "${name}": its plugin has to set \`file\`, the file it is made from`);
}
/** Ends the calls of plugins that still wait when Node has nothing left to do. */
const waits = new Set<(e: Error) => void>();
const stopWaits = (): void => { for (const stop of waits) stop(new MeltorError("the plugin never finished, because it waits for a promise that nothing settles")); };
/** When a plugin waits for something that never comes, Node would end without a word. */
async function settled<T>(work: () => Promise<T> | T): Promise<T> {
  let stop = (_: Error): void => {};
  const never = new Promise<never>((_, fail) => { stop = fail; });
  if (!waits.size) process.on("beforeExit", stopWaits); // one for all: Node warns about more than ten
  waits.add(stop);
  try { return await Promise.race([work(), never]); } finally {
    waits.delete(stop);
    if (!waits.size) process.off("beforeExit", stopWaits);
  }
}
/** Errors of a plugin say which clip they are about. */
export async function named<T>(clip: ClipSource, work: () => Promise<T> | T): Promise<T> {
  try { return await settled(work); } catch (e) { throw new MeltorError(`clip "${clip.name}" (${clip.file}): ${message(e)}`, { cause: e }); }
}
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const extension = (o: ClipOutput): string => (o.alpha ? ".mov" : ".mp4");
const rateOf = (fps: number | Rate): number => { const [n, d] = rate(fps); return n / d; };
const seconds = (runs: [number, number][]): string => runs.slice(0, 6).map(([a, b]) => `${a.toFixed(2)}-${b.toFixed(2)} s`).join(", ") + (runs.length > 6 ? ` and ${runs.length - 6} more places` : "");
const readRecord = async <T = Record_>(f: string): Promise<T | undefined> => { try { return JSON.parse(await readFile(f, "utf8")) as T; } catch { return undefined; } };
const touch = async (f: string): Promise<void> => { const now = new Date(); await utimes(f, now, now).catch(() => {}); };
const withRate = (o: ClipOutput, v: VideoFormat): RenderContext["output"] => ({ ...o, fps: o.fps ?? v.fps });

