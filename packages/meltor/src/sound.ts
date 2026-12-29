/** The sound of a project without its picture: how loud it will be, and new sound for a file that is finished. */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { withLinks } from "./links.ts";
import { describeLevels, encodeSound, type Levels, levels, mixedFrames, mux, planSound, type SoundPlan, type SoundSettings, startMix } from "./mix.ts";
import { pictureId, pictureTag } from "./picture.ts";
import { must } from "./process.ts";
import { isMedia, type ProjectInfo, readProject, renderCopy, windowFrames } from "./render.ts";
import { finish, loudness, partOf, traits } from "./verify.ts";
import { stretchSound } from "./speed.ts";
import { type Element, element, formatXml, properties, walk } from "./xml.ts";

type Log = (line: string) => void;

/** A loud moment: the second on the timeline, and its true peak in dBFS. */
export interface Moment { at: number; peak: number }
export interface SoundReport extends Levels {
  /** The highest peaks after the gain and before the limiter, the loudest first, at least a second apart. At most ten. */
  moments: Moment[];
}

/** The copy melt mixes: clips without sound, such as all plugin clips, become blanks, so their files are not needed. */
export function soundCopy(root: Element, folder: string): Element {
  const copy = renderCopy(root, folder, false), all = [...walk(copy)], tracks = new Set(all.filter((e) => e.tag === "track").map((e) => e.attrs["producer"]));
  const silent = new Set(all.filter((e) => (e.tag === "producer" || e.tag === "chain") && !tracks.has(e.attrs["id"]) && isMedia(properties(e)["mlt_service"]) && properties(e)["audio_index"] === "-1").map((e) => e.attrs["id"]));
  for (const list of all) if (list.tag === "playlist") list.children = list.children.map((e) => (typeof e !== "string" && e.tag === "entry" && silent.has(e.attrs["producer"])
    ? element("blank", { length: String(Number(e.attrs["out"]) - Number(e.attrs["in"]) + 1) }) : e));
  copy.children = copy.children.filter((e) => typeof e === "string" || !silent.has(e.attrs["id"]));
  return copy;
}

/** Mixes the sound of a project and gives it to `use`. The files are in a folder of their own; only melt's log stays, if it fails. */
async function withMix<T>(engine: Engine, mlt: string, settings: SoundSettings, work: string, before: (info: ProjectInfo, frames: number) => void,
  use: (wav: string, plan: SoundPlan, info: ProjectInfo, frames: number) => Promise<T>): Promise<T> {
  const plan = planSound(settings), { root, info } = await readProject(mlt), frames = windowFrames(plan.frames, info);
  before(info, frames);
  await mkdir(work, { recursive: true });
  const dir = await mkdtemp(join(work, "sound-")), copy = join(dir, "sound.mlt"), wav = join(dir, "sound.wav");
  const sounds = soundCopy(root, dirname(resolve(mlt)));
  await stretchSound(engine, sounds, dirname(resolve(mlt)), dir, mixedFrames(plan.frames, info.fps));
  await writeFile(copy, formatXml(await withLinks(sounds, dirname(resolve(mlt)), dir, "links")));
  const mix = await startMix(engine, copy, wav, join(dir, "melt-sound.log"), plan, info.fps);
  try { await mix.done(); } catch (e) { await rm(wav, { force: true }); throw e; } finally { await mix.stop(); }
  try { return await use(wav, plan, info, frames); } finally { await rm(dir, { recursive: true, force: true }); }
}

/**
 * Mixes only the sound of a project and measures it: loudness, true peak, the gain a render would apply, whether its limiter
 * would act, and the loudest moments. No picture is rendered and no graphics card is used. `work`: a folder for the files in between.
 */
export function measureSound(engine: Engine, mlt: string, settings: SoundSettings, work: string): Promise<SoundReport> {
  return withMix(engine, mlt, settings, work, () => {}, async (wav, plan, info) => {
    const l = levels(await loudness(engine, wav), plan);
    return { ...l, moments: distinct(await peaks(engine, wav, l.gain, (plan.frames?.[0] ?? 0) / info.fps)) };
  });
}

/** A report for people to read, line by line. */
export function describeReport(r: SoundReport): string[] {
  if (!r.moments.length) return ["the sound is silent: no clip has sound, or all of it is muted"];
  const limiter = r.limit === null ? "no limiter" : r.limited ? `the limiter (${r.limit} dBFS) would act` : `the limiter (${r.limit} dBFS) would not act`;
  return [`loudness ${r.lufs} LUFS${r.silent ? ", too quiet to bring it to a loudness" : ""}, true peak ${r.peak} dBFS`, `gain ${r.gain > 0 ? "+" : ""}${r.gain.toFixed(2)} dB, then the peak is ${r.after.toFixed(1)} dBFS: ${limiter}`,
    "loudest moments, after the gain:", ...r.moments.map((m) => `${m.at.toFixed(1).padStart(9)} s ${m.peak.toFixed(1).padStart(6)} dBFS`)];
}

/** The peak of every tenth of a second that is not silent, after the gain, at four times the sample rate: peaks between samples count. */
async function peaks(engine: Engine, wav: string, gain: number, start: number): Promise<Moment[]> {
  const { stdout } = await must("looking for the loudest moments", engine.ffmpeg, ["-v", "error", "-nostdin", "-i", wav, "-af",
    `aresample=192000:osf=dbl,volume=${gain}dB:precision=double,asetnsamples=19200,astats=metadata=1:reset=1:measure_perchannel=none,ametadata=print:key=lavfi.astats.Overall.Peak_level:file=-`, "-f", "null", "-"]);
  return [...stdout.toString().matchAll(/pts_time:([\d.]+)\s+\S+Peak_level=(-?[\d.]+)/g)].map((m) => ({ at: Math.round((Number(m[1]) + start) * 100) / 100, peak: Number(m[2]) }));
}

/** The highest `count` that are at least `apart` seconds from each other. */
export function distinct(all: readonly Moment[], count = 10, apart = 1): Moment[] {
  const found: Moment[] = [];
  for (const m of all.toSorted((a, b) => b.peak - a.peak || a.at - b.at)) {
    if (found.length === count) break;
    if (found.every((f) => Math.abs(f.at - m.at) >= apart - 1e-6)) found.push(m);
  }
  return found;
}

/** Stops when `old` can't get new sound as `out`: they are one file, or of different kinds. */
export async function checkReplacement(old: string, out: string): Promise<void> {
  if (!existsSync(old)) throw new MeltorError(`${old} does not exist`);
  // The temporary name counts too: a file with it would be deleted before it is read.
  const [a, ...others] = await Promise.all([old, out, partOf(out)].map((f) => stat(f).catch(() => undefined)));
  if (others.some((b) => a && b && a.ino === b.ino && a.dev === b.dev)) throw new MeltorError(`${out} is the file whose picture is copied. Give the new file another name with --out`);
  const [from, to] = [old, out].map((f) => extname(f).toLowerCase());
  if (from !== ".mkv" && from !== ".mp4") throw new MeltorError(`${basename(old)}: expected a .mp4 or .mkv file that Meltor rendered`);
  if (from !== to) throw new MeltorError(`${basename(out)}: the picture is copied from a ${from} file, so the new file has to be a ${from} too`);
}

/**
 * Writes `out`: the picture of `old`, a finished render of this project, with the project's sound as it is now. The picture, its
 * HDR metadata and an attached SDR table are copied. It stops when `old` was rendered from another picture: other scenes, files,
 * places or times. `out` is checked like a render and gets its name at the end; a file with that name is replaced.
 * `picture`: the same project with the names of all its clips, where `mlt` is one made for its sound.
 */
export async function replaceSound(engine: Engine, mlt: string, old: string, out: string, settings: SoundSettings, work: string, log: Log, picture?: Element): Promise<void> {
  await checkReplacement(old, out);
  const was = await traits(engine, old), now = await pictureId(engine, picture ?? (await readProject(mlt)).root, dirname(resolve(mlt)), settings.frames);
  await withMix(engine, mlt, settings, work, (info, frames) => {
    if (was.frames !== frames) throw new MeltorError(`${basename(old)} has ${was.frames} frames and the project ${frames}${settings.frames ? " in this range" : ""}, so its picture is another one. Render the video again`);
    if (info.hlg !== (was.transfer !== "sdr")) throw new MeltorError(`${basename(old)} is ${was.transfer === "sdr" ? "SDR and the project is HLG" : "HDR and the project is SDR"}. Render the video again`);
    if (was.picture === undefined) log(`warning: ${basename(old)} doesn't say what its picture was made from (Meltor 0.2.6 or older), so a change of the picture would not be noticed`);
    else if (was.picture !== now) throw new MeltorError(`the picture of ${basename(old)} is not the one the video has now: ${settings.frames ? "it is another range, or " : ""}a scene, a file, a filter or a time was changed. A new sentence also moves the pictures that follow it. Render the video again: finished clips are used again`);
    if (was.others.length) log(`warning: not copied from ${basename(old)}: ${was.others.join(", ")}`);
  }, async (wav, plan, _, frames) => {
    const l = levels(await loudness(engine, wav), plan), opus = join(dirname(wav), "sound.mka");
    log(describeLevels(l));
    await encodeSound(engine, wav, opus, l, plan.abitrate, log);
    await finish(engine, out, async (part) => {
      await mux(engine, old, opus, part, frames, was.picture ? pictureTag(part, was.picture) : [], true);
      return { transfer: was.transfer, frames, lut: was.lut, metadata: was.metadata, limit: plan.peak };
    }, log);
  });
}
