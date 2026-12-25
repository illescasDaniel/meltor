/**
 * MLT filters that work on Meltor's GPU path. Times in keyframes are seconds from the clip's first frame.
 *
 * The movit filters run on the GPU; qtcrop, dropshadow, volume and rnnoise run on the CPU. movit has no HLG curve: its
 * "linear" is the Rec.709 curve, so grade numbers from other editors don't transfer. Fit them against a reference frame.
 */
import { short } from "./time.ts";

/** What a filter can know about the clip it is on. */
export interface ClipSpan {
  /** Length of the clip in frames. */
  frames: number;
  /** Seconds to whole frames at the video's frame rate. */
  toFrames(seconds: number): number;
}

export interface Filter {
  /** MLT service, e.g. "movit.rect". `meltor --check` checks its properties against MLT's own metadata. */
  service: string;
  props: Record<string, string> | ((clip: ClipSpan) => Record<string, string>);
}

/** Keyframes: [second, value] pairs, counted from the start of the clip, linear in between. */
export type Keys<T = number> = readonly (readonly [second: number, value: T])[];
export type Rect = readonly [x: number, y: number, width: number, height: number];

const num = (x: number): string => String(x);
const rectText = (r: Rect, opacity = 1): string => [...r, opacity].map(short).join(" ");
const isKeys = <T>(v: T | Keys<T>): v is Keys<T> => Array.isArray(v) && Array.isArray(v[0]);

function keyed<T>(value: Keys<T>, text: (v: T) => string, clip: ClipSpan): string {
  return value.map(([s, v]) => `${clip.toFrames(s)}=${text(v)}`).join(";");
}

/** Any other MLT filter: its service name and its properties. */
export const custom = (service: string, props: Record<string, string | number> = {}): Filter => ({
  service, props: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, String(v)])),
});

/** Size and position, on the GPU. Keeps the aspect ratio unless `distort`. Keyframes make it move. */
export function rect(value: Rect | Keys<Rect>, options: { opacity?: number; distort?: boolean } = {}): Filter {
  const rest = { fill: "1", distort: options.distort ? "1" : "0" };
  if (isKeys<Rect>(value as Rect | Keys<Rect>)) return { service: "movit.rect", props: (c) => ({ rect: keyed(value as Keys<Rect>, (r) => rectText(r, options.opacity), c), ...rest }) };
  return { service: "movit.rect", props: { rect: rectText(value as Rect, options.opacity), ...rest } };
}

/** 0 (invisible) to 1. */
export function opacity(value: number | Keys): Filter {
  return { service: "movit.opacity", props: typeof value === "number" ? { opacity: short(value) } : (c) => ({ opacity: keyed(value, num, c) }) };
}

/** Fade in over the first `fadeIn` seconds and out over the last `fadeOut` seconds of the clip. */
export function fade(fadeIn: number, fadeOut: number = fadeIn): Filter {
  return {
    service: "movit.opacity",
    props: (c) => {
      const a = c.toFrames(fadeIn), b = c.toFrames(fadeOut), end = c.frames - 1;
      const keys = [...(a > 0 ? [[0, 0], [a, 1]] : [[0, 1]]), ...(b > 0 ? [[end - b, 1], [end, 0]] : [])] as [number, number][];
      return { opacity: keys.map(([f, v]) => `${f}=${v}`).join(";") };
    },
  };
}

type Rgb = number | readonly [r: number, g: number, b: number];

/** Colour correction, with one number or [r, g, b] each. Defaults, which change nothing: lift 0, gamma 1, gain 1. */
export function liftGammaGain({ lift = 0, gamma = 1, gain = 1 }: { lift?: Rgb; gamma?: Rgb; gain?: Rgb } = {}): Filter {
  const rgb = (name: string, v: Rgb) => {
    const all = typeof v === "number" ? [v, v, v] : v;
    return Object.fromEntries(["r", "g", "b"].map((c, i) => [`${name}_${c}`, all[i]!.toFixed(4)]));
  };
  return { service: "movit.lift_gamma_gain", props: { ...rgb("lift", lift), ...rgb("gamma", gamma), ...rgb("gain", gain) } };
}

/** 0 is grey, 1 changes nothing. */
export const saturation = (value: number): Filter => ({ service: "movit.saturation", props: { saturation: value.toFixed(4) } });

/**
 * For sRGB images in an HLG video: movit maps sRGB white near the HLG peak; this gain puts it at BT.2408 reference white.
 * Meltor adds it to images by itself (see `color` in the clip options).
 */
export const graphicsWhite = (gain = 0.587): Filter => liftGammaGain({ gain });

/** Cuts pixels off the edges of the source. */
export const crop = (px: { left?: number; right?: number; top?: number; bottom?: number }): Filter =>
  custom("crop", { left: px.left ?? 0, right: px.right ?? 0, top: px.top ?? 0, bottom: px.bottom ?? 0 });

/** Rounded corners for a layer placed at `r` (put it right after `rect(r)`). */
export const roundedCorners = (r: Rect, radius: number): Filter => ({
  service: "qtcrop", props: { rect: rectText(r), radius: (radius / Math.min(r[2], r[3])).toFixed(4), color: "#00000000" },
});

/** A shadow under the layer. `color` is #AARRGGBB, the others are pixels. Defaults: "#8c000000", radius 45, x 0, y 24. */
export const dropShadow = ({ color = "#8c000000", radius = 45, x = 0, y = 24 } = {}): Filter =>
  custom("dropshadow", { color, radius: short(radius), x: short(x), y: short(y) });

/** Gain in dB, fixed or keyframed. */
export function volume(db: number | Keys): Filter {
  return { service: "volume", props: typeof db === "number" ? { level: short(db) } : (c) => ({ level: keyed(db, num, c) }) };
}

/** Noise reduction for voices, 0 to 1, default 0.3. It delays the sound by 2 frames: `voice()` makes up for that, a filter on its own does not. */
export const denoise = (mix = 0.3): Filter => ({ service: "rnnoise", props: { mix: short(mix) } });
