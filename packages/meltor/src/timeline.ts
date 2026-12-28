/** From the description of a video to an MLT project: finds files, asks lengths, converts colours, checks the timing. */
import { existsSync, realpathSync } from "node:fs";
import { basename, extname, relative, resolve } from "node:path";
import { type Clip, type ClipOutput, isSoundClip, type SoundClip, soundId } from "./clip.ts";
import type { Clips, Dry, Job, SoundJob } from "./clips.ts";
import { audible, duck, type Speech, speechIn } from "./duck.ts";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { fade, type Filter, rect, volume } from "./filters.ts";
import type { Lock } from "./lock.ts";
import { checkLut, LUT } from "./lut.ts";
import { type MediaInfo, probe, videoSize } from "./media.ts";
import { each } from "./process.ts";
import { type Cut, type Entry, Project } from "./project.ts";
import { roundEven, short, toFrames, toSeconds } from "./time.ts";
import { duckOptions, type Placement, type Video } from "./video.ts";

/** A clip may be this many frames longer than its source: the last frame is held, which nobody sees. */
const SLACK = 2;
const SVG: MediaInfo = { duration: 0, audio: false, sound: 0, video: { codec: "svg", width: 0, height: 0, fps: [0, 1], transfer: "unknown", matrix: "gbr", pixelFormat: "", alpha: true, image: true } };

export interface Sources { media: Map<string, MediaInfo>; jobs: Map<Clip, Job> }

/** For stills: only this frame of the timeline is looked at. */
export interface Still {
  frame: number;
  /** A file with the frame `at` of a clip that is not rendered; undefined if it can't give one. */
  picture(job: Job, output: ClipOutput, at: number): Promise<string | undefined>;
}
/** `listen`: read the sound of voices that music goes down under; without it all of a voice's clips count as speech. */
interface BuildOptions { lock: () => Promise<Lock>; dry?: Dry; still?: Still; listen?: boolean }
/** A clip with sound, in frames. */
interface Heard { path: string; start: number; from: number; frames: number; speed?: number | undefined; filters: readonly Filter[] }
/** A clip on the timeline, from frame `start` up to but not including `end`. */
export interface Shown { track: string; kind: "video" | "audio" | "voice"; name: string; start: number; end: number }
interface Span { start: number; from: number; frames: number }

export class Timeline {
  readonly video: Video;
  readonly #dir: string;
  readonly #engine: Engine;
  readonly #clips: Clips;
  readonly media = new Map<string, MediaInfo>();
  readonly jobs = new Map<Clip, Job>();
  /** What the last build put on the timeline. */
  shown: Shown[] = [];
  /** What is wrong with a file that can still be used. */
  readonly warnings: string[] = [];
  readonly #speech = new Map<string, Promise<Speech[]>>();

  constructor(video: Video, dir: string, engine: Engine, clips: Clips) {
    [this.video, this.#dir, this.#engine, this.#clips] = [video, dir, engine, clips];
  }

  #path = (p: string): string => resolve(this.#dir, p);
  #name = (f: string): string => { const near = relative(this.#dir, f); return near.startsWith("..") ? f : near; };
  /** The file itself, also where the path is a link to it. */
  #file = (p: string): string => realpathSync(this.#path(p));
  #where = (p: Placement): string => `track "${p.track}", clip ${p.index + 1}${p.options.start === undefined ? "" : ` at ${short(p.options.start)} s`}`;

  /** Find and read every source, and see which plugin clips need a render. */
  async open(prepare?: () => Promise<Lock>): Promise<void> {
    const uses = new Map<string, string[]>(), placements = new Map<Clip, Placement[]>();
    const use = (path: string, where: string) => uses.set(this.#path(path), [...(uses.get(this.#path(path)) ?? []), where]);
    for (const t of this.video.tracks) {
      for (const p of t.items) {
        if (typeof p.source === "string") use(p.source, this.#where(p));
        else if (!isSoundClip(p.source)) placements.set(p.source, [...(placements.get(p.source) ?? []), p]);
      }
      for (const p of t.items) for (const f of p.options.filters ?? []) { const table = this.#table(f); if (table) await checkLut(table, this.#where(p)); }
      t.voice?.cuts.forEach((c, i) => typeof c.path === "string" && use(c.path, `voice "${t.name}", cut ${i + 1}`));
    }
    const missing = [...uses].filter(([f]) => !existsSync(f));
    if (missing.length) throw new MeltorError(`${missing.length === 1 ? "a file is" : `${missing.length} files are`} missing:\n${missing.map(([f, w]) => `  ${f} (${w.slice(0, 3).join("; ")}${w.length > 3 ? "; ..." : ""})`).join("\n")}`);
    await each([...uses.keys()], 8, async (f) => { this.media.set(f, extname(f).toLowerCase() === ".svg" ? SVG : await probe(this.#engine, f)); });
    for (const [f, w] of uses) if (this.media.get(f)!.cut) this.warnings.push(`warning: ${this.#name(f)} (${w[0]}) is not complete: it ends in the middle, so its last part may stand still and be silent. Copy or download it again`);
    const { fps } = this.video.format;
    for (const [clip, all] of placements) {
      const ends = all.map((p) => (p.options.duration === undefined ? undefined : toFrames(p.options.from ?? 0, fps) + this.#frames(p.options.start ?? 0, p.options.duration)));
      const frames = ends.includes(undefined) ? undefined : Math.max(...(ends as number[]));
      if (prepare) await this.#clips.prepare(clip, frames, prepare);
      this.jobs.set(clip, await this.#clips.plan(clip, frames));
    }
  }

  /** The file of a sound clip and its length: a guess while it isn't made, as in a check. */
  #made(clip: SoundClip): { path: string; duration: number; job: SoundJob } {
    const job = this.#clips.sounds.get(soundId(clip))!, { fps } = this.video.format;
    return { job, path: job.done ? job.file : `${clip.name}-not-made.wav`, duration: toSeconds(toFrames((job.done?.timing ?? clip.estimate).duration, fps), fps) };
  }

  #frames(start: number, duration: number): number {
    return toFrames(start + duration, this.video.format.fps) - toFrames(start, this.video.format.fps);
  }

  /** Put everything on the timeline. `dry`: don't make files; `still`: make only what one frame needs. */
  async build(options: BuildOptions): Promise<Project> {
    const { format, title, tracks, gain } = this.video, { fps } = format;
    const project = new Project({ ...format, hlg: format.color === "hlg", ...(title === undefined ? {} : { title }) });
    project.gain = gain;
    this.shown = [];
    const files = [...tracks.filter((t) => t.kind === "audio").flatMap((t) => t.items.map((p) => p.source)), ...tracks.flatMap((t) => t.voice?.cuts.map((c) => c.path) ?? [])];
    const heard = new Set(files.filter((f) => typeof f === "string").map(this.#file));
    // What is heard on each track, and the clips that wait for it, because their volume depends on it.
    const sounds = new Map<string, Heard[]>(tracks.map((t) => [t.name, []])), waiting: { p: Placement; start: number; frames: number; add(more: Filter[]): void }[] = [];
    for (const t of tracks.toSorted((a, b) => Number(a.kind !== "video") - Number(b.kind !== "video"))) {
      if (t.voice) { sounds.set(t.name, this.#voice(project, t.voice)); continue; }
      if (!t.items.length) continue;
      const track = project.track(t.name, t.kind === "audio" ? "audio" : "video");
      const placed: { start: number; end: number; what: string }[] = [];
      // The end of the last clip, as a frame and in seconds that are not rounded: rounding every length would add up, and the
      // clips would drift away from a voice with the same cuts.
      let end = 0, exact = 0;
      for (const p of t.items) {
        const o = p.options, speed = o.speed ?? 1, start = o.start === undefined ? end : toFrames(o.start, fps), second = o.start ?? exact, from = toFrames((o.from ?? 0) / speed, fps);
        const source = await this.#source(p, t.kind === "audio");
        const long = short(typeof p.source === "string" && !source.image ? this.media.get(this.#path(p.source))![t.kind === "audio" ? "sound" : "duration"] : toSeconds(source.frames, fps));
        // A clip that is shorter than a frame, but not much, has one.
        const frames = o.duration === undefined ? source.frames - from : Math.max(toFrames(second + o.duration, fps) - start, Math.min(1, toFrames(o.duration, fps)));
        if (source.image && o.duration === undefined) throw new MeltorError(`${this.#where(p)} (${source.name}): an image needs a duration`);
        if (frames < 1) throw new MeltorError(`${this.#where(p)} (${source.name}): nothing is left after ${short(o.from ?? 0)} s; the source is ${long} s long`);
        // Counted without the rounding of its place, or the same clip would fit at one second and not at another.
        if (!source.image && !o.hold && o.duration !== undefined && (((o.from ?? 0) / speed + o.duration) * fps[0]) / fps[1] > source.frames + SLACK + 1e-6)
          throw new MeltorError(`${this.#where(p)} (${source.name}): it needs ${short((o.from ?? 0) + o.duration * speed)} s of source, which is ${long} s long. Shorten it, or set hold: true to stay on the last frame`);
        const what = `${this.#where(p)} (${source.name})`, other = placed.find((x) => start < x.end && x.start < start + frames);
        if (other) throw new MeltorError(`${what}: it is on screen from ${short(toSeconds(start, fps))} to ${short(toSeconds(start + frames, fps))} s, but ${other.what} on the same track is there from ${short(toSeconds(other.start, fps))} to ${short(toSeconds(other.end, fps))} s. Move it, or use another track`);
        const at = await source.place({ start, from, frames }, options);
        this.#checkCrop(p, source.size);
        const filters = this.#filters(p), audio = this.#sound(p, t.kind === "audio", source.audio, heard), add = (more: Filter[]) => {
          try { project.add(track, { ...at, start, frames, filters: [...filters, ...more], audio, image: source.qimage }); } catch (e) { throw e instanceof MeltorError ? new MeltorError(`${what}: ${e.message}`) : e; }
        };
        if (audio) sounds.get(t.name)!.push({ path: at.path, start, from: at.from ?? 0, frames, speed: at.speed, filters });
        if (o.duck === undefined) add([]);
        else if (!audio) throw new MeltorError(`${what}: duck: the clip has no sound here`);
        else waiting.push({ p, start, frames, add });
        end = start + frames;
        exact = o.duration === undefined ? second + toSeconds(frames, fps) : second + o.duration;
        this.shown.push({ track: t.name, kind: t.kind, name: source.name, start, end });
        placed.push({ start, end, what });
      }
    }
    for (const w of waiting) w.add(await this.#duck(w.p, w.start, w.frames, sounds, !!options.listen));
    return project;
  }

  async #duck(p: Placement, start: number, frames: number, sounds: ReadonlyMap<string, Heard[]>, listen: boolean): Promise<Filter[]> {
    const o = duckOptions(p.options.duck!), { fps } = this.video.format, speech: Speech[] = [];
    for (const name of [o.under].flat()) {
      const clips = sounds.get(name);
      if (!clips || name === p.track) throw new MeltorError(`${this.#where(p)}: duck: ${clips ? "it is on that track itself" : `there is no track "${name}". Tracks: ${[...sounds.keys()].join(", ")}`}`);
      if (!clips.length) throw new MeltorError(`${this.#where(p)}: duck: nothing is heard on track "${name}"`);
      for (const c of clips) {
        // What is turned all the way down is not heard.
        const parts = audible(c.filters, { frames: c.frames, toFrames: (s) => toFrames(s, fps) });
        for (const [a, b] of !parts.length ? [] : listen ? await this.#listen(c) : [[0, c.frames] as const])
          for (const [x, y] of parts) if (a < y && x < b) speech.push([c.start + Math.max(a, x), c.start + Math.min(b, y)]);
      }
    }
    return [duck(speech, start, frames, fps[0] / fps[1], o)].filter((f) => f !== undefined);
  }

  #listen({ path, from, frames, speed = 1 }: Heard): Promise<Speech[]> {
    const key = JSON.stringify([path, from, frames, speed]), known = this.#speech.get(key) ?? speechIn(this.#engine, path, from, frames, this.video.format.fps, speed);
    this.#speech.set(key, known);
    return known;
  }

  #sound(p: Placement, audioTrack: boolean, has: boolean, heard: Set<string>): boolean {
    if (audioTrack) return true;
    if (p.options.audio && !has) throw new MeltorError(`${this.#where(p)}: audio: true, but ${typeof p.source === "string" ? p.source : `clip "${p.source.name}"`} has no sound`);
    return has && (p.options.audio ?? !heard.has(this.#file(p.source as string)));
  }

  /** The colour table of a filter. */
  #table({ service, props }: Filter): string | undefined {
    return service === LUT && typeof props !== "function" && props["av.file"] ? resolve(this.#dir, props["av.file"]) : undefined;
  }

  #filters(p: Placement): Filter[] {
    const o = p.options, f = typeof o.fade === "number" ? { in: o.fade, out: o.fade } : o.fade;
    return [...(o.rect ? [rect(o.rect)] : []), ...(o.filters ?? []).map((f) => { const table = this.#table(f); return table ? { ...f, props: { ...f.props, "av.file": table } } : f; }),
      ...(f ? [fade(f.in ?? 0, f.out ?? 0)] : []), ...(o.volume ? [volume(o.volume)] : [])];
  }

  /** A crop that takes all of a picture away. */
  #checkCrop(p: Placement, size: readonly [number, number] | undefined): void {
    const crops = (p.options.filters ?? []).flatMap((f) => (f.service === "crop" && typeof f.props !== "function" ? [f.props] : [])), sum = (...sides: string[]) => crops.reduce((n, c) => n + sides.reduce((m, s) => m + (Number(c[s]) || 0), 0), 0);
    if (size && (sum("left", "right") >= size[0] || sum("top", "bottom") >= size[1])) throw new MeltorError(`${this.#where(p)} (${typeof p.source === "string" ? p.source : p.source.name}): crop leaves nothing of a picture of ${size[0]}x${size[1]} pixels`);
  }

  async #source(p: Placement, audioTrack: boolean): Promise<{
    name: string; frames: number; audio: boolean;
    /** Any length will do; `qimage`: MLT reads the image file itself. */
    image: boolean; qimage: boolean;
    /** Its width and height as it is shown, where they are known. */
    size?: readonly [number, number];
    place(at: Span, options: BuildOptions): Promise<Pick<Entry, "path" | "from" | "sourceFrames" | "speed">>;
  }> {
    const { format } = this.video, { fps } = format;
    if (isSoundClip(p.source)) {
      const { path, duration } = this.#made(p.source), frames = toFrames(duration, fps);
      return { name: p.source.name, image: false, qimage: false, audio: true, frames, place: async ({ from }) => ({ path, from, sourceFrames: frames }) };
    }
    if (typeof p.source !== "string") {
      const clip = p.source, job = this.jobs.get(clip)!, output = await this.#clips.describe(job), frames = job.done?.frames ?? (output.frames === undefined ? undefined : Math.round((output.frames * fps[0]) / fps[1] / ratio(output.fps)));
      if (frames === undefined && p.options.duration === undefined) throw new UnknownLength(`${this.#where(p)}: the length of clip "${clip.name}" is known only after it is rendered`);
      return {
        name: clip.name, image: false, qimage: false, audio: false, frames: frames ?? Infinity, size: [output.width, output.height],
        place: async (at, { dry, still }) => {
          if (job.done) return { path: job.file, from: at.from, sourceFrames: job.done.frames };
          const k = still ? frameOf(still, at) : undefined, other = k === undefined ? undefined : await still!.picture(job, output, k);
          if (other) return { path: other, from: 0, sourceFrames: 1 };
          if (!dry) throw new MeltorError(`clip "${clip.name}" (${clip.file}) is not rendered`);
          return { path: this.#clips.fileOf(job, output), from: at.from, ...(frames === undefined ? {} : { sourceFrames: frames }) };
        },
      };
    }
    const path = this.#path(p.source), info = this.media.get(path)!, v = info.video, name = p.source;
    if (!audioTrack && !v) throw new MeltorError(`${this.#where(p)} (${name}): it has only sound. Use v.audio("...") for it`);
    if (audioTrack && !info.audio) throw new MeltorError(`${this.#where(p)} (${name}): it has no sound`);
    // At another speed, all frames are those of the clip on the timeline.
    const speed = p.options.speed ?? 1, seconds = audioTrack ? info.sound : info.duration, length = roundEven((seconds * fps[0]) / fps[1] / speed), hlg = format.color === "hlg";
    if (!seconds && (audioTrack || !v!.image)) throw new MeltorError(`${this.#where(p)} (${name}): the file doesn't say how long it is. Write it anew and use that file: ffmpeg -i ${basename(name)} -c copy new.mkv`);
    // movit takes images as Rec.709 pictures and changes the colours of everything above one at the bottom, so in an HLG
    // video they become one-frame clips.
    if (speed !== 1 && v?.image && !audioTrack) throw new MeltorError(`${this.#where(p)} (${name}): an image has no speed`);
    const warp = speed === 1 ? {} : { speed }, size = !v?.width ? {} : { size: v.turned ? [v.height, v.width] as const : [v.width, v.height] as const };
    const qimage = !audioTrack && v!.image && (p.options.color === "as-is" || !hlg);
    if (audioTrack || p.options.color === "as-is" || qimage) return { name, image: qimage, qimage, ...(audioTrack ? {} : size), audio: info.audio, frames: length, place: async ({ from }) => ({ path, from, ...warp, ...(qimage ? {} : { sourceFrames: length }) }) };
    if (v!.transfer === "smpte2084") throw new MeltorError(`${this.#where(p)} (${name}): it is HDR10 (PQ). Convert it to HLG first, or set color: "as-is" to use it without any conversion`);
    if (v!.codec === "svg") return { name, image: true, qimage, audio: false, frames: Infinity, place: async (_, { lock, dry, still }) => ({ path: dry === true && !still ? path : await this.#clips.svg(path, lock, still ? false : dry), from: 0, sourceFrames: 1 }) };
    if (v!.image) {
      const source = { color: "sdr" as const, alpha: v!.alpha || !videoSize(v!.width, v!.height), fps };
      return { name, image: true, qimage, ...size, audio: false, frames: Infinity, place: async (_, { lock, dry, still }) => ({ path: (await this.#clips.media(path, source, 0, 1, lock, !still && dry)) ?? path, from: 0, sourceFrames: 1 }) };
    }
    const source = { color: v!.transfer === "arib-std-b67" ? "hlg" as const : "sdr" as const, alpha: v!.alpha || (hlg && !videoSize(v!.width, v!.height)), fps: v!.fps, ...(v!.matrix === "unknown" ? { matrix: v!.height < 720 ? "smpte170m" as const : "bt709" as const } : {}) };
    if (source.color === "hlg" && !hlg) throw new MeltorError(`${this.#where(p)} (${name}): it is HLG but the video is SDR. Set color: "hlg" in video(), or color: "as-is" on the clip`);
    const convert = source.color !== format.color || (source.alpha && hlg);
    return {
      name, image: false, qimage: false, ...size, audio: info.audio, frames: length,
      place: async (at, { lock, dry, still }) => {
        if (!convert) return { path, from: at.from, ...warp, sourceFrames: length };
        const k = still && frameOf(still, at), [from, frames] = k === undefined ? [at.from, Math.min(at.frames, Math.max(1, length - at.from))] : [Math.min(k, length - 1), 1];
        const converted = await this.#clips.media(path, source, from, frames, lock, k === undefined && dry, info.audio, path, speed);
        // Not converted yet: the file itself, from the same second, so that its sound is right.
        if (!converted) return { path, from: at.from, ...warp, sourceFrames: length };
        return k === undefined ? { path: converted, from: 0, ...warp, sourceFrames: frames } : { path: converted, from: 0, sourceFrames: 1 };
      },
    };
  }

  #voice(project: Project, { name, cuts, options }: NonNullable<Video["tracks"][number]["voice"]>): Heard[] {
    const { fps } = this.video.format;
    let end = 0; // seconds
    const placed = cuts.map((c, i): Cut => {
      const made = isSoundClip(c.path) ? this.#made(c.path) : undefined, path = made?.path ?? this.#path(c.path as string);
      const start = c.start ?? end, info = made ? { audio: true, sound: made.duration } : this.media.get(path)!, from = c.from ?? 0, where = `voice "${name}", cut ${i + 1} (${made?.job.clip.name ?? c.path})`;
      const duration = c.duration ?? info.sound - from;
      if (!info.audio) throw new MeltorError(`${where}: it has no sound`);
      if (duration <= 0 || from + duration > info.sound + toSeconds(SLACK, fps)) throw new MeltorError(`${where}: it needs ${short(from + duration)} s of source, which is ${short(info.sound)} s long`);
      if (toFrames(start, fps) < toFrames(end, fps)) throw new MeltorError(`${where}: it starts at ${short(start)} s, but the cut before it ends at ${short(end)} s`);
      end = start + duration;
      return { path, clean: !!made, start: toFrames(start, fps), end: toFrames(end, fps), from: toFrames(from, fps), sourceFrames: toFrames(info.sound, fps) };
    });
    const heard = placed.filter((c) => c.end > c.start); // the others are shorter than a frame
    if (!heard.length) throw new MeltorError(`voice "${name}" is shorter than one frame`);
    project.voice(name, heard, options);
    placed.forEach((c, i) => { const p = cuts[i]!.path; this.shown.push({ track: name, kind: "voice", name: isSoundClip(p) ? p.name : p, start: c.start, end: c.end }); });
    return heard.map((c) => ({ path: c.path, start: c.start, from: c.from, frames: c.end - c.start, filters: options.filters ?? [] }));
  }
}

/** A clip's length is needed to place the next one, but only a render can tell it. */
export class UnknownLength extends MeltorError {}

/** The frame of the source that the still shows, if the clip is on screen then. */
const frameOf = ({ frame }: Still, { start, from, frames }: Span): number | undefined => (frame >= start && frame < start + frames ? from + frame - start : undefined);
const ratio = (fps: ClipOutput["fps"]): number => (typeof fps === "number" ? fps : fps ? fps[0] / fps[1] : 1);
