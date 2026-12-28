/**
 * The steps every sound goes through: melt mixes it to a WAV, the gain and the peak limit are worked out, it becomes Opus,
 * and it is put beside a picture that is copied. render.ts and sound.ts use them.
 */
import { existsSync } from "node:fs";
import { open, readFile, rm } from "node:fs/promises";
import { dirname, extname } from "node:path";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { bytes, defaultMemoryMax, startMelt } from "./melt.ts";
import { lastLines, must } from "./process.ts";
import type { RenderSettings } from "./render.ts";
import { loudness } from "./verify.ts";

type Log = (line: string) => void;
/** The settings that decide the sound; the other ones of a render are about the picture. */
export type SoundSettings = Pick<RenderSettings, "lufs" | "peak" | "abitrate" | "memoryMax" | "decoderThreads" | "frames">;

export interface SoundPlan {
  lufs: number | null;
  peak: number | null;
  abitrate: string;
  memoryMax: string;
  decoderThreads: number;
  frames: readonly [number, number] | undefined;
}

/** The lowest limit FFmpeg's limiter takes, in dBFS. */
const LOWEST = -24;

export function planSound(s: SoundSettings): SoundPlan {
  const lufs = s.lufs === undefined ? -14 : s.lufs, memoryMax = s.memoryMax ?? defaultMemoryMax();
  if (bytes(memoryMax) === undefined && memoryMax !== "infinity") throw new MeltorError(`memory cap "${memoryMax}": expected a size such as 20G`);
  if (s.peak != null && !(s.peak >= LOWEST && s.peak <= 0)) throw new MeltorError(`peak ${s.peak}: expected ${LOWEST} to 0 dBFS, or off`);
  // Sound that is to be left alone is not limited either, unless a limit is asked for.
  return { lufs, peak: s.peak === undefined ? (lufs === null ? null : -1) : s.peak, abitrate: s.abitrate ?? "320k", memoryMax, decoderThreads: s.decoderThreads ?? 2, frames: s.frames };
}

/** Seconds that are mixed before a range and cut off again. */
const BEFORE = 5;
/**
 * The frames that are mixed for a range. The noise reduction starts with silence and needs a while to know the noise, so a
 * range has the sound it has in the whole video only when the mix starts before it.
 */
export const mixedFrames = (range: SoundPlan["frames"], fps: number): SoundPlan["frames"] => range && [Math.max(0, range[0] - Math.ceil(BEFORE * fps)), range[1]];

/**
 * Starts mixing the sound of `mlt`, a copy made for melt. It needs no graphics card. `stop` is for the end, also after an error.
 * The WAV has 32-bit float samples, so a mix above 0 dBFS is not cut off before the gain, and can be larger than 4 GB (RF64).
 */
export async function startMix(engine: Engine, mlt: string, wav: string, log: string, plan: SoundPlan, fps: number): Promise<{ done(): Promise<void>; stop(): Promise<void> }> {
  const fd = await open(log, "w"), window = mixedFrames(plan.frames, fps), early = window ? plan.frames![0] - window[0] : 0, mixed = early ? `${wav}.mixed.wav` : wav;
  const melt = startMelt(engine, [mlt, ...(window ? [`in=${window[0]}`, `out=${window[1]}`] : []), "-consumer", `avformat:${mixed}`, "video_off=1", "vn=1", "acodec=pcm_f32le", "rf64=auto", "ar=48000", "channels=2"],
    { log: fd.fd, cwd: dirname(mlt), memoryMax: plan.memoryMax, decoderThreads: plan.decoderThreads });
  const ended = new Promise<number>((done) => { melt.on("close", (c) => done(c ?? 1)); melt.on("error", () => done(1)); });
  return {
    done: async () => {
      try {
        if (await ended || !existsSync(mixed)) throw new MeltorError(`the sound could not be rendered. Log: ${log}\n${lastLines((await readFile(log, "latin1")).replace(/\r/g, "\n"), 5)}`);
        if (early) await must("cutting the sound", engine.ffmpeg, ["-v", "error", "-nostdin", "-y", "-i", mixed, "-af", `atrim=start_sample=${Math.round((early / fps) * 48000)}`, "-c:a", "pcm_f32le", "-rf64", "auto", wav]);
      } finally { if (early) await rm(mixed, { force: true }); }
    },
    stop: async () => { melt.kill(); await ended; await fd.close(); },
  };
}

export interface Levels {
  /** Loudness (LUFS) and true peak (dBFS) of the mix as it is. Silence is -70 LUFS and a peak of -Infinity. */
  lufs: number;
  peak: number;
  /** What is added to reach the loudness asked for, in dB. */
  gain: number;
  /** The true peak after the gain. */
  after: number;
  /** The highest peak asked for; null: no limit. */
  limit: number | null;
  /** `after` is above the limit, so the limiter is used. */
  limited: boolean;
  /** Silent, or too quiet to have a loudness: it gets no gain. */
  silent: boolean;
}

export function levels({ lufs, peak }: { lufs: number; peak: number }, plan: Pick<SoundPlan, "lufs" | "peak">): Levels {
  // -70 LUFS is what silence measures.
  const silent = lufs <= -70, gain = silent || plan.lufs === null ? 0 : Math.round((plan.lufs - lufs) * 100) / 100, after = Math.round((peak + gain) * 100) / 100;
  return { lufs, peak, gain, after, limit: plan.peak, limited: plan.peak !== null && after > plan.peak, silent };
}

export function describeLevels({ lufs, peak, gain, after, limit, limited, silent }: Levels): string {
  if (silent && !limited) return peak === -Infinity ? "sound: silent" : `sound: peak ${peak} dBFS, too quiet to bring it to a loudness`;
  return `sound: ${lufs} LUFS, peak ${peak} dBFS, gain ${gain > 0 ? "+" : ""}${gain.toFixed(2)} dB${gain ? `, then peak ${after.toFixed(1)} dBFS` : ""}${limited ? `; the limiter keeps it to ${limit} dBFS` : ""}`;
}

/**
 * The filters for a gain and, if `limited`, for peaks up to `ceiling`. The limiter works at four times the sample rate, so that
 * it sees most of the peaks between samples too. It looks 2 ms ahead; without `latency` its sound would come out 2 ms late.
 */
export function soundFilter({ gain, limited }: Pick<Levels, "gain" | "limited">, ceiling: number): string[] {
  return [...(gain ? [`volume=${gain}dB`] : []), ...(limited ? ["aresample=192000", `alimiter=limit=${(10 ** (ceiling / 20)).toFixed(6)}:attack=2:release=60:level=false:latency=true`, "aresample=48000"] : [])];
}

/**
 * The WAV as Opus. Opus doesn't keep peaks exactly: a limited sound comes out a little higher, noise up to 2 dB. So it is
 * measured again, and limited lower while it is too high. Sound that needs no limiter is encoded as it is.
 */
export async function encodeSound(engine: Engine, wav: string, opus: string, l: Pick<Levels, "gain" | "limited" | "limit">, abitrate: string, log: Log): Promise<void> {
  const limit = l.limit ?? 0;
  for (let ceiling = limit, left = 3; ; left--) {
    const filter = soundFilter(l, ceiling);
    await must("encoding the sound", engine.ffmpeg, ["-v", "error", "-nostdin", "-y", "-i", wav, ...(filter.length ? ["-af", filter.join(",")] : []), "-c:a", "libopus", "-b:a", abitrate, opus]);
    if (!l.limited || !left) return;
    const { peak } = await loudness(engine, opus);
    if (peak <= limit || ceiling <= LOWEST) return;
    ceiling = Math.max(LOWEST, Math.round((ceiling - (peak - limit) - 0.1) * 10) / 10);
    log(`sound: peak ${peak} dBFS as Opus, so the limiter goes down to ${ceiling} dBFS`);
  }
}

/**
 * Puts sound that is encoded already beside a picture; both are copied. `-max_interleave_delta 0` has to stay: FFmpeg
 * otherwise waits for the sound only until the picture is 10 s ahead, and copying an attachment makes it run ahead. The sound
 * then lands behind the whole picture, and players go silent.
 */
export async function mux(engine: Engine, picture: string, opus: string, out: string, frames: number, extra: readonly string[] = [], keepAttachments = false): Promise<void> {
  // The number of frames, not -shortest: that drops the last frame when the sound is a fraction of one shorter.
  await must("putting picture and sound together", engine.ffmpeg, ["-v", "error", "-nostdin", "-i", picture, "-i", opus, "-map", "0:v:0", "-map", "1:a:0", ...(keepAttachments ? ["-map", "0:t?"] : []), "-frames:v", String(frames),
    "-c", "copy", "-max_interleave_delta", "0", ...extra, ...(extname(out).toLowerCase() === ".mkv" ? [] : ["-movflags", "+faststart"]), out]);
}
