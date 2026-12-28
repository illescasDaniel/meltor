/** Clips that play faster or slower: which pictures are shown, also where the render was split, and their sound. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Clips } from "../src/clips.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import { custom } from "../src/filters.ts";
import { must } from "../src/process.ts";
import { Project } from "../src/project.ts";
import { extendHeld, renderCopy } from "../src/render.ts";
import { soundCopy } from "../src/sound.ts";
import { stretchSound } from "../src/speed.ts";
import { rateAt } from "../src/time.ts";
import { Timeline } from "../src/timeline.ts";
import { validate } from "../src/validate.ts";
import { type Build, video } from "../src/video.ts";
import { elements, formatXml, parseXml, properties, walk } from "../src/xml.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-speed-"));
  // 100 pictures at 30 fps; their brightness says which one it is.
  if (engine) await must("ffmpeg", engine.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=64x64:r=30:d=3.3333,format=yuv420p,geq=lum='16+2*N':cb=128:cr=128", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=3.3333", "-c:v", "libsvtav1", "-qp", "8", "-preset", "12", "-g", "30", "-c:a", "libopus", join(dir, "n.mkv")]);
});
after(() => rm(dir, { recursive: true, force: true }));

/** Which pictures of the source melt shows for these frames of the project. */
async function shown(p: Project, window?: [number, number]): Promise<number[]> {
  const copy = renderCopy(parseXml(p.toXml()), dir, true), mlt = join(dir, "x.mlt"), out = join(dir, "x.gray");
  extendHeld(copy);
  // Without a graphics card there is no movit, and the pictures are converted.
  for (const e of walk(copy)) e.children = e.children.filter((c) => typeof c === "string" || !(c.attrs["name"] === "shotcut:skipConvert" || (c.tag === "transition" && properties(c)["mlt_service"] === "movit.overlay")));
  await writeFile(mlt, formatXml(copy));
  await must("melt", engine!.melt, [mlt, ...(window ? [`in=${window[0]}`, `out=${window[1]}`] : []), "-consumer", `avformat:${out}`, "f=rawvideo", "vcodec=rawvideo", "pix_fmt=gray", "an=1", "real_time=-1", "terminate_on_pause=1"], { env: { ...process.env, QT_QPA_PLATFORM: "offscreen" } });
  const raw = (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "64x64", "-i", out, "-f", "rawvideo", "-"])).stdout;
  return Array.from({ length: raw.length / 4096 }, (_, i) => Math.round((raw[i * 4096 + 2080]! - 16) / 2));
}
const project = (speed: number, frames: number, more: object = {}) => {
  const p = new Project({ width: 64, height: 64, fps: [30, 1], hlg: false });
  p.add(p.track("a", "video"), { path: join(dir, "n.mkv"), start: 0, frames, sourceFrames: Math.round(100 / speed), speed, ...more });
  return p;
};
const near = (got: number[], want: (i: number) => number, n: number) => assert.ok(got.length === n && got.every((x, i) => Math.abs(x - want(i)) <= 1), JSON.stringify(got));

test("which pictures are shown", { skip }, async () => {
  near(await shown(project(2, 50)), (i) => 2 * i, 50);
  near(await shown(project(0.5, 60)), (i) => Math.floor(i / 2), 60);
  near(await shown(project(1.5, 40, { from: 10 })), (i) => 1.5 * (i + 10), 40);
});

test("a piece in the middle shows the same pictures, and a held clip stays on its last one", { skip }, async () => {
  const p = project(2, 70, { filters: [custom("brightness", { level: 1 })] }), all = await shown(p);
  near(all, (i) => Math.min(99, 2 * i), 70);
  assert.deepEqual([...await shown(p, [0, 22]), ...await shown(p, [23, 54]), ...await shown(p, [55, 69])], all);
});

test("in a video: lengths, the error when it is too long, and what can't have a speed", { skip }, async () => {
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", join(dir, "n.mkv"), "-frames:v", "1", join(dir, "n.png")]);
  const build = async (make: Build) => {
    const v = await video({ size: [64, 64], fps: 30 }, make).load(), t = new Timeline(v, dir, engine!, new Clips({ engine: engine!, dir, work: join(dir, "work"), video: v.format, log: () => {} }));
    await t.open();
    return t.build({ lock: () => Promise.reject(new Error("no GPU needed")), dry: true });
  };
  const p = await build((v) => { v.track("a").add("n.mkv", { speed: 2 }).add("n.mkv", { speed: 0.5, from: 1, duration: 2 }).add("n.mkv"); }), root = parseXml(p.toXml());
  assert.deepEqual(p.tracks[0]!.entries.map((e) => [e.start, e.a, e.b]), [[0, 0, 49], [50, 60, 119], [110, 0, 99]]);
  assert.deepEqual(elements(root, "producer").slice(1).map((e) => [properties(e)["mlt_service"], properties(e)["resource"], e.attrs["out"]]),
    [["timewarp", `2:${join(dir, "n.mkv")}`, "49"], ["timewarp", `0.5:${join(dir, "n.mkv")}`, "119"], ["avformat-novalidate", join(dir, "n.mkv"), "99"]]);
  await writeFile(join(dir, "check.mlt"), p.toXml());
  assert.deepEqual(await validate(join(dir, "check.mlt"), engine!), { errors: [], warnings: [] });
  await assert.rejects(build((v) => { v.track("a").add("n.mkv", { speed: 2, duration: 3 }); }), /it needs 3 s of source, which is 1\.66667 s long at 2 times its speed/);
  await assert.rejects(build((v) => { v.track("a").add("n.png", { speed: 2, duration: 3 }); }), /an image has no speed/);
});

test("HDR: only the pictures that are shown are converted", { skip }, async () => {
  const asked: unknown[] = [], clips = { sounds: new Map(), media: async (...a: unknown[]) => { asked.push(a); return "/converted.mov"; } } as unknown as Clips;
  const v = await video({ size: [64, 64], fps: 30, color: "hlg" }, (v) => { v.track("a").add("n.mkv", { speed: 2, from: 1, duration: 1 }); }).load(), t = new Timeline(v, dir, engine!, clips);
  await t.open();
  const root = parseXml((await t.build({ lock: () => Promise.reject(new Error()) })).toXml()), p = elements(root, "producer")[1]!;
  assert.deepEqual([(asked[0] as unknown[]).slice(2, 4), (asked[0] as unknown[])[8]], [[15, 30], 2]);
  assert.deepEqual([properties(p)["resource"], p.attrs["out"]], ["2:/converted.mov", "29"]);
});

test("a converted part has every picture that is shown, once", { skip }, async () => {
  // Said to be transparent, so that it is converted on the processor.
  const clips = new Clips({ engine: engine!, dir, work: join(dir, "work"), video: { width: 64, height: 64, fps: [30, 1], color: "sdr" }, log: () => {} });
  const levels = async (speed: number, from: number, frames: number) => {
    const file = await clips.media(join(dir, "n.mkv"), { color: "sdr", alpha: true, fps: 30 }, from, frames, async () => ({ release: async () => {} }), false, true, undefined, speed);
    const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", file!, "-map", "0:v", "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
    return Array.from({ length: stdout.length / 4096 }, (_, i) => Math.round((stdout[i * 4096 + 2080]! * 219 / 255) / 2));
  };
  near(await levels(2, 10, 30), (i) => 2 * (i + 10), 30);
  near(await levels(1.5, 0, 20), (i) => 1.5 * i, 20);
  near(await levels(0.5, 60, 20), (i) => 30 + i / 2, 20);
  near(await levels(1 / 3, 150, 20), (i) => (150 + i) / 3, 20);
  // The rate of the file says where a part starts, also after half an hour.
  assert.deepEqual([rateAt([60, 1], 2), rateAt([60000, 1001], 1), rateAt([60, 1], 1 / 3), rateAt([60, 1], 25 / 24)], [[30, 1], [60000, 1001], [180, 1], [288, 5]]);
  for (const speed of [0.123, 1.234567, Math.PI, 0.7, 19.99]) { const [n, d] = rateAt([60000, 1001], speed); assert.ok(Math.abs((108000 * d) / n - (108000 * speed * 1001) / 60000) < 1e-4 && n < 2 ** 31, `${speed}: ${n}/${d}`); }
});

test("slow motion from late in a long recording: the file is larger than 4 GB, but takes no space", { skip }, async () => {
  const beep = join(dir, "long.mka"); // silence for half an hour and more, then a tone from 1602 s on
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*t*440)*gte(t,1602)':s=8000:d=1610", "-c:a", "flac", beep]);
  const p = new Project({ width: 64, height: 64, fps: [30, 1], hlg: false });
  p.add(p.track("a", "audio"), { path: beep, start: 0, from: 16010 * 30, frames: 20 * 30, speed: 0.1 }); // it begins 10 s in
  const copy = soundCopy(parseXml(p.toXml()), dir), mlt = join(dir, "l.mlt"), wav = join(dir, "l.wav"), out = join(dir, "long");
  await mkdir(out);
  await stretchSound(engine!, copy, dir, out);
  const [file] = await readdir(out), size = await stat(join(out, file!));
  assert.ok(size.size > 4.5e9 && size.blocks * 512 < 1e7, `${size.size} bytes, ${size.blocks * 512} on the disk`);
  await writeFile(mlt, formatXml(copy));
  await must("melt", engine!.melt, [mlt, "-consumer", `avformat:${wav}`, "video_off=1", "vn=1", "acodec=pcm_s16le", "ar=8000", "channels=1", "real_time=-1"], { env: { ...process.env, QT_QPA_PLATFORM: "offscreen" } });
  const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", wav, "-ac", "1", "-f", "f32le", "-"]), x = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~3))), first = x.findIndex((v) => Math.abs(v) > 0.05) / 8000;
  assert.ok(Math.abs(first - 10) < 0.5 && Math.abs(x.length / 8000 - 20) < 0.1, `the tone starts at ${first} s of ${x.length / 8000}`);
});

test("sound: in time with the picture, as high as before, and nothing of what was cut off", { skip }, async () => {
  // A tone of 440 Hz for a quarter of a second, once a second, for 8 seconds; the 4th one is 880 Hz.
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*t*if(between(t,4,5),880,440))*lt(mod(t,1),0.25)':s=44100:d=8", "-c:a", "pcm_s16le", join(dir, "beeps.wav")]);
  for (const [speed, from, late] of [[2, 1.5, 25], [1.5, 0, 25], [0.5, 2.5, 60], [5, 0.5, 25]] as const) {
    const p = new Project({ width: 64, height: 64, fps: [30, 1], hlg: false }), start = 7, frames = Math.floor((3 / speed) * 30), a = Math.round((from / speed) * 30);
    p.add(p.track("a", "audio"), { path: join(dir, "beeps.wav"), start, from: a, frames, speed });
    const copy = soundCopy(parseXml(p.toXml()), dir), mlt = join(dir, "s.mlt"), wav = join(dir, "s.wav");
    await stretchSound(engine!, copy, dir, dir);
    await writeFile(mlt, formatXml(copy));
    await must("melt", engine!.melt, [mlt, "-consumer", `avformat:${wav}`, "video_off=1", "vn=1", "acodec=pcm_s16le", "ar=48000", "channels=2", "real_time=-1"], { env: { ...process.env, QT_QPA_PLATFORM: "offscreen" } });
    const raw = (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", wav, "-ac", "1", "-f", "f32le", "-"])).stdout, x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~3)));
    const level = (t: number) => Math.hypot(...x.subarray(Math.round(t * 48000), Math.round(t * 48000) + 240)) / Math.sqrt(240), t0 = start / 30 - a / 30, end = (start + frames) / 30;
    const crossings = (t: number, d: number) => { let n = 0; for (let i = Math.round(t * 48000); i < (t + d) * 48000; i++) if (x[i]! < 0 && x[i + 1]! >= 0) n++; return n / d; };
    for (let t = 0; t < start / 30 - 0.01; t += 0.005) assert.ok(level(t) < 0.001, `${speed}: sound at ${t} s, before the clip`);
    for (let beep = Math.ceil(from + 0.3); beep / speed + t0 + 0.25 / speed < end; beep++) {
      const at = t0 + beep / speed;
      assert.ok(level(at + 0.08 / speed + 0.02) > 0.2, `${speed}: no beep ${beep} at ${at} s`);
      assert.ok(level(at - late / 1000 - 0.01) < 0.05 && level(at + 0.25 / speed + late / 1000) < 0.05, `${speed}: beep ${beep} isn't at ${at} s`);
      const hz = crossings(at + 0.02, Math.max(0.03, 0.2 / speed - 0.03));
      assert.ok(Math.abs(hz - (beep === 4 ? 880 : 440)) < 45, `${speed}: beep ${beep} has ${hz} Hz`);
    }
  }
});

test("sound: only what is mixed is made", { skip }, async () => {
  const p = new Project({ width: 64, height: 64, fps: [30, 1], hlg: false }), track = p.track("a", "audio"), path = join(dir, "n.mkv");
  p.add(track, { path, start: 0, frames: 40, speed: 2 });
  p.add(track, { path, start: 50, from: 10, frames: 100, speed: 0.5 });
  const kept = async (window: [number, number]) => {
    const copy = soundCopy(parseXml(p.toXml()), dir), out = await mkdtemp(join(dir, "part-"));
    await stretchSound(engine!, copy, dir, out, window);
    const now = elements(copy, "producer").map((e) => properties(e)["mlt_service"]).filter((s) => s !== "color"), files = await readdir(out);
    // The first sample that isn't silence, in frames.
    const first = await Promise.all(files.map(async (f) => { const b = await readFile(join(out, f)); return Math.floor((b.subarray(80).findIndex((x) => x !== 0) / 6 / 1600) + 0.05); }));
    return [now, first];
  };
  assert.deepEqual(await kept([0, 30]), [["avformat-novalidate", "timewarp"], [0]]);
  assert.deepEqual(await kept([70, 72]), [["timewarp", "avformat-novalidate"], [30]]);
  assert.deepEqual(await kept([42, 45]), [["timewarp", "timewarp"], []]);
});
