/**
 * The .mlt writer. Everything here is in whole frames; `video()` is the friendly layer above it.
 *
 * What it takes care of (each one cost a broken render to find):
 * - producers start at in=0 and the cut lives only on the playlist entry, or MLT applies the in-point twice;
 * - media producers get length, eof=pause, seekable and shotcut:skipConvert, or GPU composites render black;
 * - Shotcut's track layout: the bottom track's movit.overlay is disabled, higher tracks composite onto track 1, and every
 *   track has a `mix`;
 * - a producer ends on its source's last frame, or melt crashes when a render starts on a held frame after it (extendHeld in
 *   render.ts moves that end, where keyframes need it and the engine can);
 * - audio tracks are hidden from the picture and audio producers drop their video stream;
 * - voice() makes up for rnnoise's 2-frame delay and crossfades the cuts at constant power on two alternating tracks.
 */
import type { ClipSpan, Filter } from "./filters.ts";
import { denoise as denoiseFilter } from "./filters.ts";
import { type Rate, short, toFrames, toSeconds } from "./time.ts";
import { type Element, element, formatXml, property } from "./xml.ts";

const MLT_VERSION = "7.43.0";
const DENOISE_DELAY = 2; // frames, measured on MLT 7.43 at 59.94 fps

export interface Entry {
  path: string;
  /** First frame on the timeline. */
  start: number;
  frames: number;
  /** First frame read from the source. */
  from?: number;
  filters?: readonly Filter[];
  image?: boolean;
  /** Frames the source has. A longer clip stays on the last one. */
  sourceFrames?: number;
  /** 2: twice as fast. `from` and `sourceFrames` then count frames of the clip at this speed. The pitch of the sound stays. */
  speed?: number;
  /** Keep the source's sound / picture. Default: what the track is for. */
  audio?: boolean;
  video?: boolean;
}

interface Placed { start: number; producer: string; a: number; b: number }
export interface ProjectTrack { name: string; kind: "video" | "audio"; entries: Placed[] }

export interface Cut {
  path: string;
  start: number;
  end: number;
  from: number;
  /** Speech without noise, such as a plugin's: it gets no noise reduction. */
  clean?: boolean;
}
export interface VoiceOptions {
  /** Noise reduction, 0 (off) to 1. Default 0.3. */
  denoise?: number;
  /** Frames of overlap at each cut, half on each side, where the sources have that much spare material. Default 4. */
  crossfade?: number;
  /** Frames of the fade at the start of the first cut and at the end of the last one. Default 4 and 8. */
  fadeIn?: number;
  fadeOut?: number;
  /** MLT filters for every cut, after the noise reduction. */
  filters?: readonly Filter[];
}

export interface ProjectOptions { width: number; height: number; fps: Rate; hlg: boolean; title?: string }

/** Writes an .mlt project, in whole frames. video() is easier; this is for programs that make projects themselves. */
export class Project {
  readonly width: number;
  readonly height: number;
  readonly fps: Rate;
  readonly hlg: boolean;
  readonly title: string;
  readonly tracks: ProjectTrack[] = [];
  /** Gain on the whole mix, in dB. */
  gain = 0;
  #producers: Element[] = [];

  constructor({ width, height, fps, hlg, title = "Meltor project" }: ProjectOptions) {
    [this.width, this.height, this.fps, this.hlg, this.title] = [width, height, fps, hlg, title];
  }

  toFrames(seconds: number): number { return toFrames(seconds, this.fps); }
  toSeconds(frames: number): number { return toSeconds(frames, this.fps); }

  /** Video tracks stack in the order they are made: the first is the bottom layer. */
  track(name: string, kind: "video" | "audio"): ProjectTrack {
    if (this.tracks.some((t) => t.name === name)) throw new RangeError(`track "${name}" exists`);
    const t: ProjectTrack = { name, kind, entries: [] };
    this.tracks.push(t);
    return t;
  }

  add(track: ProjectTrack, e: Entry): void {
    if (!(e.frames > 0)) throw new RangeError(`${e.path}: shorter than one frame`);
    const a = e.image ? 0 : (e.from ?? 0), b = a + e.frames - 1, id = `p${this.#producers.length + 1}`;
    const speed = e.speed ?? 1, warped = speed !== 1;
    if (!(speed > 0) || (warped && e.image)) throw new RangeError(`${e.path}: speed ${speed}`);
    // As Shotcut writes it.
    const props: Record<string, string> = warped ? { resource: `${speed}:${e.path}`, mlt_service: "timewarp", warp_speed: String(speed), warp_resource: e.path, warp_pitch: "1" }
      : { resource: e.path, mlt_service: e.image ? "qimage" : "avformat-novalidate" };
    Object.assign(props, e.image ? { length: String(e.frames + 1), ttl: "1" }
      : { length: "999999", eof: "pause", seekable: "1", "shotcut:skipConvert": "1" });
    if (!(e.audio ?? track.kind === "audio")) props["audio_index"] = "-1";
    if (!(e.video ?? track.kind === "video")) props["video_index"] = "-1";
    const span: ClipSpan = { frames: e.frames, toFrames: (s) => this.toFrames(s) };
    this.#producers.push(element("producer", { id, in: "0", out: String(Math.min(b, (e.sourceFrames ?? Infinity) - 1)) }, [
      ...props_(props),
      ...(e.filters ?? []).map((f, i) => element("filter", { id: `${id}f${i}` },
        props_({ ...(typeof f.props === "function" ? f.props(span) : f.props), in: String(a), out: String(b), mlt_service: f.service }))),
    ]));
    track.entries.push({ start: e.start, producer: id, a, b });
  }

  /** Voice cuts with constant-power crossfades, on the tracks `<name>-a` and `<name>-b`. */
  voice(name: string, cuts: readonly Cut[], { denoise: noise = 0.3, crossfade = 4, fadeIn = 4, fadeOut = 8, filters = [] }: VoiceOptions = {}): void {
    const tracks = [this.track(`${name}-a`, "audio"), this.track(`${name}-b`, "audio")] as const;
    cuts.forEach((c, i) => {
      const denoise = c.clean ? 0 : noise, first = i === 0, last = i === cuts.length - 1;
      // A source without spare material before the cut starts right on it.
      const pre = first ? 0 : Math.min(Math.floor(crossfade / 2), c.from), post = last ? 0 : Math.floor(crossfade / 2);
      const start = c.start - pre, length = c.end + post - start, delay = denoise ? DENOISE_DELAY : 0;
      const shift = Math.min(delay, start); // the first clip can't start before 0: it reads later instead
      const frames = length + shift, from = c.from - pre + delay - shift;
      const fin = first ? fadeIn : crossfade, fout = last ? fadeOut : crossfade;
      const keys = [...(shift ? ["0=-60"] : []),
        ...steps(fin).map((k) => `${shift + k}=${fadeDb(k, fin, true)}`),
        ...steps(fout).map((k) => `${frames - 1 - fout + k}=${fadeDb(k, fout, false)}`)];
      this.add(tracks[i % 2]!, {
        path: c.path, start: start - shift, frames, from, audio: true, video: false,
        filters: [...(denoise ? [denoiseFilter(denoise)] : []), ...filters, { service: "volume", props: { level: keys.join(";") } }],
      });
    });
  }

  /** Frames of the whole timeline. */
  get length(): number {
    const ends = this.tracks.flatMap((t) => t.entries.map((e) => e.start + e.b - e.a + 1));
    if (!ends.length) throw new RangeError("the video is empty");
    return Math.max(...ends);
  }

  toXml(): string {
    const { width: w, height: h, fps: [fn, fd] } = this, n = this.length, g = gcd(w, h), last = String(n - 1);
    if (this.tracks[0]?.kind !== "video" && this.tracks.some((t) => t.kind === "video")) throw new RangeError("make the bottom video track before any audio track");
    const root = element("mlt", { LC_NUMERIC: "C", version: MLT_VERSION, title: this.title, producer: "main_bin" }, [
      element("profile", {
        description: `${w}x${h} ${fn}/${fd}${this.hlg ? " HLG" : ""}`, width: String(w), height: String(h), progressive: "1",
        sample_aspect_num: "1", sample_aspect_den: "1", display_aspect_num: String(w / g), display_aspect_den: String(h / g),
        frame_rate_num: String(fn), frame_rate_den: String(fd), colorspace: this.hlg ? "2020" : "709",
      }),
      element("playlist", { id: "main_bin" }, [property("xml_retain", "1")]),
      element("producer", { id: "black", in: "0", out: last },
        props_({ length: String(n), resource: "0", mlt_service: "color", mlt_image_format: "rgba", "set.test_audio": "0" })),
      element("playlist", { id: "background" }, [element("entry", { producer: "black", in: "0", out: last })]),
      ...this.#producers,
      ...this.tracks.map((t) => this.#playlist(t)),
    ]);
    const tractor = element("tractor", { id: "tractor0", in: "0", out: last }, [
      ...props_({ shotcut: "1", "shotcut:projectAudioChannels": "2", "shotcut:processingMode": "Linear10GpuCpu",
        ...(this.hlg ? { "shotcut:colorTransfer": "arib-std-b67" } : {}) }),
      element("track", { producer: "background" }),
      ...this.tracks.map((t) => element("track", { producer: `pl-${t.name}`, ...(t.kind === "audio" ? { hide: "video" } : {}) })),
    ]);
    this.tracks.forEach((t, i) => {
      const b = String(i + 1);
      tractor.children.push(element("transition", {}, props_({ a_track: "0", b_track: b, mlt_service: "mix", always_active: "1", sum: "1" })));
      if (t.kind === "video") tractor.children.push(element("transition", {},
        props_({ a_track: i === 0 ? "0" : "1", b_track: b, mlt_service: "movit.overlay", disable: i === 0 ? "1" : "0" })));
    });
    if (this.gain) tractor.children.push(element("filter", {}, props_({ mlt_service: "volume", level: this.gain.toFixed(2) })));
    root.children.push(tractor);
    return formatXml(root);
  }

  #playlist(t: ProjectTrack): Element {
    const list = element("playlist", { id: `pl-${t.name}` }, props_({ "shotcut:name": t.name, ...(t.kind === "audio" ? { "shotcut:audio": "1" } : {}) }));
    let at = 0;
    for (const e of t.entries.toSorted((x, y) => x.start - y.start)) {
      if (e.start < at) throw new RangeError(`track "${t.name}": two clips overlap at ${short(this.toSeconds(e.start))} s (the first ends at ${short(this.toSeconds(at))} s)`);
      if (e.start > at) list.children.push(element("blank", { length: String(e.start - at) }));
      list.children.push(element("entry", { producer: e.producer, in: String(e.a), out: String(e.b) }));
      at = e.start + e.b - e.a + 1;
    }
    return list;
  }
}

const props_ = (p: Record<string, string>): Element[] => Object.entries(p).map(([k, v]) => property(k, v));
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const steps = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i);

/** Volume in dB at frame k of an n-frame constant-power fade; -60 stands for silence. */
export function fadeDb(k: number, n: number, fadeIn: boolean): number {
  const x = n ? (k / n) * (Math.PI / 2) : Math.PI / 2, g = fadeIn ? Math.sin(x) : n ? Math.cos(x) : 1;
  return g > 1e-3 ? Number((20 * Math.log10(g)).toFixed(2)) : -60;
}
