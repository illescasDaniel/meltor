/**
 * Looks through a whole picture for what a check of the file can't see: black where a clip is missing, a picture that stands
 * still because a source ended, and flashing that can harm people with photosensitive epilepsy. All of these can be meant, so
 * they are warnings. It goes by the brightness of a small copy of every frame.
 */
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { pqToNits } from "./hdr10.ts";
import { lastLines, start } from "./process.ts";
import { short } from "./time.ts";

/** Seconds from the start of the file. */
export interface Stretch { from: number; to: number }
export interface Look {
  /** Black for at least a second. */
  black: Stretch[];
  /** Black for less than a second between two brighter pictures, without a fade: often a gap between two clips. */
  gaps: Stretch[];
  /** The same picture for at least three seconds. */
  still: Stretch[];
  /** More than three flashes in a second on a quarter of the picture or more, the limit of ITU-R BT.1702. */
  flashing: Stretch[];
}

const WIDTH = 160, HEIGHT = 90, PIXELS = WIDTH * HEIGHT;
/** Signals from 0 to 1. A pixel is black below the first; a picture around a gap has at least the second on average. */
const BLACK = 0.05, BRIGHT = 0.1, SAME = 0.012;
const BLACK_SECONDS = 1, STILL_SECONDS = 3;
/** A flash is a change of the light by a tenth of white and back, with the darker side below 0.8. It counts on a quarter of the picture, within three frames. */
const CHANGE = 0.1, DARKER = 0.8, AREA = PIXELS / 4, TOGETHER = 3, MOST = 6;

/** The light of a 10-bit signal, 1 being white: 203 nits in HDR. */
function lightOf(transfer: string): Float32Array {
  const hlg = (v: number) => (1000 * (v <= 0.5 ? (v * v) / 3 : (Math.exp((v - 0.55991073) / 0.17883277) + 0.28466892) / 12) ** 1.2) / 203;
  return Float32Array.from({ length: 1024 }, (_, i) => {
    const v = Math.min(1, Math.max(0, (i - 64) / 876));
    return Math.min(1, transfer === "arib-std-b67" ? hlg(v) : transfer === "smpte2084" ? pqToNits(v) / 203 : v ** 2.4);
  });
}

/** Takes the frames one after another: 10-bit brightness (64 to 940) of 160x90 pixels. */
export class Watcher {
  readonly #fps: number;
  readonly #light: Float32Array;
  readonly #found: Look = { black: [], gaps: [], still: [], flashing: [] };
  #n = 0;
  #black: { from: number; sudden: boolean } | undefined;
  #before = 0;
  readonly #anchor = new Uint16Array(PIXELS);
  #anchorAt = 0;
  #anchorBlack = false;
  /** The brightest or darkest light of each pixel since it last changed its direction. */
  readonly #turn = new Float32Array(PIXELS);
  readonly #up = new Uint8Array(PIXELS).fill(1);
  #ups: number[] = [];
  #downs: number[] = [];
  #lastUp: boolean | undefined;
  #changes: number[] = [];

  constructor(transfer: string, fps: number) { this.#light = lightOf(transfer); this.#fps = fps; }

  add(frame: Uint16Array): void {
    const n = this.#n++, light = this.#light, turn = this.#turn, up = this.#up, anchor = this.#anchor, black = 64 + BLACK * 876, same = SAME * 876;
    let dark = 0, sum = 0, moved = n === 0, ups = 0, downs = 0;
    for (let i = 0; i < PIXELS; i++) {
      const v = frame[i]!, l = light[v & 1023]!, t = turn[i]!;
      if (v < black) dark++;
      sum += v;
      if (!moved && Math.abs(v - anchor[i]!) > same) moved = true;
      if (n === 0) turn[i] = l;
      else if (up[i]) {
        if (l > t) turn[i] = l;
        else if (t - l >= CHANGE && l < DARKER) { downs++; up[i] = 0; turn[i] = l; }
      } else if (l < t) turn[i] = l;
      else if (l - t >= CHANGE && t < DARKER) { ups++; up[i] = 1; turn[i] = l; }
    }
    const isBlack = dark >= PIXELS * 0.99, mean = (sum / PIXELS - 64) / 876;
    if (isBlack) this.#black ??= { from: n, sudden: n > 0 && this.#before >= BRIGHT };
    else if (this.#black) this.#endBlack(n, mean >= BRIGHT);
    this.#before = mean;
    if (moved) { this.#endStill(n); anchor.set(frame); this.#anchorAt = n; this.#anchorBlack = isBlack; }
    this.#flash(n, ups, downs);
  }

  #endBlack(n: number, sudden: boolean): void {
    const b = this.#black!, s = this.#stretch(b.from, n);
    this.#black = undefined;
    if (s.to - s.from >= BLACK_SECONDS) this.#found.black.push(s);
    else if (b.sudden && sudden) this.#found.gaps.push(s);
  }

  #endStill(n: number): void {
    const s = this.#stretch(this.#anchorAt, n);
    if (n && !this.#anchorBlack && s.to - s.from >= STILL_SECONDS) this.#found.still.push(s);
  }

  #flash(n: number, ups: number, downs: number): void {
    for (const [list, count, up] of [[this.#ups, ups, true], [this.#downs, downs, false]] as const) {
      list.push(count);
      if (list.length > TOGETHER) list.shift();
      if (this.#lastUp === up || list.reduce((a, b) => a + b, 0) < AREA) continue;
      list.length = 0;
      this.#lastUp = up;
      this.#changes.push(n);
      while (n - this.#changes[0]! >= this.#fps) this.#changes.shift();
      if (this.#changes.length <= MOST) continue;
      const s = this.#stretch(this.#changes[0]!, n + 1), last = this.#found.flashing.at(-1);
      if (last && last.to >= s.from) last.to = s.to; else this.#found.flashing.push(s);
    }
  }

  #stretch(from: number, to: number): Stretch { return { from: from / this.#fps, to: to / this.#fps }; }

  end(): Look {
    if (this.#black) this.#endBlack(this.#n, false);
    this.#endStill(this.#n);
    return this.#found;
  }
}

/** Decodes the whole picture of `file`: that is most of the time it takes. `fps` and `transfer` as ffprobe gives them. */
export async function look(engine: Engine, file: string, fps: number, transfer: string): Promise<Look> {
  const w = new Watcher(transfer, fps), size = PIXELS * 2;
  const p = start(engine.ffmpeg, ["-v", "error", "-nostdin", "-i", file, "-map", "0:v:0", "-fps_mode", "passthrough", "-vf", `format=yuv420p10le,extractplanes=y,scale=${WIDTH}:${HEIGHT}:flags=area`, "-pix_fmt", "gray10le", "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise<number>((done) => { p.on("close", (c) => done(c ?? 1)); p.on("error", () => done(1)); });
  let err = "", at = 0;
  const frame = Buffer.from(new ArrayBuffer(size));
  p.stderr!.on("data", (d) => { err += d; });
  for await (const chunk of p.stdout! as AsyncIterable<Buffer>) for (let i = 0; i < chunk.length;) {
    const n = chunk.copy(frame, at, i);
    [i, at] = [i + n, at + n];
    if (at === size) { w.add(new Uint16Array(frame.buffer, 0, PIXELS)); at = 0; }
  }
  if (await closed) throw new MeltorError(`looking through ${file} failed:\n${lastLines(err)}`);
  return w.end();
}

/** Is all of this stretch in one of these, or in some that follow each other? */
export function within({ from, to }: Stretch, all: readonly Stretch[]): boolean {
  let at = from;
  for (const s of all.toSorted((a, b) => a.from - b.from)) if (s.from <= at + 1e-3) at = Math.max(at, s.to);
  return at >= to - 1e-3;
}

/** One line for each kind that was found, for people to read. */
export function describeLook({ black, gaps, still, flashing }: Look): string[] {
  const at = (s: Stretch[]) => `${s.slice(0, 5).map(({ from, to }) => `${short(Math.round(from * 100) / 100)}-${short(Math.round(to * 100) / 100)}`).join(", ")} s${s.length > 5 ? ` and ${s.length - 5} more` : ""}`;
  return [
    ...(gaps.length ? [`black for a moment, maybe a gap between two clips: ${at(gaps)}`] : []),
    ...(black.length ? [`black for a second or longer: ${at(black)}`] : []),
    ...(still.length ? [`the picture stands still for 3 s or longer: ${at(still)}`] : []),
    ...(flashing.length ? [`flashing more than three times a second, which can cause seizures: ${at(flashing)}`] : []),
  ];
}
