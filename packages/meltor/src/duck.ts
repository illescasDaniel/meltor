/**
 * Music that goes down while someone speaks. The voice is measured once, before the render, so the music can start to go
 * down ahead of it, and stays down in the pauses between sentences. The result is a few ordinary volume keyframes, which
 * Shotcut shows and changes like any others.
 */
import type { Engine } from "./engine.ts";
import type { ClipSpan, Filter } from "./filters.ts";
import { soundFrom } from "./media.ts";
import { must } from "./process.ts";
import type { Rate } from "./time.ts";

/** Lower the sound of a clip while there is speech on other tracks. */
export interface DuckOptions {
  /** The track or tracks with the voice: made by voice(), audio() or track(). */
  under: string | readonly string[];
  /** How much, in dB. Default -8. */
  depth?: number;
  /** Seconds it takes to go down, before the first word. Default 0.25. */
  attack?: number;
  /** Seconds it takes to come back after the last word. Default 0.6. */
  release?: number;
  /** It stays down in pauses up to this long, in seconds. Default 1. */
  gap?: number;
}
export const DUCK = { depth: -8, attack: 0.25, release: 0.6, gap: 1 } as const;

/** Frames of the timeline, [first, end). */
export type Speech = readonly [from: number, to: number];

const RATE = 8000;
/** Speech is louder than this below the loud parts of its clip, in dB, and louder than -50 dBFS. A shorter sound than this, in seconds, is a click. */
const BELOW = 22, FLOOR = -50, CLICK = 0.08;
/** How many frames in clicks the loudest moments of a clip have at least: this many times the length of one click. */
const SURE = 4;

/** In which frames of a file, counted from frame `from`, there is speech. Any sound that is as loud counts. */
export async function speechIn(engine: Engine, path: string, from: number, frames: number, [num, den]: Rate, speed = 1): Promise<Speech[]> {
  const fps = num / den, { seek, filter } = soundFrom((from / fps) * speed);
  const { stdout } = await must(`reading the sound of ${path}`, engine.ffmpeg, ["-v", "error", "-nostdin", ...seek, "-i", path, "-map", "0:a:0", "-t", String((frames / fps) * speed), "-af", `${filter},highpass=f=100`,
    "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"]);
  return speechOf(new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~3))), frames, (RATE / fps) * speed, Math.max(1, Math.round(CLICK * fps)));
}

/** `size`: samples of a frame. */
export function speechOf(samples: Float32Array, frames: number, size: number, shortest: number): Speech[] {
  const db = Array.from({ length: frames }, (_, k) => {
    const part = samples.subarray(Math.round(k * size), Math.round((k + 1) * size));
    return part.length ? 10 * Math.log10(part.reduce((s, x) => s + x * x, 0) / part.length + 1e-12) : -120;
  });
  // The loud level is that of the frames near the loudest ones, so a few words in a long and quiet clip count, and its noise doesn't.
  const level = db.toSorted((a, b) => b - a), top = level[Math.min(shortest * SURE, Math.floor(frames * 0.05))] ?? -120, near = level.filter((x) => x > top - BELOW);
  const loud = near[Math.floor(near.length * 0.05)] ?? -120, least = Math.max(loud - BELOW, FLOOR), out: Speech[] = [];
  let from = -1;
  for (let k = 0; k <= frames; k++) {
    if (k < frames && db[k]! > least) { if (from < 0) from = k; continue; }
    if (from >= 0 && k - from >= shortest) out.push([from, k]);
    from = -1;
  }
  return out;
}

/** A clip that is turned down this far, in dB, is not heard. */
const MUTE = -60;

/** The parts of a clip that its volume filters leave to hear. Between two keyframes, the louder one counts. */
export function audible(filters: readonly Filter[], clip: ClipSpan): Speech[] {
  const levels = filters.filter((f) => f.service === "volume").map((f) => (typeof f.props === "function" ? f.props(clip) : f.props)["level"] ?? "0").map((text) => {
    const keys = [...text.matchAll(/(?:^|;)(\d+)([^=;]*)=([^;]*)/g)].map(([, at, mark, db]) => ({ at: Number(at), hold: mark === "|", db: Number(db) }));
    if (!keys.length) return () => (text.includes("=") ? 0 : Number(text)); // times that aren't frames: it counts as heard
    return (frame: number) => {
      const i = keys.findIndex((k) => k.at > frame), before = keys.at(i < 0 ? -1 : i - 1)!;
      return i < 0 || before.at === frame || (i && before.hold) ? before.db : i ? Math.max(before.db, keys[i]!.db) : keys[0]!.db;
    };
  });
  const out: [number, number][] = [];
  for (let k = 0; k < clip.frames; k++) {
    if (levels.reduce((sum, level) => sum + level(k), 0) <= MUTE) continue;
    if (out.at(-1)?.[1] === k) out.at(-1)![1]++; else out.push([k, k + 1]);
  }
  return out;
}

/** The volume of a clip that is at `start` on the timeline for `frames` frames. Undefined where nobody speaks. */
export function duck(speech: readonly Speech[], start: number, frames: number, fps: number, o: Omit<DuckOptions, "under">): Filter | undefined {
  const { depth, attack, release, gap } = { ...DUCK, ...o }, [a, r] = [Math.max(1, Math.round(attack * fps)), Math.max(1, Math.round(release * fps))], pause = Math.max(Math.round(gap * fps), a + r);
  const parts: [number, number][] = [];
  for (const [from, to] of speech.toSorted((x, y) => x[0] - y[0])) {
    const last = parts.at(-1);
    if (last && from - last[1] <= pause) last[1] = Math.max(last[1], to); else parts.push([from, to]);
  }
  // The whole curve on the timeline, then what the clip shows of it, with keyframes on its first and last frame.
  const curve = parts.flatMap(([from, to]): [number, number][] => [[from - a, 0], [from, depth], [to, depth], [to + r, 0]]), end = start + frames - 1;
  const at = (f: number): number => {
    const i = curve.findIndex(([x]) => x >= f), [x1, y1] = curve[i] ?? [0, 0], [x0, y0] = curve[i - 1] ?? [x1, 0];
    return i < 0 ? 0 : i === 0 ? (x1 === f ? y1 : 0) : y0 + ((y1 - y0) * (f - x0)) / (x1 - x0);
  };
  const keys = new Map<number, number>([[start, at(start)], ...curve.filter(([f]) => f > start && f < end), [end, at(end)]]);
  if ([...keys.values()].every((v) => v === 0)) return undefined;
  return { service: "volume", props: { level: [...keys].map(([f, v]) => `${f - start}=${Number(v.toFixed(2))}`).join(";") } };
}
