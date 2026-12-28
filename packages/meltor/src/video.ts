/** The library: `video(settings, build)` describes a video. Nothing is read or rendered until the `meltor` command does it. */
import { type Clip, type Color, isClip, isSoundClip, type SoundClip, type SoundTiming, type VideoFormat, type Word } from "./clip.ts";
import type { DuckOptions } from "./duck.ts";
import { MeltorError } from "./errors.ts";
import type { Filter, Rect } from "./filters.ts";
import type { VoiceOptions } from "./project.ts";
import { rate, type Rate, toFrames, toSeconds } from "./time.ts";

const SIZES = { "4k": [3840, 2160], "1440p": [2560, 1440], "1080p": [1920, 1080], "720p": [1280, 720] } as const;

export interface VideoSettings {
  /** "4k", "1440p", "1080p", "720p", or [width, height]. Default "1080p". */
  size?: keyof typeof SIZES | readonly [width: number, height: number];
  /** Default 60. 23.976, 29.97 and 59.94 are exact NTSC rates, also with more digits; [60000, 1001] works too. */
  fps?: number | Rate;
  /** "sdr" (Rec.709, default) or "hlg" (BT.2020 HLG, 10-bit HDR). */
  color?: Color;
  title?: string;
}

/** All times are in seconds. Starts and ends are rounded to whole frames, so half a second at 25 fps is 12 frames, then 13, and nothing adds up. */
export interface AddOptions {
  /** Second on the timeline. Default: right after the last clip of the track. */
  start?: number;
  /** Default: the whole source from `from` on. An image needs one. */
  duration?: number;
  /** First second read from the source. Default 0. */
  from?: number;
  /**
   * 2: twice as fast, 0.5: half as fast; 0.1 to 20. For media files. The pitch of the sound stays. `from` is a second of the
   * source, `duration` counts on the timeline.
   */
  speed?: number;
  /** Position and size in the frame, [x, y, width, height] in pixels; the aspect ratio is kept. Default: fit the frame. */
  rect?: Rect;
  /** Fade in and out through transparency, in seconds: a number for both, or one of them. */
  fade?: number | { in?: number; out?: number };
  /** Sound of the clip in dB, 0 = unchanged. */
  volume?: number;
  /**
   * Keep the source's sound. Default: yes for media files, except when an audio track or voice() uses the same file.
   * Clips from plugins with a picture have no sound.
   */
  audio?: boolean;
  /** MLT filters, applied after `rect` and before `fade`. Colour first, then `rect`, corners and shadow. See `filters`. */
  filters?: readonly Filter[];
  /**
   * "auto" (default): SDR videos and images are brought to HLG in an HLG video. "as-is": use the file untouched.
   */
  color?: "auto" | "as-is";
  /**
   * Lower the sound of this clip while there is speech on another track: its name, such as "voice", or more than one, or
   * DuckOptions with how much and how fast. For music.
   */
  duck?: string | readonly string[] | DuckOptions;
  /** Allow a clip longer than its source: it stops on the last frame, and its sound ends there. Without it, more than two frames are an error. */
  hold?: boolean;
}

export interface VoiceCut {
  /** A file, or a clip from a plugin that is only sound. */
  path: string | SoundClip;
  /** Second on the timeline. Default: right after the cut before. */
  start?: number;
  /** A file needs one. Default for a clip from a plugin: all of it. */
  duration?: number;
  /** First second read from the source. Default 0. */
  from?: number;
}

/** When a sound clip is over and when its words are said, in seconds from its start. */
export interface Timing {
  duration: number;
  /** false: the clip is not made yet, and these times are a guess. */
  exact: boolean;
  words: readonly Word[];
  /** The second in which a word or some words that follow each other start. `nth`: 2 for the second time they are said. */
  at(words: string, nth?: number): number;
}

export interface Placement { track: string; index: number; source: string | Clip | SoundClip; options: AddOptions }
export interface VoicePlacement { name: string; cuts: readonly VoiceCut[]; options: VoiceOptions }
export interface TrackPlan { name: string; kind: "video" | "audio" | "voice"; items: Placement[]; voice?: VoicePlacement }

export interface Track {
  /** Add a media file or a clip from a plugin. Returns the track. */
  add(source: string | Clip | SoundClip, options?: AddOptions): Track;
}

export interface Builder {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  /** The video track with this name. Tracks stack in the order they are first used: the first is at the bottom. */
  track(name: string): Track;
  /** The audio track with this name: only the sound of what is added is used. */
  audio(name: string): Track;
  /** A voice made of cuts from one or more files, with noise reduction and a short crossfade on every cut. */
  voice(name: string, cuts: readonly VoiceCut[], options?: VoiceOptions): void;
  /**
   * How long a sound clip from a plugin lasts and when its words are said, to place pictures by it. The build function runs
   * once more when the clip is made, so it must do the same each time; `--check` goes by a guess until then.
   */
  timing(clip: SoundClip): Timing;
  /** Gain on the whole mix in dB. The render sets the loudness by itself, so this is rarely needed. */
  gain(db: number): void;
  /** Seconds of a whole number of frames, for exact cuts and keyframes. */
  seconds(frames: number): number;
}

export class Video {
  readonly format: VideoFormat;
  readonly title: string | undefined;
  readonly tracks: TrackPlan[] = [];
  gain = 0;
  /** Clips whose timing() was asked for. */
  readonly timed = new Set<SoundClip>();

  constructor(settings: VideoSettings) {
    const { size = "1080p", fps = 60, color = "sdr", title } = settings;
    const wh = typeof size === "string" ? SIZES[size] : size;
    if (!wh || wh.length !== 2 || wh.some((x) => !Number.isInteger(x) || x < 16 || x % 2)) throw new MeltorError(`video size ${JSON.stringify(size)}: use ${Object.keys(SIZES).join(", ")} or [width, height] in even numbers`);
    if (color !== "sdr" && color !== "hlg") throw new MeltorError(`video color ${JSON.stringify(color)}: use "sdr" or "hlg" (HDR10 is made from HLG: meltor --preset youtube)`);
    let r: Rate;
    try { r = rate(fps); } catch (e) { throw new MeltorError(`video ${(e as Error).message}`); }
    this.format = { width: wh[0], height: wh[1], fps: r, color };
    this.title = title;
  }
}

export type Build = (v: Builder) => void | Promise<void>;

/** What is known about the sound clips that are made. */
export type Known = (clip: SoundClip) => SoundTiming | undefined;
/** What a video file exports by default: call `load()` to get the finished description. */
export interface VideoFile { load(known?: Known): Promise<Video> }

export function video(settings: VideoSettings, build: Build): VideoFile {
  if (typeof build !== "function") throw new MeltorError("video() needs a function that puts the clips on the timeline: video({ size: \"4k\" }, (v) => { ... })");
  return {
    async load(known = () => undefined) {
      const v = new Video(settings);
      await build(builder(v, known));
      if (!v.tracks.some((t) => t.items.length || t.voice)) throw new MeltorError("the video is empty: add something to a track");
      return v;
    },
  };
}
export const isVideoFile = (x: unknown): x is VideoFile => typeof x === "object" && x !== null && typeof (x as VideoFile).load === "function";

/** What an option takes, in words and as a check. */
export type Rule = readonly [what: string, fits: (x: unknown) => boolean];
export const number = (what: string, least = -Infinity, most = Infinity, fits = Number.isFinite as (x: unknown) => boolean): Rule => [what, (x) => fits(x) && (x as number) >= least && (x as number) <= most];
export const SECONDS = number("0 or more seconds", 0), NUMBER = number("a number");
export const isRect = (x: unknown): x is Rect => Array.isArray(x) && x.length === 4 && x.every(Number.isFinite) && x[2] >= 0 && x[3] >= 0;
export const RECT: Rule = ["[x, y, width, height] in pixels, with a width and a height above 0", (x) => isRect(x) && x[2] > 0 && x[3] > 0];
const DECIBELS = number("a number of dB"), FRAMES = number("a whole number of frames, 0 or more", 0, Infinity, Number.isInteger as (x: unknown) => boolean);
const FILTERS: Rule = ["a list of filters", (x) => Array.isArray(x) && x.every((f: Partial<Filter> | undefined) => typeof f?.service === "string" && !!f.props)], YES: Rule = ["true or false", (x) => typeof x === "boolean"];
const VOICE = { denoise: number("0 to 1", 0, 1), crossfade: FRAMES, fadeIn: FRAMES, fadeOut: FRAMES, filters: FILTERS } satisfies Record<keyof VoiceOptions, Rule>;
const CUT = { path: ["a file path or a sound clip from a plugin", (x) => typeof x === "string" || isSoundClip(x)], start: SECONDS, duration: number("more than 0 seconds", Number.MIN_VALUE), from: SECONDS } satisfies Record<keyof VoiceCut, Rule>;

const named = (x: unknown): string => (typeof x === "string" ? JSON.stringify(x) : Array.isArray(x) ? (x.length > 5 ? "a list" : `[${x.map(named).join(", ")}]`) : typeof x === "object" && x ? "an object" : String(x));

/** Stops at a value that `rule` doesn't take. */
export function expect(what: string, x: unknown, [expected, fits]: Rule): void {
  if (!fits(x)) throw new MeltorError(`${what} is ${named(x)}: expected ${expected}`);
}

/** Stops at an option that doesn't exist, and at a value it doesn't take. */
export function checkOptions(given: object, rules: Record<string, Rule>, where: string): void {
  if (typeof given !== "object" || given === null || Array.isArray(given)) throw new MeltorError(`${where}: expected { ${Object.keys(rules).join(", ")} }`);
  for (const [k, x] of Object.entries(given)) {
    if (!Object.hasOwn(rules, k)) throw new MeltorError(`${where}: unknown option "${k}". Options: ${Object.keys(rules).join(", ")}`);
    if (x !== undefined) expect(`${where}: ${k}`, x, rules[k]!);
  }
}

/** A voice is on tracks of its own in the project, which are named after it (Project.voice). */
const ofVoice = (voice: string, track: string): boolean => track.startsWith(`${voice}-`) && /^[a-z]$/.test(track.slice(voice.length + 1));

const ANY: Rule = ["", () => true]; // looked at on its own
const ADD = {
  start: SECONDS, duration: number("more than 0 seconds", Number.MIN_VALUE), from: SECONDS, speed: number("0.1 to 20", 0.1, 20),
  rect: RECT, fade: ANY, volume: DECIBELS, audio: YES, filters: FILTERS, color: ['"auto" or "as-is"', (x) => x === "auto" || x === "as-is"], duck: ANY, hold: YES,
} satisfies Record<keyof AddOptions, Rule>;

function builder(v: Video, known: Known): Builder {
  const { width, height, fps } = v.format;
  const track = (name: string, kind: "video" | "audio"): Track => {
    let plan = v.tracks.find((t) => t.name === name);
    const voice = v.tracks.find((t) => t.voice && ofVoice(t.name, name));
    if (voice) throw new MeltorError(`"${name}" can't be a track: voice "${voice.name}" uses the names ${voice.name}-a to ${voice.name}-z. Give it another name`);
    if (plan && plan.kind !== kind) throw new MeltorError(`"${name}" is already a ${plan.kind} track`);
    if (!plan) v.tracks.push(plan = { name, kind, items: [] });
    const self: Track = {
      add(source, options = {}) {
        const where = `track "${name}", clip ${plan.items.length + 1}`;
        if (typeof source !== "string" && !isClip(source) && !isSoundClip(source)) throw new MeltorError(`${where}: add() takes a file path or a clip from a plugin, not ${typeof source}`);
        if (isSoundClip(source) && kind === "video") throw new MeltorError(`${where}: "${source.name}" is only sound. Use v.audio("...") for it`);
        if (isClip(source) && kind === "audio") throw new MeltorError(`${where}: clips from plugins have no sound; add "${source.name}" to a video track`);
        checkOptions(options, ADD, where);
        if (options.speed !== undefined && typeof source !== "string") throw new MeltorError(`${where}: speed is for media files. Change the speed of "${source.name}" where it is made`);
        if (typeof options.fade === "object" && options.fade) checkOptions(options.fade, { in: SECONDS, out: SECONDS }, `${where}: fade`);
        else if (options.fade !== undefined) expect(`${where}: fade`, options.fade, ["0 or more seconds, or { in, out }", SECONDS[1]]);
        if (options.duck !== undefined) checkDuck(options.duck, where);
        plan.items.push({ track: name, index: plan.items.length, source, options });
        return self;
      },
    };
    return self;
  };
  return {
    width, height, fps: fps[0] / fps[1],
    track: (name) => track(name, "video"),
    audio: (name) => track(name, "audio"),
    voice(name, cuts, options = {}) {
      if (v.tracks.some((t) => t.name === name)) throw new MeltorError(`track "${name}" exists already; a voice needs its own name`);
      const other = v.tracks.find((t) => !t.voice && ofVoice(name, t.name));
      if (other) throw new MeltorError(`voice "${name}" uses the track names ${name}-a to ${name}-z, and there is a track "${other.name}". Give one of them another name`);
      if (!Array.isArray(cuts) || !cuts.length) throw new MeltorError(`voice "${name}" has no cuts`);
      checkOptions(options, VOICE, `voice "${name}"`);
      cuts.forEach((c: VoiceCut, i) => {
        const where = `voice "${name}", cut ${i + 1}`;
        checkOptions(c, CUT, where);
        if (c.path === undefined) throw new MeltorError(`${where}: path is missing`);
        if (c.duration === undefined && typeof c.path === "string") throw new MeltorError(`${where} (${c.path}): duration is missing`);
      });
      v.tracks.push({ name, kind: "voice", items: [], voice: { name, cuts, options } });
    },
    timing(clip) {
      if (!isSoundClip(clip)) throw new MeltorError("timing() takes a sound clip from a plugin");
      v.timed.add(clip);
      const found = known(clip), t = found ?? clip.estimate;
      // Whole frames, as on the timeline: otherwise clips that are placed one after another would overlap by one.
      return timing(clip, { ...t, duration: toSeconds(toFrames(t.duration, fps), fps) }, !!found);
    },
    gain(db) {
      expect("gain", db, DECIBELS);
      v.gain = db;
    },
    seconds: (frames) => toSeconds(frames, fps),
  };
}

const plain = (s: string): string[] => s.toLowerCase().replace(/['’]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function timing(clip: Pick<SoundClip, "name">, { duration, words = [] }: SoundTiming, exact: boolean): Timing {
  // One word of the text can be two here: "4K60-ready".
  const all = words.flatMap((w) => plain(w.text).map((text) => ({ text, start: w.start })));
  return {
    duration, exact, words,
    at(text, nth = 1) {
      const wanted = plain(text), found = wanted.length ? all.filter((_, i) => wanted.every((w, k) => all[i + k]?.text === w)) : [];
      if (!found[nth - 1]) throw new MeltorError(`clip "${clip.name}": ${words.length ? `"${text}" is not said${nth > 1 ? ` ${nth} times` : ""} in it` : "its plugin gives no times of words"}`);
      return found[nth - 1]!.start;
    },
  };
}

const DUCK_OPTIONS = ["under", "depth", "attack", "release", "gap"] satisfies (keyof DuckOptions)[];
export const duckOptions = (d: NonNullable<AddOptions["duck"]>): DuckOptions => (typeof d === "string" || Array.isArray(d) ? { under: d as string | string[] } : d as DuckOptions);
function checkDuck(duck: NonNullable<AddOptions["duck"]>, where: string): void {
  const d = duckOptions(duck), unknown = Object.keys(d).find((k) => !(DUCK_OPTIONS as string[]).includes(k)), names = [d.under].flat();
  if (unknown) throw new MeltorError(`${where}: duck: unknown option "${unknown}". Options: ${DUCK_OPTIONS.join(", ")}`);
  if (!names.length || names.some((n) => typeof n !== "string")) throw new MeltorError(`${where}: duck needs the name of the track with the voice`);
  if (d.depth !== undefined && !(d.depth <= 0 && d.depth >= -60)) throw new MeltorError(`${where}: duck: depth is ${d.depth}: expected -60 to 0 dB`);
  for (const k of ["attack", "release", "gap"] as const) seconds(d[k], `${where}: duck: ${k}`);
}

function seconds(x: number | undefined, what: string, positive = false): void {
  if (x === undefined) return;
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || (positive && x === 0)) throw new MeltorError(`${what} is ${x}: expected ${positive ? "more than 0" : "0 or more"} seconds`);
}
