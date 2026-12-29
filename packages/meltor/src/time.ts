/** Frame rate as an exact fraction: [60000, 1001] is 59.94. */
export type Rate = readonly [num: number, den: number];

const NTSC: Record<string, Rate> = {
  "23.976": [24000, 1001], "23.98": [24000, 1001], "29.97": [30000, 1001], "47.952": [48000, 1001], "59.94": [60000, 1001], "119.88": [120000, 1001],
};

export function rate(fps: number | Rate): Rate {
  if (typeof fps !== "number") {
    if (!Array.isArray(fps) || fps.length !== 2 || fps.some((x) => !Number.isInteger(x) || x < 1)) throw new RangeError(`fps ${JSON.stringify(fps)}: expected two whole numbers above 0, such as [60000, 1001]`);
    return fps;
  }
  // Also when it is written with more digits, as v.fps and 24000 / 1001 are.
  const known = NTSC[String(fps)] ?? Object.values(NTSC).find(([n, d]) => Math.abs(n / d - fps) < 5e-4);
  if (known) return known;
  if (Number.isInteger(fps) && fps > 0) return [fps, 1];
  throw new RangeError(`fps ${fps}: use a whole number, 23.976, 29.97, 59.94 or a fraction such as [60000, 1001]`);
}

/** The frame rate of a file whose frames are shown one by one at `speed`: the simplest fraction that stays right for hours. */
export function rateAt([n, d]: Rate, speed: number): Rate {
  const x = n / (d * speed);
  let [a, b, c, e, rest] = [1, 0, Math.floor(x), 1, x]; // continued fractions
  while (Math.abs(c / e / x - 1) > 1e-10) { rest = 1 / (rest - Math.floor(rest)); const k = Math.floor(rest); [a, b, c, e] = [c, e, k * c + a, k * e + b]; }
  return [c, e];
}

/**
 * Round to the nearest integer, halves to the even one. Another rule would move clips of existing videos by a frame. What is a
 * half up to the last digits is one too: seconds that are added up have to give the frame of the same second written down.
 */
export function roundEven(x: number): number {
  const f = Math.floor(x), d = x - f;
  if (Math.abs(d - 0.5) > 1e-6) return Math.round(x);
  return f % 2 === 0 ? f : f + 1;
}

export const toFrames = (seconds: number, [n, d]: Rate): number => roundEven((seconds * n) / d);
export const toSeconds = (frames: number, [n, d]: Rate): number => (frames * d) / n;

/** A number as text, always without an exponent: MLT's rectangles have none. */
export function decimal(x: number): string {
  const s = String(x);
  return /e-/.test(s) ? x.toFixed(12).replace(/\.?0+$/, "").replace(/^-0$/, "0") : s;
}
/** At most six significant digits, no trailing zeros. */
export const short = (x: number): string => decimal(Number(x.toPrecision(6)));
