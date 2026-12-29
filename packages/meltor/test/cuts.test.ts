/** Cuts on the timeline: tracks and voices with the same cuts stay together, and what is really heard of them. */
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Clips } from "../src/clips.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import { volume } from "../src/filters.ts";
import { levels, mixedFrames, planSound, startMix } from "../src/mix.ts";
import { must } from "../src/process.ts";
import type { Project } from "../src/project.ts";
import { soundCopy } from "../src/sound.ts";
import { stretchSound } from "../src/speed.ts";
import { Timeline } from "../src/timeline.ts";
import { validate } from "../src/validate.ts";
import { loudness, verify } from "../src/verify.ts";
import { type Build, video, type VideoSettings } from "../src/video.ts";
import { formatXml, parseXml } from "../src/xml.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
const ffmpeg = (...args: string[]) => must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-nostdin", "-y", ...args]);
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-cuts-"));
  if (!engine) return;
  const sound = (source: string, name: string) => ffmpeg("-f", "lavfi", "-i", source, "-c:a", "pcm_f32le", join(dir, name));
  await sound("anoisesrc=d=20:c=white:r=48000:a=0.3:seed=5", "noise.wav");
  await sound("aevalsrc='0.8*eq(mod(n,24000),0)':s=48000:d=6", "clicks.wav");
  await sound("aevalsrc='0.7*sin(2*PI*440*t)|0.7*sin(2*PI*440*t)':s=48000:d=3", "hot.wav");
  await sound("aevalsrc='0.1*sin(2*PI*220*t)|0.1*sin(2*PI*330*t)|0.1*sin(2*PI*440*t)|0|0.1*sin(2*PI*550*t)|0.1*sin(2*PI*660*t)':c=5.1:s=48000:d=4", "surround.wav");
  await ffmpeg("-f", "lavfi", "-i", "color=gray:s=64x64:r=30:d=4", "-i", join(dir, "noise.wav"), "-shortest", "-c:v", "libsvtav1", "-preset", "12", "-c:a", "pcm_s24le", join(dir, "cam.mkv"));
});
after(() => rm(dir, { recursive: true, force: true }));

const build = async (settings: VideoSettings, make: Build): Promise<{ project: Project; timeline: Timeline }> => {
  const v = await video({ size: [64, 64], ...settings }, make).load(), timeline = new Timeline(v, dir, engine!, new Clips({ engine: engine!, dir, work: join(dir, "work"), video: v.format, log: () => {} }));
  await timeline.open();
  return { timeline, project: await timeline.build({ lock: () => Promise.reject(new Error("no GPU needed")), listen: true }) };
};
/** The left channel of what a render would hear, and the WAV. */
const mix = async (fps: number, make: Build, frames?: [number, number]): Promise<{ x: Float32Array; wav: string }> => {
  const { project } = await build({ fps }, make), out = await mkdtemp(join(dir, "mix-")), mlt = join(out, "s.mlt"), wav = join(out, "s.wav"), rate = project.fps[0] / project.fps[1];
  const copy = soundCopy(parseXml(project.toXml()), dir);
  await stretchSound(engine!, copy, dir, out, mixedFrames(frames, rate));
  await writeFile(mlt, formatXml(copy));
  const melt = await startMix(engine!, mlt, wav, join(out, "log"), planSound({ frames }), rate);
  try { await melt.done(); } finally { await melt.stop(); }
  const { stdout: b } = await ffmpeg("-i", wav, "-af", "pan=mono|c0=c0", "-f", "f32le", "-");
  return { x: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), wav };
};
/** The level from one second to another, in dB. */
const level = (x: Float32Array, from: number, to: number): number => { const part = x.subarray(Math.round(from * 48000), Math.round(to * 48000)); return 10 * Math.log10(part.reduce((s, v) => s + v * v, 0) / part.length + 1e-20); };

test("a camera and a voice with the same cuts stay together, without gaps", { skip }, async () => {
  for (const [fps, seconds] of [[25, 0.5], [25, 0.1], [59.94, 2.1], [30, 1 / 7]] as const) {
    const cuts = Array.from({ length: 40 }, (_, i) => ({ path: "noise.wav", from: i * 0.1, duration: seconds }));
    const { timeline: { shown }, project } = await build({ fps }, (v) => {
      v.voice("me", cuts);
      cuts.forEach((_, i) => {
        v.track("cam").add("cam.mkv", { from: i % 2, duration: seconds });
        v.track("placed").add("cam.mkv", { start: i * seconds, duration: seconds });
      });
    }), of = (track: string) => shown.filter((s) => s.track === track).map((s) => [s.start, s.end]);
    assert.deepEqual(of("cam"), of("me"), `${seconds} s at ${fps} fps`);
    assert.deepEqual(of("placed"), of("me"), `${seconds} s at ${fps} fps`);
    of("cam").forEach(([start], i, all) => assert.ok(!i || start === all[i - 1]![1]));
    assert.equal(project.length, Math.round((40 * seconds * project.fps[0]) / project.fps[1]));
  }
  const lengths = async (make: Build) => (await build({ fps: 25 }, make)).timeline.shown.map((s) => s.end - s.start);
  assert.deepEqual(await lengths((v) => { for (let i = 0; i < 4; i++) v.track("a").add("cam.mkv", { duration: 0.5 }); }), [12, 13, 13, 12]);
  // A clip as long as its source keeps that length wherever it is, and clips just under a frame have one.
  assert.deepEqual(await lengths((v) => { v.track("a").add("cam.mkv", { duration: 0.5 }).add("cam.mkv").add("cam.mkv", { duration: 0.5 }).add("cam.mkv", { from: 1 }); }), [12, 100, 13, 75]);
  assert.deepEqual(await lengths((v) => { for (let i = 0; i < 3; i++) v.track("a").add("cam.mkv", { duration: 0.03 }); }), [1, 1, 1]);
});

test("a clip that is too long says how many seconds of its source it needs", { skip }, async () => {
  await assert.rejects(build({ fps: 30 }, (v) => { v.track("a").add("cam.mkv", { from: 3, duration: 1, speed: 2 }); }), /it needs 5 s of source, which is 4 s long\. Shorten it, or set hold: true/);
  await assert.rejects(build({ fps: 30 }, (v) => { v.track("a").add("cam.mkv", { from: 5 }); }), /nothing is left after 5 s; the source is 4 s long/);
  await assert.rejects(build({ fps: 30 }, (v) => { v.voice("me", [{ path: "noise.wav", duration: 0.001 }]); }), /voice "me" is shorter than one frame/);
});

test("the voice is in time to the sample with noise reduction, at every frame rate", { skip }, async () => {
  for (const fps of [24, 25, 29.97, 30, 50, 60]) {
    const { x } = await mix(fps, (v) => { v.voice("me", [{ path: "clicks.wav", duration: 2 }, { path: "clicks.wav", from: 3, duration: 2 }]); });
    const { project } = await build({ fps }, (v) => { v.voice("me", [{ path: "clicks.wav", duration: 2 }]); }), mlt = join(dir, "voice.mlt");
    await writeFile(mlt, project.toXml());
    assert.deepEqual(await validate(mlt, engine!), { errors: [], warnings: [] });
    for (const at of [1, 1.5, 2.5, 3, 3.5]) {
      const c = Math.round(at * 48000), part = x.subarray(c - 4000, c + 4000), peak = part.reduce((best, v, i) => (Math.abs(v) > Math.abs(part[best]!) ? i : best), 0) - 4000;
      // At 29.97 fps, 3 s and 2 s are not whole frames.
      assert.ok(Math.abs(peak) <= (fps === 29.97 ? 100 : 2), `${fps} fps: the click at ${at} s is ${peak} samples late`);
    }
  }
});

test("a range has the sound of the whole video, from its first sample on", { skip }, async () => {
  const make: Build = (v) => { v.voice("me", [{ path: "noise.wav", from: 1, duration: 3 }, { path: "noise.wav", from: 9, duration: 5 }]); };
  for (const fps of [30, 29.97]) {
    const [all, part] = [await mix(fps, make), await mix(fps, make, [210, 239])], at = Math.round((210 * 48000) / (fps === 30 ? 30 : 30000 / 1001));
    assert.equal(part.x.length, Math.round((30 * 48000) / (fps === 30 ? 30 : 30000 / 1001)));
    const other = part.x.map((v, i) => v - all.x[at + i]!);
    assert.ok(level(other, 0, 0.05) < level(all.x, 7, 7.5) - 25, String(level(other, 0, 0.05)));
  }
});

test("a mix above 0 dBFS is kept until it is turned down", { skip }, async () => {
  const { x, wav } = await mix(30, (v) => { for (const n of ["a", "b"]) v.audio(n).add("hot.wav"); }), l = levels(await loudness(engine!, wav), planSound({}));
  assert.ok(Math.abs(Math.max(...x.subarray(48000, 96000)) - 1.4) < 0.01 && Math.abs(l.peak - 2.9) < 0.15 && !l.limited && Math.abs(l.after - (l.peak + l.gain)) < 0.02, JSON.stringify(l));
});

test("a held clip is silent after its source's end, and a clip after it is not", { skip }, async () => {
  for (const [from, speed, own] of [[3, 1, 1], [3, 2, 0.5], [5, 1, 0]] as const) {
    const { x } = await mix(30, (v) => { v.track("a").add("cam.mkv", { from, speed, duration: 2, hold: true }).add("cam.mkv", { duration: 0.5 }); });
    if (own) assert.ok(level(x, 0, own - 0.05) > -25);
    assert.ok(level(x, own, 1.99) < -100, `${from} s, ${speed}: ${level(x, own, 1.99)}`);
    assert.ok(level(x, 2.05, 2.45) > -25);
  }
});

test("5.1 is as loud at any speed", { skip }, async () => {
  const [plain, slower, faster] = [await mix(30, (v) => { v.audio("a").add("surround.wav", { duration: 1.5 }); }), await mix(30, (v) => { v.audio("a").add("surround.wav", { duration: 1.5, speed: 0.99 }); }), await mix(30, (v) => { v.audio("a").add("surround.wav", { duration: 1.5, speed: 2 }); })].map(({ x }) => level(x, 0.3, 1.3));
  assert.ok(Math.abs(plain! - slower!) < 0.3 && Math.abs(plain! - faster!) < 0.3, `${plain} ${slower} ${faster}`);
});

test("a camera file is silent next to its voice, also through a link", { skip }, async () => {
  await symlink("cam.mkv", join(dir, "link.mkv"));
  const { project } = await build({ fps: 30 }, (v) => { v.track("a").add("link.mkv"); v.voice("me", [{ path: "./cam.mkv", duration: 2 }]); });
  assert.match(project.toXml(), /link\.mkv<\/property>[^]*?name="audio_index">-1</);
});

test("music doesn't go down under a voice that is turned off", { skip }, async () => {
  const under = async (make: Build) => { const { project } = await build({ fps: 30 }, (v) => { void make(v); v.audio("music").add("hot.wav", { duck: { under: "me", attack: 0.1, release: 0.1, gap: 0 } }); }); return /hot\.wav[^]*?name="level">([^<]*)/.exec(project.toXml())?.[1]; };
  assert.equal(await under((v) => { v.audio("me").add("noise.wav", { duration: 3 }); }), "0=-8;89=-8");
  assert.equal(await under((v) => { v.audio("me").add("noise.wav", { duration: 3, volume: -60 }); }), undefined);
  assert.equal(await under((v) => { v.audio("me").add("noise.wav", { duration: 3, volume: -30, filters: [volume(-30)] }); }), undefined);
  assert.equal(await under((v) => { v.voice("me", [{ path: "noise.wav", duration: 3 }], { filters: [volume(-100)] }); }), undefined);
  assert.equal(await under((v) => { v.audio("me").add("noise.wav", { duration: 3, filters: [volume([[0, -100], [1, -100, "hold"], [2, 0]])] }); }), "0=0;57=0;60=-8;89=-8");
});

test("sounds shorter than 0.4 s have a loudness, and silence is called that", { skip }, async () => {
  const cut = async (name: string, seconds: number, source = "noise.wav") => { const f = join(dir, name); await ffmpeg("-i", join(dir, source), "-t", String(seconds), "-c:a", "pcm_f32le", f); return f; };
  const whole = await loudness(engine!, await cut("long.wav", 3));
  for (const seconds of [0.1, 0.2, 0.35]) { const l = await loudness(engine!, await cut("short.wav", seconds)); assert.ok(Math.abs(l.lufs - whole.lufs) < 1, `${seconds} s: ${l.lufs}, not ${whole.lufs}`); }
  await ffmpeg("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "0.2", join(dir, "nothing.wav"));
  assert.deepEqual(await loudness(engine!, join(dir, "nothing.wav")), { lufs: -70, peak: -Infinity });
  await ffmpeg("-i", join(dir, "cam.mkv"), "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-map", "0:v", "-map", "1:a", "-shortest", "-c:v", "copy", "-c:a", "libopus", join(dir, "silent.mkv"));
  assert.match((await verify(engine!, join(dir, "silent.mkv"))).found.join("; "), /the sound is silent/);
});
