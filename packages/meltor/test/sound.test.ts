/** The sound: gain and peak limit, `meltor sound`, new sound for a finished file, and how sound and picture lie in a file. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { link, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { finishAv1, LUT_MIME, defaultLut } from "../src/hdr10.ts";
import { encodeSound, levels, mux, planSound, soundFilter } from "../src/mix.ts";
import { exec, must } from "../src/process.ts";
import { Project } from "../src/project.ts";
import { Run } from "../src/run.ts";
import { describeReport, distinct, measureSound, replaceSound, soundCopy } from "../src/sound.ts";
import { findIn, interleaving, loudness, verify } from "../src/verify.ts";
import { elements, parseXml } from "../src/xml.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-sound-")); });
after(() => rm(dir, { recursive: true, force: true }));

const ffmpeg = async (...args: string[]) => (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-nostdin", "-y", ...args])).stdout;
const make = async (name: string, ...args: string[]) => { const f = join(dir, name); await ffmpeg(...args, f); return f; };
/** What a stream decodes to, or its packets as they are. */
const md5 = async (file: string, stream: string, ...args: string[]) => (await ffmpeg("-i", file, "-map", `0:${stream}`, ...args, "-f", "md5", "-")).toString();
const right = async (file: string) => { const b = await ffmpeg("-i", file, "-af", "pan=mono|c0=c1", "-c:a", "pcm_f32le", "-f", "f32le", "-"); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
/** Short loud tones on the left, quiet noise on the right that a limiter hardly changes, and an odd number of samples. */
const LOUD = ["-f", "lavfi", "-i", "aevalsrc='1.6*sin(2*PI*997*t)*lt(mod(t,0.5),0.05)':s=48000:d=5.0123", "-f", "lavfi", "-i", "anoisesrc=d=5.0123:seed=3:r=48000:a=0.1", "-filter_complex", "[0:a][1:a]join=inputs=2:channel_layout=stereo", "-c:a", "pcm_f32le"];
const PICTURE = ["-c:v", "libsvtav1", "-preset", "12", "-g", "30"];
/** A pink noise that is the same every time. */
const noise = (seconds: number, seed: number, volume: number) => ["-f", "lavfi", "-i", `anoisesrc=d=${seconds}:seed=${seed}:r=48000:a=${volume}:c=pink`, "-ac", "2", "-c:a", "pcm_s24le"];
/** A project with one sound file, as long as `frames` at 30 fps. */
const project = async (name: string, sound: string, frames: number, hlg = false): Promise<string> => {
  const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg }), f = join(dir, name);
  p.add(p.track("scene", "video"), { path: "/not-rendered.mp4", start: 0, frames });
  p.add(p.track("sound", "audio"), { path: sound, start: 0, frames });
  await writeFile(f, p.toXml());
  return f;
};

test("peak limit: on at -1, off with --lufs off, and only used when the peak would be above it", () => {
  assert.deepEqual([planSound({}), planSound({ lufs: null }), planSound({ lufs: null, peak: -2 }), planSound({ peak: null })].map((p) => [p.lufs, p.peak]), [[-14, -1], [null, null], [null, -2], [-14, null]]);
  for (const peak of [0.1, -25, NaN]) assert.throws(() => planSound({ peak }), /expected -24 to 0 dBFS/);
  const at = (lufs: number, peak: number, plan = planSound({})) => { const l = levels({ lufs, peak }, plan); return [l.gain, l.after, l.limited, l.silent]; };
  assert.deepEqual([at(-20, -8), at(-20, -7), at(-20, -6.9), at(-70, -Infinity)], [[6, -2, false, false], [6, -1, false, false], [6, -0.9, true, false], [0, -Infinity, false, true]]);
  assert.deepEqual([at(-20, 0.5, planSound({ lufs: null })), at(-20, 0.5, planSound({ lufs: null, peak: -1 })), at(-20, 0.5, planSound({ peak: null }))], [[0, 0.5, false, false], [0, 0.5, true, false], [6, 6.5, false, false]]);
  assert.deepEqual([soundFilter({ gain: 0, limited: false }, -1), soundFilter({ gain: 2.5, limited: false }, -1)], [[], ["volume=2.5dB"]]);
});

test("the loudest moments are apart from each other", () => {
  const all = [[1, -3], [1.1, -2], [1.2, -2.5], [2.1, -4], [5, -9], [1.9, -3.5]].map(([at, peak]) => ({ at: at!, peak: peak! }));
  assert.deepEqual(distinct(all).map((m) => m.at), [1.1, 2.1, 5]);
  assert.deepEqual(distinct(all, 2).map((m) => m.at), [1.1, 2.1]);
});

test("the limiter moves nothing in time and keeps the number of samples", { skip }, async () => {
  const src = await make("loud.wav", ...LOUD), out = await make("limited.wav", "-i", src, "-af", soundFilter({ gain: 3, limited: true }, -1).join(","), "-c:a", "pcm_f32le");
  assert.ok((await loudness(engine!, src)).peak > 1);
  assert.ok((await loudness(engine!, out)).peak <= -0.8);
  const [a, b] = [await right(src), await right(out)];
  assert.equal(b.length, a.length);
  // Noise that is found at its own place, to the sample, also in the last 40 ms.
  for (const from of [0, 60000, a.length - 2000]) { const { lag, likeness } = findIn(a, b.slice(from, from + 2000)); assert.equal(lag, from); assert.ok(likeness > 0.95, String(likeness)); }
});

test("a loud sound ends below the limit as Opus, a quiet one is what it was without a limiter", { skip }, async () => {
  for (const src of [await make("loud.wav", ...LOUD), await make("noise.wav", ...noise(4, 1, 0.5))]) {
    const l = levels(await loudness(engine!, src), planSound({ lufs: -3 })), out = join(dir, "loud.mka"), lines: string[] = [];
    assert.ok(l.limited, JSON.stringify(l));
    await encodeSound(engine!, src, out, l, "320k", (x) => lines.push(x));
    const { peak } = await loudness(engine!, out);
    assert.ok(peak <= -1, `${peak}\n${lines.join("\n")}`);
    assert.equal((await right(out)).length, (await right(src)).length);
  }
  const quiet = await make("quiet.wav", ...noise(4, 2, 0.05)), l = levels(await loudness(engine!, quiet), planSound({ lufs: -20 })), out = join(dir, "quiet.mka");
  assert.ok(!l.limited && l.gain > 0);
  await encodeSound(engine!, quiet, out, l, "320k", assert.fail);
  assert.equal(await md5(out, "a:0"), await md5(await make("before.mka", "-i", quiet, "-af", `volume=${l.gain}dB`, "-c:a", "libopus", "-b:a", "320k"), "a:0"));
});

test("sound behind the picture is found, in .mkv and in .mp4", { skip }, async () => {
  const picture = await make("picture.mp4", "-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=6,format=yuv420p10le", ...PICTURE), opus = await make("six.mka", ...noise(6, 4, 0.1), "-c:a", "libopus");
  await writeFile(join(dir, "some.cube"), defaultLut());
  const withTable = await make("table.mkv", "-i", picture, "-c", "copy", "-attach", join(dir, "some.cube"), "-metadata:s:t", `mimetype=${LUT_MIME}`);
  for (const ext of ["mkv", "mp4"]) {
    const good = join(dir, `good.${ext}`);
    await mux(engine!, picture, opus, good, 180);
    assert.ok((await interleaving(engine!, good)).gap < 0.2);
    assert.deepEqual((await verify(engine!, good)).problems, []);
  }
  // What went wrong once: an attachment is copied too, and FFmpeg doesn't wait for the sound.
  const bad = await make("bad.mkv", "-i", withTable, "-i", opus, "-map", "0:v", "-map", "1:a", "-map", "0:t", "-c", "copy", "-max_interleave_delta", "1000");
  const badMp4 = await make("bad.mp4", "-i", bad, "-map", "0:v", "-map", "0:a", "-c", "copy", "-max_interleave_delta", "1000");
  for (const f of [bad, badMp4]) {
    assert.ok((await interleaving(engine!, f)).gap > 4, f);
    assert.match((await verify(engine!, f)).problems.join("; "), /picture and sound are \d\.\d s apart in the file \(at 0\.\d s\), so players go silent/);
  }
  const fixed = join(dir, "fixed.mkv");
  await mux(engine!, withTable, opus, fixed, 180, [], true);
  assert.ok((await interleaving(engine!, fixed)).gap < 0.2);
  assert.equal((await interleaving(engine!, picture)).gap, 0);
});

test("a project's sound is measured without its picture, also silence and no sound at all", { skip }, async () => {
  const beep = await make("beep.wav", "-f", "lavfi", "-i", "aevalsrc='0.02*sin(2*PI*300*t)+0.5*sin(2*PI*900*t)*between(t,2.5,2.7)+0.25*sin(2*PI*900*t)*between(t,4.05,4.15)':s=48000:d=6", "-ac", "2", "-c:a", "pcm_s24le");
  const mlt = await project("beep.mlt", beep, 180), work = join(dir, "measure"), r = await measureSound(engine!, mlt, {}, work);
  for (const [i, at] of [2.55, 4.05].entries()) assert.ok(Math.abs(r.moments[i]!.at - at) <= 0.1, JSON.stringify(r.moments));
  assert.ok(Math.abs(r.moments[0]!.peak - r.after) < 0.3 && Math.abs(r.lufs + r.gain + 14) < 0.02, JSON.stringify(r));
  const part = await measureSound(engine!, mlt, { frames: [90, 179] }, work);
  assert.ok(Math.abs(part.moments[0]!.at - 4.1) <= 0.1, "seconds of the timeline, not of the part");
  assert.deepEqual(await readdir(work), []);
  const nothing = await make("nothing.wav", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "6"), p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: false });
  p.add(p.track("scene", "video"), { path: "/not-rendered.mp4", start: 0, frames: 60 });
  await writeFile(join(dir, "none.mlt"), p.toXml());
  for (const f of [await project("nothing.mlt", nothing, 180), join(dir, "none.mlt")]) {
    const s = await measureSound(engine!, f, {}, work);
    assert.deepEqual([s.silent, s.gain, s.limited, s.moments], [true, 0, false, []]);
    assert.match(describeReport(s).join("\n"), /silent/);
  }
});

test("clips without sound are blanks of the same length in the copy that is mixed", async () => {
  const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: false }), t = p.track("v", "video");
  p.add(t, { path: "/scene.mp4", start: 5, from: 7, frames: 20 });
  p.add(t, { path: "/cam.mp4", start: 25, frames: 10, audio: true });
  const copy = soundCopy(parseXml(p.toXml()), "/folder"), list = elements(copy, "playlist").find((l) => l.attrs["id"] === "pl-v")!;
  assert.deepEqual(elements(list).filter((e) => e.tag !== "property").map((e) => [e.tag, e.attrs["length"]]), [["blank", "5"], ["blank", "20"], ["entry", undefined]]);
  assert.ok(!elements(copy, "producer").some((e) => e.attrs["id"] === "p1"));
});

test("a video file's sound: scenes and conversions that are missing are not made", { skip }, async () => {
  const beep = "aevalsrc='0.5*sin(2*PI*900*t)*between(t,3,3.2)':s=48000:d=5", home = await mkdtemp(join(dir, "video-")), lines: string[] = [];
  await ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x192:r=25:d=5", "-f", "lavfi", "-i", beep, ...PICTURE, "-c:a", "libopus", "-ac", "2", join(home, "sdr.mp4"));
  await writeFile(join(home, "scene.txt"), "one");
  await writeFile(join(home, "video.ts"), `import { video } from ${JSON.stringify(join(import.meta.dirname, "../src/video.ts"))};
const scene = { name: "scene", plugin: "test 1", file: "scene.txt", gpu: true, inputs: () => ["scene.txt"], output: { width: 320, height: 192, frames: 60, color: "sdr" }, render: () => { throw new Error("rendered"); } };
const { frames: _, ...output } = scene.output, long = { ...scene, name: "long", output };
export default video({ size: [320, 192], fps: 30, color: "hlg" }, (v) => { v.track("a").add(process.env.MELTOR_TEST_LONG ? long : scene).add("sdr.mp4", { from: 2, duration: 2 }); });\n`);
  const r = await new Run(join(home, "video.ts"), { log: (l) => lines.push(l) }).sound();
  assert.ok(Math.abs(r.moments[0]!.at - 3.1) <= 0.15, JSON.stringify(r.moments)); // 2 s of scene, and 1 s into the clip
  assert.ok(!existsSync(join(home, ".meltor/clips")) && !lines.some((l) => /converting|GPU/.test(l)), lines.join("\n"));
  const cli = (...args: string[]) => exec(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args], { env: { ...process.env, MELTOR_TEST_LONG: args.includes("--lufs") ? "1" : "" } });
  assert.match((await cli("sound", join(home, "video.ts"), "--peak", "-12")).stdout.toString(), /limiter \(-12 dBFS\) would act\nloudest moments, after the gain:\n +3\.\d s/);
  assert.match((await cli("sound", join(home, "video.ts"), "--lufs", "-16")).stderr, /length of clip "long" is known only after it is rendered.*render it first/);
  assert.match((await cli("sound", join(home, "video.ts"), "--cq", "3")).stderr, /--cq: not for meltor sound/);
  assert.match((await cli(join(home, "video.ts"), "--replace-sound", "x.mkv", "--preset", "youtube")).stderr, /--preset: not for --replace-sound/);
});

test("new sound for a finished HDR10 file: its picture, metadata and SDR table stay", { skip }, async () => {
  const hlg = await make("hlg.mp4", "-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=4,format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv", ...PICTURE), pq = join(dir, "pq.mp4");
  await finishAv1(engine!, hlg, pq, "30/1", { peak: 1000, maxCll: 400, maxFall: 100 });
  const opus = await make("old.mka", ...noise(4, 5, 0.1), "-c:a", "libopus"), next = await make("next.wav", ...noise(4, 6, 0.1)), work = join(dir, "replace"), lines: string[] = [], log = (l: string) => lines.push(l);
  await writeFile(join(dir, "hdr2sdr.cube"), defaultLut());
  const mlt = await project("next.mlt", next, 120, true);
  for (const ext of ["mkv", "mp4"]) {
    const old = join(dir, `old.${ext}`), out = join(dir, `new.${ext}`), lut = ext === "mkv";
    await mux(engine!, pq, opus, old, 120, lut ? ["-attach", join(dir, "hdr2sdr.cube"), "-metadata:s:t", `mimetype=${LUT_MIME}`] : []);
    const before = await md5(old, "a:0");
    await replaceSound(engine!, mlt, old, out, {}, work, log);
    const { found, problems } = await verify(engine!, out, { transfer: "pq", frames: 120, lut, metadata: true });
    assert.deepEqual(problems, []);
    assert.match(found.join("; "), new RegExp(`HDR10; mastering peak 1000 nits; MaxCLL 400, MaxFALL 100; HDR metadata in the video stream; ${lut ? "SDR table hdr2sdr.cube \\(33 points\\)" : "no SDR table"}`));
    assert.equal(await md5(out, "v:0", "-c", "copy"), await md5(old, "v:0", "-c", "copy"));
    assert.equal(await md5(old, "a:0"), before);
    const [want, got] = [await right(next), await right(out)], { lag, likeness } = findIn(want, got.slice(48000, 96000));
    assert.deepEqual([got.length, lag], [want.length, 48000]);
    assert.ok(likeness > 0.9, String(likeness));
    assert.ok(Math.abs((await loudness(engine!, out)).lufs + 14) < 0.5);

    const rejects = (project: string, to: string, why: RegExp) => assert.rejects(replaceSound(engine!, project, old, to, {}, work, log), why);
    await rejects(await project("short.mlt", next, 119, true), join(dir, `no.${ext}`), /has 120 frames and the project 119/);
    await rejects(await project("sdr.mlt", next, 120), join(dir, `no.${ext}`), /is HDR and the project is SDR/);
    await rejects(mlt, old, /is the file whose picture is copied/);
    await link(old, join(dir, `link.${ext}`));
    await rejects(mlt, join(dir, `link.${ext}`), /is the file whose picture is copied/);
    await rename(join(dir, `link.${ext}`), join(dir, `.left.part.${ext}`)); // what a render that failed leaves
    await rejects(mlt, join(dir, `left.${ext}`), /is the file whose picture is copied/);
    assert.ok(existsSync(join(dir, `.left.part.${ext}`)));
    await rejects(mlt, join(dir, lut ? "no.mp4" : "no.mkv"), /has to be a/);
  }
  assert.deepEqual((await readdir(dir)).filter((f) => f.startsWith("no.") || f.startsWith(".no") || f.startsWith(".new")), []);
  assert.deepEqual(await readdir(work), []);
});
