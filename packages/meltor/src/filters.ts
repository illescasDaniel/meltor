/**
 * MLT filters that work on Meltor's GPU path. Times in keyframes are seconds from the clip's first frame.
 *
 * The movit filters run on the GPU; qtcrop, dropshadow, volume and rnnoise run on the CPU. movit has no HLG curve: its
 * "linear" is the Rec.709 curve, so grade numbers from other editors don't transfer. Fit them against a reference frame.
 */
import { MeltorError } from "./errors.ts";
import { decimal, short } from "./time.ts";
import { checkOptions, expect, isRect, NUMBER, number, RECT, type Rule, SECONDS } from "./video.ts";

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
  /** Only for HLG videos: in an SDR one it is left out. */
  hlg?: true;
  /** One more filter, right after this one. */
  and?: Filter;
}

/**
 * How a value moves from its keyframe to the next one. "linear" is the default, "hold" stays until the next keyframe, and
 * "smooth" is a curve through all keyframes. For the others: In starts slowly, Out ends slowly, and sine, quad, cubic, quart,
 * quint, expo and circ are ever stronger. "back" goes a little too far, "elastic" swings and "bounce" bounces.
 */
export type Easing = "linear" | "hold" | "smooth" | `${(typeof CURVES)[number]}${"In" | "Out" | "InOut"}`;
/**
 * Keyframes: [second, value], counted from the start of the clip. A third entry is the way to the next keyframe, linear without it.
 * They can lie outside the clip, which then shows its part of the movement. Before its start that goes only with linear and hold.
 */
export type Keys<T = number> = readonly (readonly [second: number, value: T, easing?: Easing])[];
export type Rect = readonly [x: number, y: number, width: number, height: number];

/** In the order of MLT's letters for them: sine is a, b and c, quad d, e and f, up to bounce with B, C and D. */
const CURVES = ["sine", "quad", "cubic", "quart", "quint", "expo", "circ", "back", "elastic", "bounce"] as const;
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCD";
/** What MLT wants before the = of a keyframe. */
const MARKS = new Map<string, string>([["linear", ""], ["hold", "|"], ["smooth", "~"], ...CURVES.flatMap((c, i) => ["In", "Out", "InOut"].map((d, k): [string, string] => [c + d, LETTERS[3 * i + k]!]))]);

const rectText = (r: Rect): string => [...r, 1].map(short).join(" ");
const isKeys = <T>(v: T | Keys<T>): v is Keys<T> => Array.isArray(v) && Array.isArray(v[0]);

/** Stops at a value, or a keyframe, that `rule` doesn't take. */
function check<T>(what: string, value: T | Keys<T>, rule: Rule): void {
  if (!isKeys(value)) return expect(what, value, rule);
  for (const k of value) {
    if (!Array.isArray(k)) expect(`${what}: a keyframe`, k, ["[second, value]", () => false]);
    expect(`${what}: the time of a keyframe`, k[0], NUMBER);
    expect(`${what} at ${short(k[0])} s`, k[1], rule);
  }
}

type Key<T> = readonly [frame: number, value: T, easing: Easing];
function keyed<T extends number | Rect>(value: Keys<T>, text: (v: T) => string, clip: ClipSpan): string {
  const keys = value.map(([s, v, easing = "linear"]): Key<T> => {
    if (!MARKS.has(easing)) throw new MeltorError(`unknown easing "${easing}" of the keyframe at ${s} s. There are: ${[...MARKS.keys()].join(", ")}`);
    return [clip.toFrames(s), v, easing];
  });
  return fromStart(keys).map(([f, v, easing]) => `${f}${MARKS.get(easing)}=${text(v)}`).join(";");
}

/** MLT counts a negative frame from the end. So a movement that began before the clip begins with the value it has at frame 0. */
function fromStart<T extends number | Rect>(all: readonly Key<T>[]): readonly Key<T>[] {
  if (all.every(([f]) => f >= 0)) return all;
  // Of two on one frame the later one counts, as in MLT.
  const keys = [...new Map(all.map((k) => [k[0], k])).values()].sort((a, b) => a[0] - b[0]), n = keys.findLastIndex(([f]) => f < 0), [f0, v0, easing] = keys[n]!, rest = keys.slice(n + 1), next = rest[0];
  if (!next) return [[0, v0, "linear"]];
  const [f1, v1, then] = next, cut = f1 > 0 && easing !== "linear" && easing !== "hold";
  // A smooth curve goes by the keyframes on both sides of a part, so the one that is cut off would bend the next part too.
  if (cut || (then === "smooth" && rest.length > 1)) throw new MeltorError(`a keyframe is before the start of the clip, and its movement goes on in the clip as "${cut ? easing : then}". Only "linear" and "hold" can begin before the clip: start this one at 0 s or later`);
  if (f1 === 0) return rest;
  const mix = (a: number, b: number) => a + ((b - a) * -f0) / (f1 - f0);
  return [[0, (easing === "hold" ? v0 : typeof v0 === "number" ? mix(v0, v1 as number) : v0.map((x, i) => mix(x, (v1 as Rect)[i]!))) as T, easing], ...rest];
}

/** Any other MLT filter: its service name and its properties. */
export function custom(service: string, props: Record<string, string | number> = {}): Filter {
  expect("custom: the service", service, ["the name of an MLT filter", (x) => typeof x === "string" && x !== ""]);
  for (const [k, v] of Object.entries(props)) expect(`${service}: ${k}`, v, ["a text or a number", (x) => typeof x === "string" || Number.isFinite(x)]);
  return { service, props: Object.fromEntries(Object.entries(props).map(([k, v]) => [k, typeof v === "number" ? decimal(v) : v])) };
}

/** A little over 1 or below 0 is what is left of a calculation. */
const PART = number("0 to 1", -1e-6, 1 + 1e-6), PIXELS = number("0 or more pixels", 0);
/** In a movement something can grow out of nothing. */
const MOVING: Rule = ["[x, y, width, height] in pixels, with no width or height below 0", (x) => isRect(x)];

/** Size and position, on the GPU. Keeps the aspect ratio unless `distort`. Keyframes make it move. */
export function rect(value: Rect | Keys<Rect>, options: { opacity?: number; distort?: boolean } = {}): Filter {
  const keys = isKeys<Rect>(value) ? value : undefined;
  check<Rect>("rect", value, keys ? MOVING : RECT);
  checkOptions(options, { opacity: PART, distort: ["true or false", (x) => typeof x === "boolean"] }, "rect");
  const rest = { fill: "1", distort: options.distort ? "1" : "0" };
  return {
    service: "movit.rect", props: keys ? (c) => ({ rect: keyed(keys, rectText, c), ...rest }) : { rect: rectText(value as Rect), ...rest },
    // MLT 7.43 takes no notice of the opacity in a rectangle.
    ...(options.opacity === undefined || options.opacity === 1 ? {} : { and: opacity(options.opacity) }),
  };
}

/** 0 (invisible) to 1. */
export function opacity(value: number | Keys): Filter {
  check("opacity", value, PART);
  return { service: "movit.opacity", props: typeof value === "number" ? { opacity: short(value) } : (c) => ({ opacity: keyed(value, decimal, c) }) };
}

/** Fade in over the first `fadeIn` seconds and out over the last `fadeOut` seconds of the clip. In a clip that is shorter, both get shorter. */
export function fade(fadeIn: number, fadeOut: number = fadeIn): Filter {
  expect("fade: in", fadeIn, SECONDS);
  expect("fade: out", fadeOut, SECONDS);
  return {
    service: "movit.opacity",
    props: (c) => {
      const end = c.frames - 1;
      let a = c.toFrames(fadeIn), b = c.toFrames(fadeOut);
      if (a + b > end) { a = Math.round((end * a) / (a + b)); b = b && end - a; }
      const keys = [...(a > 0 ? [[0, 0], [a, 1]] : [[0, 1]]), ...(b > 0 ? [...(a === end - b ? [] : [[end - b, 1]]), [end, 0]] : [])] as [number, number][];
      return { opacity: keys.map(([f, v]) => `${f}=${v}`).join(";") };
    },
  };
}

type Rgb = number | readonly [r: number, g: number, b: number];

/** Colour correction, with one number or [r, g, b] each. Defaults, which change nothing: lift 0, gamma 1, gain 1. */
export function liftGammaGain(options: { lift?: Rgb; gamma?: Rgb; gain?: Rgb } = {}): Filter {
  const three: Rule = ["a number or [r, g, b]", (x) => Number.isFinite(x) || (Array.isArray(x) && x.length === 3 && x.every(Number.isFinite))];
  checkOptions(options, { lift: three, gamma: three, gain: three }, "liftGammaGain");
  const { lift = 0, gamma = 1, gain = 1 } = options;
  const rgb = (name: string, v: Rgb) => {
    const all = typeof v === "number" ? [v, v, v] : v;
    return Object.fromEntries(["r", "g", "b"].map((c, i) => [`${name}_${c}`, all[i]!.toFixed(4)]));
  };
  return { service: "movit.lift_gamma_gain", props: { ...rgb("lift", lift), ...rgb("gamma", gamma), ...rgb("gain", gain) } };
}

/**
 * A look from a 3D colour table, a .cube file of up to 129 points a side. It gets the colours of the video as they are: Rec.709,
 * or HLG in an HLG video, so a table made for SDR doesn't fit one that is HLG. A relative path starts at the video file.
 */
export function lut(path: string): Filter {
  expect("lut: the path", path, ["a .cube file", (x) => typeof x === "string" && x !== ""]);
  return { service: "avfilter.lut3d", props: { "av.file": path, "av.interp": "tetrahedral" } };
}

/** 0 is grey, 1 changes nothing. */
export const saturation = (value: number): Filter => {
  expect("saturation", value, NUMBER);
  return { service: "movit.saturation", props: { saturation: value.toFixed(4) } };
};

/**
 * For sRGB images in an HLG video: movit maps sRGB white near the HLG peak; this gain puts it at BT.2408 reference white.
 * Meltor adds it to images by itself (see `color` in the clip options). In an SDR video it does nothing.
 */
export const graphicsWhite = (gain = 0.587): Filter => ({ ...liftGammaGain({ gain }), hlg: true });

/** Cuts pixels off the edges of the source. */
export function crop(px: { left?: number; right?: number; top?: number; bottom?: number }): Filter {
  checkOptions(px, { left: PIXELS, right: PIXELS, top: PIXELS, bottom: PIXELS }, "crop");
  return custom("crop", { left: px.left ?? 0, right: px.right ?? 0, top: px.top ?? 0, bottom: px.bottom ?? 0 });
}

/** Rounded corners with a radius in pixels, for a layer placed at `r` (put it right after `rect(r)`). At most, the shorter sides become half circles. */
export function roundedCorners(r: Rect, radius: number): Filter {
  expect("roundedCorners: the rectangle", r, RECT);
  expect("roundedCorners: the radius", radius, PIXELS);
  // MLT counts it in halves of the shorter side.
  return { service: "qtcrop", props: { rect: rectText(r), radius: Math.min(1, (2 * radius) / Math.min(r[2], r[3])).toFixed(4), color: "#00000000" } };
}

/** A shadow under the layer. `color` is #AARRGGBB or #RRGGBB, the others are pixels. Defaults: "#8c000000", radius 45, x 0, y 24. */
export function dropShadow(options: { color?: string; radius?: number; x?: number; y?: number } = {}): Filter {
  checkOptions(options, { color: ["#AARRGGBB or #RRGGBB", (x) => typeof x === "string" && /^#([\da-f]{2})?[\da-f]{6}$/i.test(x)], radius: PIXELS, x: NUMBER, y: NUMBER }, "dropShadow");
  const { color = "#8c000000", radius = 45, x = 0, y = 24 } = options;
  return custom("dropshadow", { color, radius: short(radius), x: short(x), y: short(y) });
}

/** Gain in dB, fixed or keyframed. */
export function volume(db: number | Keys): Filter {
  if (!(isKeys(db) ? db : [[0, db]]).every((k) => Array.isArray(k) && k.slice(0, 2).every(Number.isFinite))) throw new MeltorError(`volume is ${typeof db === "number" ? db : JSON.stringify(db)}: expected a number of dB, or keyframes such as [[0, -60], [1, 0]]`);
  return { service: "volume", props: typeof db === "number" ? { level: short(db) } : (c) => ({ level: keyed(db, decimal, c) }) };
}

/** Noise reduction for voices, 0 to 1, default 0.3. It delays the sound by 20 to 40 ms, depending on the frame rate: `voice()` makes up for that, a filter on its own does not. */
export function denoise(mix = 0.3): Filter {
  if (!(typeof mix === "number" && mix >= 0 && mix <= 1)) throw new MeltorError(`denoise is ${mix}: expected 0 to 1`);
  return { service: "rnnoise", props: { mix: short(mix) } };
}
