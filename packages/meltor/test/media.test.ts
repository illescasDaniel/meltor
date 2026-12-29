/** Files as they come from cameras, phones, browsers and stopped downloads: how long they are, and what an HLG video makes of them. */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Clips } from "../src/clips.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import * as filters from "../src/filters.ts";
import { probe } from "../src/media.ts";
import { must } from "../src/process.ts";
import { Timeline } from "../src/timeline.ts";
import { type Build, video } from "../src/video.ts";
import { elements, parseXml, properties } from "../src/xml.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests below are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
const ffmpeg = (...args: string[]) => must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", ...args.slice(0, -1), join(dir, args.at(-1)!)]);
const picture = (size: string, seconds: number) => ["-f", "lavfi", "-i", `testsrc2=s=${size}:r=30:d=${seconds}`], tone = (seconds: number) => ["-f", "lavfi", "-i", `sine=d=${seconds}`];
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-media-")); });
after(() => rm(dir, { recursive: true, force: true }));

/** Builds a video as `meltor video.ts --mlt` does. */
async function build(make: Build, color: "sdr" | "hlg" = "sdr") {
  const v = await video({ size: [320, 180], fps: 30, color }, make).load(), clips = new Clips({ engine: engine!, dir, work: join(dir, ".meltor"), video: v.format, log: () => {} }), t = new Timeline(v, dir, engine!, clips);
  await t.open();
  const root = parseXml((await t.build({ lock: async () => ({ release: async () => {} }) })).toXml());
  return { t, frames: t.shown.map((s) => s.end - s.start), files: elements(root, "producer").slice(1).map((p) => properties(p)["resource"]!) };
}
/** Average colours of parts of the first frame, as 8-bit R, G, B and alpha. */
const colours = async (file: string, columns: number): Promise<number[][]> => {
  const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", file, "-frames:v", "1", "-vf", `format=gbrap,scale=${columns}:1:flags=area,format=rgba`, "-f", "rawvideo", "-"]);
  return Array.from({ length: columns }, (_, i) => [...stdout.subarray(4 * i, 4 * i + 4)]);
};

/** 48x32 pixels, red on the left and blue on the right, in kinds that FFmpeg can't write. */
const PROGRESSIVE = "/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0dHx8fExciJCIeJBweHx7/2wBDAQUFBQcGBw4ICA4eFBEUHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh7/wgARCAAgADADASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAAAAUG/8QAFgEBAQEAAAAAAAAAAAAAAAAABgcF/9oADAMBAAIQAxAAAAHPjJoCPYjqzQKzNgSmlo9iOrNArM//xAAUEAEAAAAAAAAAAAAAAAAAAABA/9oACAEBAAEFAkf/xAAZEQACAwEAAAAAAAAAAAAAAAAGEEOBwQD/2gAIAQMBAT8B4ijvGRR3i//EABkRAAIDAQAAAAAAAAAAAAAAAAYQQ4HBAP/aAAgBAgEBPwHhiWtYxLWr/8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQAGPwJH/8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQABPyFH/9oADAMBAAIAAwAAABAIAEIAH//EABQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQMBAT8QRF//xAAUEQEAAAAAAAAAAAAAAAAAAAAg/9oACAECAQE/EEZ//8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQABPxBH/9k=";
const CMYK = "/9j/4AAQSkZJRgABAQAAAAAAAAD/7gAOQWRvYmUAZAAAAAAC/9sAQwAGBAUGBQQGBgUGBwcGCAoQCgoJCQoUDg8MEBcUGBgXFBYWGh0lHxobIxwWFiAsICMmJykqKRkfLTAtKDAlKCko/9sAQwEHBwcKCAoTCgoTKBoWGigoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo/8AAFAgAIAAwBAEiAAIRAQMRAQQiAP/EABcAAQEBAQAAAAAAAAAAAAAAAAAGBQf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAABwgG/8QAGREBAAMBAQAAAAAAAAAAAAAAAESCwgYH/9oADgQBAAIRAxEEAAA/ANQBpwU7AALNGLMY+jRr5InBSKaAAAYkQARgCnE7gAs0Ysxj6NGvkicFIpoAABiRAB//2Q==";

test("every kind of JPG works in an HLG video, and MLT reads it in an SDR one", { skip }, async () => {
  // With noise, because FFmpeg finds a picture after "-ss 0" in a JPG of 2 KB, and none in a photo's.
  const halves = ["-f", "lavfi", "-i", "color=0xc82828:s=72x96", "-f", "lavfi", "-i", "color=0x2828c8:s=72x96", "-frames:v", "1", "-update", "1", "-q:v", "2"];
  await ffmpeg(...halves, "-filter_complex", "hstack,noise=alls=30", "baseline.jpg");
  await ffmpeg(...halves, "-filter_complex", "hstack,noise=alls=30,format=gray", "grey.jpg");
  await writeFile(join(dir, "progressive.jpg"), Buffer.from(PROGRESSIVE, "base64"));
  await writeFile(join(dir, "cmyk.jpg"), Buffer.from(CMYK, "base64"));
  // The same with "turn it by 90 degrees" from the camera: an Exif segment right after the start.
  const jpg = await readFile(join(dir, "baseline.jpg")), exif = Buffer.concat([Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0", "latin1")]), head = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  await writeFile(join(dir, "turned.jpg"), Buffer.concat([jpg.subarray(0, 2), head, exif, jpg.subarray(2)]));
  const names = ["baseline.jpg", "grey.jpg", "turned.jpg", "progressive.jpg", "cmyk.jpg"], all: Build = (v) => { for (const n of names) v.track("a").add(n, { duration: 0.1 }); };
  assert.deepEqual((await build(all)).files, names.map((n) => join(dir, n)));
  const { files } = await build(all, "hlg");
  for (const [i, file] of files.entries()) {
    const { width, height } = (await probe(engine!, file)).video!, [left, right] = await colours(file, 2);
    assert.deepEqual([width, height], i < 2 ? [144, 96] : i === 2 ? [96, 144] : [48, 32], names[i]);
    assert.deepEqual([left![3], right![3]], [255, 255]);
    if (names[i] === "grey.jpg") assert.ok(Math.abs(left![0]! - left![2]!) < 4 && left![0]! > 60, `${names[i]}: ${left}`);
    else if (names[i] !== "turned.jpg") assert.ok(left![0]! > left![2]! + 40 && right![2]! > right![0]! + 40, `${names[i]}: ${left} and ${right}`);
  }
});

test("transparent pictures in HLG: the colour is the same however transparent it is", { skip }, async () => {
  await ffmpeg("-f", "lavfi", "-i", "nullsrc=s=250x40,format=rgba,geq=r=255:g=255:b=255:a='33+54*floor(X/50)'", "-frames:v", "1", "ramp.png");
  const { files: [file] } = await build((v) => { v.track("a").add("ramp.png", { duration: 0.1 }); }, "hlg"), { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", file!, "-pix_fmt", "rgba", "-f", "rawvideo", "-"]);
  const at = [25, 75, 125, 175, 225].map((x) => [...stdout.subarray(4 * x, 4 * x + 4)]);
  assert.ok(at.every((p, i) => Math.abs(p[3]! - (33 + 54 * i)) <= 1), JSON.stringify(at));
  assert.ok(at.every(([r, g, b]) => [r, g, b].every((c) => Math.abs(c! - 192) <= 1)), JSON.stringify(at));
});

test("videos of odd sizes work in an HLG video", { skip }, async () => {
  await ffmpeg(...picture("320x180", 0.2), "-vf", "scale=161:91,format=yuv420p", "-c:v", "ffv1", "odd.mkv");
  await ffmpeg(...picture("320x180", 0.2), "-vf", "scale=161:91,format=yuv420p10le,setparams=range=tv:color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc", "-c:v", "ffv1", "odd-hlg.mkv");
  const { files, frames } = await build((v) => { v.track("a").add("odd.mkv").add("odd-hlg.mkv"); }, "hlg");
  assert.deepEqual(frames, [6, 6]);
  for (const f of files) { const { width, height } = (await probe(engine!, f)).video!; assert.deepEqual([width, height], [161, 91]); }
});

test("picture and sound have a length each, without the time at which the file starts", { skip }, async () => {
  await ffmpeg(...picture("64x64", 1), ...tone(3), "-c:v", "ffv1", "-c:a", "flac", "long-sound.mkv");
  await ffmpeg(...picture("64x64", 3), ...tone(1), "-c:v", "mpeg4", "short-sound.mp4");
  await ffmpeg(...picture("64x64", 1), ...tone(1), "-c:v", "ffv1", "-c:a", "flac", "-output_ts_offset", "2.5", "later.mkv");
  const about = async (f: string) => { const { duration, sound } = await probe(engine!, join(dir, f)); return [Math.round(duration * 10) / 10, Math.round(sound * 10) / 10]; };
  assert.deepEqual([await about("long-sound.mkv"), await about("short-sound.mp4"), await about("later.mkv")], [[1, 3], [3, 1], [1, 1]]);
  assert.deepEqual((await build((v) => { v.track("a").add("long-sound.mkv").add("later.mkv"); v.audio("b").add("long-sound.mkv").add("short-sound.mp4"); v.voice("c", [{ path: "long-sound.mkv", from: 1, duration: 2 }]); })).frames, [30, 30, 90, 30, 60]);
  await assert.rejects(build((v) => { v.track("a").add("long-sound.mkv", { duration: 2 }); }), /it needs 2 s of source, which is 1 s long/);
  await assert.rejects(build((v) => { v.audio("a").add("short-sound.mp4", { duration: 2 }); }), /it needs 2 s of source, which is 1 s long/);
  await assert.rejects(build((v) => { v.voice("a", [{ path: "short-sound.mp4", duration: 2 }]); }), /it needs 2 s of source, which is 1 s long/);
});

test("a GIF with one picture is an image; a file without a length, and one that is cut off, are named", { skip }, async () => {
  await ffmpeg(...picture("64x64", 1), "-frames:v", "1", "one.gif");
  await ffmpeg("-f", "lavfi", "-i", "testsrc2=s=64x64:r=10:d=1", "moving.gif");
  assert.deepEqual([(await probe(engine!, join(dir, "one.gif"))).video!.image, (await probe(engine!, join(dir, "moving.gif"))).video!.image], [true, false]);
  assert.deepEqual((await build((v) => { v.track("a").add("one.gif", { duration: 2 }).add("moving.gif"); })).frames, [60, 30]);

  // As a browser's recorder writes it: into a pipe, where the length can't be filled in at the end.
  const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", ...picture("64x64", 1), "-c:v", "ffv1", "-f", "matroska", "-"]);
  await writeFile(join(dir, "recorded.mkv"), stdout);
  await assert.rejects(build((v) => { v.track("a").add("recorded.mkv", { duration: 0.5 }); }), /track "a", clip 1 \(recorded\.mkv\): the file doesn't say how long it is\. .*ffmpeg -i recorded\.mkv -c copy new\.mkv/);

  await ffmpeg(...picture("320x180", 2), "-c:v", "ffv1", "whole.mkv");
  const whole = await readFile(join(dir, "whole.mkv"));
  await writeFile(join(dir, "cut.mkv"), whole.subarray(0, whole.length >> 1));
  const { t } = await build((v) => { v.track("a").add("whole.mkv").add("cut.mkv"); });
  assert.deepEqual([t.warnings.length, /^warning: cut\.mkv \(track "a", clip 2\) is not complete/.test(t.warnings[0]!)], [1, true], t.warnings.join("\n"));
  // Transparent, so it is converted on the CPU, without a graphics card.
  await ffmpeg(...picture("320x180", 2), "-vf", "format=rgba,colorchannelmixer=aa=0.5", "-c:v", "ffv1", "glass.mkv");
  const glass = await readFile(join(dir, "glass.mkv"));
  await writeFile(join(dir, "cut-glass.mkv"), glass.subarray(0, glass.length >> 1));
  await assert.rejects(build((v) => { v.track("a").add("cut-glass.mkv"); }, "hlg"), /cut-glass\.mkv: only \d+ of 60 frames after 0 s\. If it is not complete or damaged, copy or download it again/);
});

test("a crop that leaves nothing is an error, also of a file that is shown turned", { skip }, async () => {
  await ffmpeg(...picture("320x180", 0.2), "-c:v", "mpeg4", "wide.mp4");
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-display_rotation", "90", "-i", join(dir, "wide.mp4"), "-c", "copy", join(dir, "phone.mp4")]);
  const crop = (file: string, px: Parameters<typeof filters.crop>[0]) => build((v) => { v.track("a").add(file, { filters: [filters.crop(px)] }); });
  await assert.rejects(crop("wide.mp4", { top: 90, bottom: 90 }), /track "a", clip 1 \(wide\.mp4\): crop leaves nothing of a picture of 320x180 pixels/);
  await crop("wide.mp4", { left: 200 });
  await crop("phone.mp4", { top: 200 });
  await assert.rejects(crop("phone.mp4", { left: 200 }), /crop leaves nothing of a picture of 180x320 pixels/);
});

test("a very long name, and nothing half done after a failure", { skip }, async () => {
  const long = `${"x".repeat(230)}.png`;
  await ffmpeg(...picture("64x64", 1), "-frames:v", "1", "-update", "1", long);
  const { files: [file] } = await build((v) => { v.track("a").add(long, { duration: 0.1 }); }, "hlg");
  assert.match(file!, /\/x{80}-[0-9a-f]{16}\.mov$/);
  const clips = new Clips({ engine: engine!, dir, work: join(dir, "broken"), video: { width: 320, height: 180, fps: [30, 1], color: "hlg" }, log: () => {} });
  await ffmpeg(...picture("64x64", 0.2), "-c:v", "ffv1", "short.mkv");
  await assert.rejects(clips.media(join(dir, "short.mkv"), { color: "sdr", alpha: true, fps: 30 }, 0, 30, async () => ({ release: async () => {} })), /only 6 of 30 frames/);
  assert.deepEqual(await readdir(join(dir, "broken/clips")), []);
});
