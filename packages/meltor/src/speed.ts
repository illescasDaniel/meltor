/**
 * The sound of clips that play faster or slower. MLT's timewarp keeps the pitch with Rubber Band, frame by frame: its sound comes
 * up to a tenth of a second late, and the first frames are heard twice. melty up to v0.3.1 has no Rubber Band, so there the pitch
 * changes. So for the mix FFmpeg writes the sound at its new speed first, and MLT plays that file. Measured with speech-like
 * sounds, it is 5 ms early where a clip is faster, 15 ms at half the speed and 35 ms at a quarter. Sharp sounds such as clicks
 * come up to 40 ms early at half the speed, and up to 90 ms at a quarter.
 */
import { createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { probe, soundFrom } from "./media.ts";
import { each, lastLines, start } from "./process.ts";
import { type Element, elements, properties, setProperty, walk } from "./xml.ts";

const RATE = 48000, FRAME = 8, HEADER = 80; // 32-bit float, stereo: with whole numbers FFmpeg makes 5.1 quieter when it becomes stereo, and MLT doesn't

/** FFmpeg's filters for a speed: one atempo leaves samples out above 2, and takes nothing below 0.5. */
export function tempo(speed: number): string {
  const steps = Math.max(1, Math.ceil(Math.abs(Math.log2(speed)) - 1e-9));
  return Array.from({ length: steps }, () => `atempo=${speed ** (1 / steps)}`).join(",");
}

/** Of an RF64 file: a WAV that can be larger than 4 GB, because its sizes are in a part of their own. */
function header(bytes: number): Buffer {
  const h = Buffer.alloc(HEADER), big = (n: number, at: number) => h.writeBigUInt64LE(BigInt(n), at);
  h.write("RF64", 0); h.writeUInt32LE(0xffffffff, 4); h.write("WAVEds64", 8); h.writeUInt32LE(28, 16); big(bytes + HEADER - 8, 20); big(bytes, 28); big(bytes / FRAME, 36);
  h.write("fmt ", 48); h.writeUInt32LE(16, 52); h.writeUInt16LE(3, 56); h.writeUInt16LE(2, 58); h.writeUInt32LE(RATE, 60); h.writeUInt32LE(RATE * FRAME, 64); h.writeUInt16LE(FRAME, 68); h.writeUInt16LE(32, 70);
  h.write("data", 72); h.writeUInt32LE(0xffffffff, 76);
  return h;
}

/** The frames that are heard of each producer, all of them or only what is in `window` of the timeline. NaN where times aren't frames. */
function heard(all: readonly Element[], window?: readonly [number, number]): Map<string, [from: number, to: number]> {
  const main = all.findLast((e) => e.tag === "tractor"), tracks = new Set(main ? elements(main, "track").map((t) => t.attrs["producer"]) : []), parts = new Map<string, [number, number]>();
  for (const list of all) {
    if (list.tag !== "playlist") continue;
    let at = 0;
    for (const e of elements(list)) {
      if (e.tag === "blank") at += Number(e.attrs["length"]);
      if (e.tag !== "entry") continue;
      const a = Number(e.attrs["in"] ?? 0), b = Number(e.attrs["out"]) + 1, id = e.attrs["producer"]!, old = parts.get(id);
      const [from, to] = window && tracks.has(list.attrs["id"]) ? [Math.max(a, a + window[0] - at), Math.min(b, a + window[1] + 1 - at)] : [a, b];
      at += b - a;
      if (!(from >= to)) parts.set(id, old ? [Math.min(old[0], from), Math.max(old[1], to)] : [from, to]);
    }
  }
  return parts;
}

/**
 * Changes the copy of a project that melt mixes: clips at another speed that keep their pitch play a file in `dir`. `window`: the
 * frames of the timeline that are mixed; the other clips stay as they are.
 */
export async function stretchSound(engine: Engine, copy: Element, folder: string, dir: string, window?: readonly [number, number]): Promise<void> {
  const all = [...walk(copy)], profile = elements(copy, "profile")[0], fps = Number(profile?.attrs["frame_rate_num"] ?? 60) / Number(profile?.attrs["frame_rate_den"] ?? 1), root = resolve(folder, copy.attrs["root"] ?? "");
  const warped = all.filter((e) => { const p = properties(e); return e.tag === "producer" && p["mlt_service"] === "timewarp" && p["audio_index"] !== "-1" && Number(p["warp_pitch"]) === 1; });
  const parts = heard(all, window);
  await each(warped, 2, async (e) => {
    const p = properties(e), [, by = "", name = ""] = /^([\d.]+):(.*)$/s.exec(p["resource"] ?? "") ?? [], speed = Number(by), path = resolve(root, name);
    const [from, to] = parts.get(e.attrs["id"]!) ?? [0, 0];
    if (!(speed > 0) || !(to > from)) return; // backwards, not heard, or with times that aren't frames: that stays with MLT
    const index = Number(p["audio_index"] ?? NaN), map = index >= 0 ? `0:${index}` : "0:a:0";
    if (!(await probe(engine, path)).audio) return;
    // What is before `from` is never heard, so it is a hole in the file, which takes no space. So no time in the project changes, and the file can be larger than 4 GB.
    const file = join(dir, `${e.attrs["id"]!.replace(/\W/g, "_")}-${warped.indexOf(e)}.wav`), hole = Math.round((from / fps) * RATE) * FRAME, bytes = Math.round((to / fps) * RATE) * FRAME;
    const { seek, filter } = soundFrom((from / fps) * speed), h = await open(file, "w");
    try { await h.write(header(bytes)); await h.truncate(HEADER + bytes); } finally { await h.close(); }
    const ffmpeg = start(engine.ffmpeg, ["-v", "error", "-nostdin", ...seek, "-t", String(((to - from) / fps) * speed + 2), "-i", path, "-map", map, "-af", `${filter},aresample=${RATE},${tempo(speed)},atrim=end_sample=${(bytes - hole) / FRAME}`,
      "-ac", "2", "-f", "f32le", "-"], { stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    ffmpeg.stderr!.on("data", (d) => { said += d; });
    const ended = new Promise<number>((done) => { ffmpeg.on("error", (x) => { said ||= x.message; done(1); }); ffmpeg.on("close", (c) => done(c ?? 1)); });
    await pipeline(ffmpeg.stdout!, createWriteStream(file, { flags: "r+", start: HEADER + hole }));
    if (await ended) throw new MeltorError(`the sound of ${path} at ${speed} times its speed failed:\n${lastLines(said)}`);
    setProperty(e, "mlt_service", "avformat-novalidate");
    setProperty(e, "resource", file);
    setProperty(e, "audio_index", "0");
    setProperty(e, "video_index", "-1");
    e.children = e.children.filter((c) => typeof c === "string" || !c.attrs["name"]?.startsWith("warp_"));
  });
}
