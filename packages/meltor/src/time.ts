/** Frame rate as an exact fraction: [60000, 1001] is 59.94. */
export type Rate = readonly [num: number, den: number];

const NTSC: Record<string, Rate> = {
  "23.976": [24000, 1001], "23.98": [24000, 1001], "29.97": [30000, 1001], "47.952": [48000, 1001], "59.94": [60000, 1001], "119.88": [120000, 1001],
};

export function rate(fps: number | Rate): Rate {
  if (typeof fps !== "number") {
    if (!(fps[0] > 0 && fps[1] > 0)) throw new RangeError(`fps [${fps}]: expected two positive integers`);
    return fps;
  }
  const known = NTSC[String(fps)];
  if (known) return known;
  if (Number.isInteger(fps) && fps > 0) return [fps, 1];
  throw new RangeError(`fps ${fps}: use a whole number, 23.976, 29.97, 59.94 or a fraction such as [60000, 1001]`);
}

/** Round to the nearest integer, halves to the even one, as Python does (pymlt-gpu's projects keep their frame numbers). */
export function roundEven(x: number): number {
  const f = Math.floor(x), d = x - f;
  if (d !== 0.5) return Math.round(x);
  return f % 2 === 0 ? f : f + 1;
}

export const toFrames = (seconds: number, [n, d]: Rate): number => roundEven((seconds * n) / d);
export const toSeconds = (frames: number, [n, d]: Rate): number => (frames * d) / n;

/** At most six significant digits, no trailing zeros (C's %g for the sizes a project uses). */
export const short = (x: number): string => String(Number(x.toPrecision(6)));
