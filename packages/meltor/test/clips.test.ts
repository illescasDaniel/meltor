/** Timeline and change detection with a small plugin that draws test patterns with the engine's ffmpeg (no graphics card). */
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { type Clip, soundId } from "../src/clip.ts";
import { Clips, fileName, type Job } from "../src/clips.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import { convert, fits, probe } from "../src/media.ts";
import { exec, must } from "../src/process.ts";
import type { Project } from "../src/project.ts";
import { Timeline } from "../src/timeline.ts";
import { type Build, video } from "../src/video.ts";

let engine: Engine | undefined, dir = "", renders: string[] = [];
try { engine = findEngine(); } catch { /* the tests below are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
let locks = 0;
const lock = async () => { locks++; return { release: async () => {} }; };
const nvenc = async () => !(await exec(engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=s=320x240", "-frames:v", "1", "-c:v", "hevc_nvenc", "-f", "null", "-"])).code;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-test-"));
  if (!engine) return;
  await writeFile(join(dir, "scene.txt"), "one");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2", "-f", "lavfi", "-i", "sine=d=2"], "sound.mp4");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1"], "silent.mp4");
  await must("tone", engine.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=d=2", join(dir, "tone.wav")]);
  await must("picture", engine.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x64", "-frames:v", "1", join(dir, "picture.png")]);
});
after(() => rm(dir, { recursive: true, force: true }));

const TAGS = ["-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"];
const ffmpeg = (args: string[], out: string) => must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", ...args, "-c:v", "mpeg4", ...TAGS, join(dir, out)]);

function pattern(o: Partial<Clip> & { source?: string; frames?: number; options?: object } = {}): Clip {
  const { source = "testsrc2=s=320x180:r=30", frames = 30, ...rest } = o;
  return {
    name: "pattern", plugin: "test 1", file: "scene.txt", gpu: false, inputs: () => ["scene.txt"],
    output: { width: 320, height: 180, frames, color: "sdr" },
    render: async (out) => { renders.push(rest.name ?? "pattern"); await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", source, "-frames:v", String(frames), "-c:v", "mpeg4", ...TAGS, out]); },
    ...rest,
  };
}

/** Like `meltor video.ts --mlt`, without the checks of the finished project. */
async function run(build: Build, { force = false, dry = false as boolean | "names", color = "sdr" as "sdr" | "hlg", scenes = undefined as number | undefined } = {}): Promise<{ jobs: Job[];  project: Project; rendered: string[]; why: string[]; log: string[]; clips: Clips }> {
  const v = await video({ size: [320, 180], fps: 30, color }, build).load(), log: string[] = [];
  renders = [];
  const clips = new Clips({ engine: engine!, dir, work: join(dir, ".meltor"), video: v.format, scenes, log: (l) => log.push(l) });
  const timeline = new Timeline(v, dir, engine!, clips);
  await timeline.open();
  const jobs = [...timeline.jobs.values()], why = jobs.map((j) => (j.done ? "current" : j.why));
  if (!dry) await clips.render(jobs, lock, () => force);
  return { project: await timeline.build({ lock, dry }), jobs, rendered: renders, why, log, clips };
}
const fresh = async (t: TestContext) => { await rm(join(dir, ".meltor"), { recursive: true, force: true }); t.after(() => writeFile(join(dir, "scene.txt"), "one")); };
const one = (c = pattern()): Build => (v) => { v.track("a").add(c); };

test("an unchanged clip is not rendered again; a changed input is, and going back finds the old one", { skip }, async (t) => {
  await fresh(t);
  assert.deepEqual((await run(one())).rendered, ["pattern"]);
  assert.deepEqual((await run(one())).rendered, []);
  await writeFile(join(dir, "scene.txt"), "two");
  const second = await run(one());
  assert.deepEqual([second.rendered, second.why], [["pattern"], ["changed: scene.txt"]]);
  await writeFile(join(dir, "scene.txt"), "one");
  assert.deepEqual((await run(one())).rendered, []);
  assert.deepEqual((await run(one(), { force: true })).rendered, ["pattern"]);
});

test("options and the plugin's version decide too", { skip }, async (t) => {
  await fresh(t);
  await run(one());
  assert.match((await run(one(pattern({ options: { props: { x: 1 } } })))).why[0]!, /options/);
  assert.deepEqual((await run(one(pattern({ plugin: "test 2" })))).rendered, ["pattern"]);
  // With a recipe, a new version of the plugin keeps the clips until the recipe changes. "test 1" was rendered without one.
  assert.deepEqual((await run(one(pattern({ plugin: "test 3", recipe: "test 1" })))).rendered, []);
  assert.deepEqual((await run(one(pattern({ plugin: "test 3", recipe: "test 3" })))).rendered, ["pattern"]);
});

test("a transparent clip is stored as PNG with the very pixels MLT would read from the ProRes", { skip }, async (t) => {
  await fresh(t);
  const prores = (out: string) => must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='X*255/W'",
    "-frames:v", "3", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le", "-c:v", "prores_ks", "-profile:v", "4444", "-colorspace", "bt709", "-color_range", "tv", out]);
  const pixels = async (file: string, ...filter: string[]) => (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", file, ...filter, "-pix_fmt", "rgba", "-f", "md5", "-"])).stdout.toString();
  const { jobs } = await run(one(pattern({ output: { width: 320, height: 180, frames: 3, color: "sdr", alpha: true }, render: async (out) => { await prores(out); } })));
  const stored = (await probe(engine!, jobs[0]!.file)).video!;
  assert.deepEqual([stored.codec, stored.pixelFormat, stored.alpha], ["png", "rgba", true]);
  const raw = join(dir, "glass.mov");
  await prores(raw);
  // MLT's flags for YUV to RGB.
  assert.equal(await pixels(jobs[0]!.file), await pixels(raw, "-vf", "scale=flags=neighbor+accurate_rnd+full_chroma_int,format=rgba"));
});

test("a converted clip of a detailed picture is not held to the bitrate of NVENC's level", { skip }, async (t) => {
  if (!(await nvenc())) return t.skip("no NVENC");
  const noise = join(dir, "noise.mkv"), out = join(dir, "noise.mp4");
  await must("noise", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=gray:s=640x360:r=60:d=1,noise=alls=80:allf=t", "-c:v", "ffv1", noise]);
  await convert(engine!, noise, out, { source: { color: "sdr", alpha: false, fps: [60, 1] }, video: { width: 640, height: 360, fps: [60, 1], color: "hlg" } });
  // One second. The level of this size allows a few Mbit; this noise takes far more.
  assert.ok((await stat(out)).size > 3e6, `${(await stat(out)).size} bytes`);
});

test("in an HLG video an SVG file becomes a clip, in an SDR one MLT reads it", { skip }, async (t) => {
  await fresh(t);
  await writeFile(join(dir, "card.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="20" fill="#fff"/></svg>`); // transparent: converted without a graphics card
  const build: Build = (v) => { v.track("a").add("card.svg", { duration: 1 }).add("card.svg", { duration: 1 }); }, resource = (p: Project) => [...p.toXml().matchAll(/name="resource">([^<]*card[^<]*)</g)].map((m) => basename(m[1]!));
  const hlg = await run(build, { color: "hlg" });
  assert.match(resource(hlg.project).join(), /^(card\.svg\.png-[0-9a-f]{16}\.mov),\1$/);
  assert.equal(hlg.log.filter((l) => l.startsWith("converting card.svg (SDR, one frame)")).length, 1, hlg.log.join("\n"));
  assert.deepEqual((await run(build, { color: "hlg" })).log, []);
  assert.deepEqual((await readdir(join(dir, ".meltor"))), ["clips"]);
  for (const o of [{}, { color: "hlg" as const, dry: true }]) assert.deepEqual(resource((await run(build, o)).project), ["card.svg", "card.svg"]);
  // The same names without the finished files, for --replace-sound.
  await rm(join(dir, ".meltor/clips"), { recursive: true });
  assert.deepEqual(resource((await run(build, { color: "hlg", dry: "names" })).project), resource(hlg.project));
});

test("a file that is only a step on the way is always encoded, others that fit are kept", { skip }, async (t) => {
  const video = { width: 320, height: 180, fps: [30, 1] as [number, number], color: "sdr" as const }, source = { color: "sdr" as const, fps: 30 };
  assert.deepEqual([fits({ source, video }), fits({ source: { ...source, intermediate: false }, video }), fits({ source: { ...source, intermediate: true }, video })], [true, true, false]);
  await fresh(t);
  locks = 0;
  const kept = (await run(one())).jobs[0]!;
  assert.deepEqual([(await probe(engine!, kept.file)).video!.codec, locks], ["mpeg4", 0]);
  if (!(await nvenc())) return t.skip("no NVENC");
  const lossless = pattern({ name: "lossless", output: { width: 320, height: 180, frames: 30, color: "sdr", intermediate: true },
    render: async (out) => { await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30", "-frames:v", "30", "-c:v", "ffv1", ...TAGS, "-f", "matroska", out]); } });
  const { jobs } = await run(one(lossless)), got = (await probe(engine!, jobs[0]!.file)).video!;
  assert.deepEqual([got.codec, got.matrix, jobs[0]!.done!.frames, locks], ["hevc", "bt709", 30, 1]);
  assert.ok(!(await readdir(join(dir, ".meltor/clips"))).some((f) => /\.(raw|part)\./.test(f)));
  assert.deepEqual((await run(one(lossless))).why, ["current"]);
});

test("a converted part with sound has a name of its own, so that one from before its sound was exact is not used", { skip }, async () => {
  const work = await mkdtemp(join(dir, "names-")), format = { width: 320, height: 180, fps: [30, 1] as const, color: "sdr" as const };
  const clips = new Clips({ engine: engine!, dir, work, video: format, log: () => {} }), part = (sound: boolean, dry = false) => clips.media(join(dir, "sound.mp4"), { color: "sdr", alpha: true, fps: 30 }, 5, 10, lock, dry, sound);
  const without = await part(false);
  assert.equal(await part(true, true), undefined);
  assert.notEqual(await part(true), without);
  assert.equal(await part(false, true), without);
});

test("unused clips: older versions and leftovers, not what the video uses", { skip }, async (t) => {
  await fresh(t);
  const build: Build = (v) => { v.track("a").add(pattern({ output: { width: 320, height: 180, frames: 30, color: "hlg" } })); v.track("b").add("glass.png", { duration: 1 }); }, hlg = { color: "hlg" as const };
  // Transparent, so it is converted on the CPU: this test must work without a graphics card.
  await must("picture", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x64,format=rgba,colorchannelmixer=aa=0.5", "-frames:v", "1", join(dir, "glass.png")]);
  await run(build, hlg);
  await writeFile(join(dir, "scene.txt"), "two");
  await run(build, hlg);
  const folder = join(dir, ".meltor/clips"), all = await readdir(folder);
  assert.equal(all.filter((f) => f.startsWith("pattern-") && f.endsWith(".mp4")).length, 2);
  assert.equal(all.filter((f) => f.startsWith("glass.png-") && f.endsWith(".mov")).length, 1);
  await writeFile(join(folder, "mine.mov"), "not Meltor's");
  await writeFile(join(folder, "new-0123456789abcdef.part.mov"), "being written");
  await writeFile(join(folder, "old-0123456789abcdef.raw.mp4"), "left over");
  await utimes(join(folder, "old-0123456789abcdef.raw.mp4"), new Date(0), new Date(0));
  const { clips, jobs } = await run(build, { ...hlg, dry: true }), unused = await clips.unused(jobs);
  assert.deepEqual(unused.map((u) => [u.name, u.files.length]), [["pattern", 2], ["old", 1]]);
  const current = jobs[0]!.file.replace(/\.\w+$/, "");
  assert.ok(!unused.some((u) => u.files.some((f) => f.startsWith(current))));
  // Not rendered as it is now: the newest version may be in a finished video, so only the oldest is unused.
  await writeFile(join(dir, "scene.txt"), "three");
  const later = await run(build, { ...hlg, dry: true }), old = (await later.clips.unused(later.jobs)).filter((u) => u.name === "pattern");
  assert.deepEqual(old.map((u) => u.files.length), [2]);
  assert.ok(!old[0]!.files.some((f) => f.startsWith(current)));
});

test("only files that Meltor made are ever deleted from its folder, and no folder", { skip }, async (t) => {
  await fresh(t);
  const folder = join(dir, ".meltor/clips"), old = new Date(Date.now() - 20 * 864e5), key = "0123456789abcdef";
  await run(one());
  await writeFile(join(dir, "scene.txt"), "two");
  const { clips, jobs } = await run(one()), made = (await readdir(folder)).sort(), current = basename(jobs[0]!.file, ".mp4");
  // Of the user's, also with a name or a record that looks like Meltor's.
  await mkdir(join(folder, `sub-${key}.mp4`), { recursive: true });
  const theirs = ["holiday.mp4", `trip-${key}.mp4`, `cam-${key}.mov`, "notes.json", `sub-${key}.mp4`];
  for (const f of theirs.slice(0, 3)) await writeFile(join(folder, f), "mine");
  for (const f of ["notes.json", `cam-${key}.json`]) await writeFile(join(folder, f), '{"name":"mine"}');
  await writeFile(join(folder, `stopped-${key}.part.mp4`), "half"); // left by a stopped render, which has no record
  for (const f of await readdir(folder)) await utimes(join(folder, f), old, old);
  assert.deepEqual((await clips.unused(jobs)).map((u) => u.files.length).sort(), [1, 2]);
  assert.deepEqual((await clips.unused(jobs, `<property name="resource">.meltor/clips/${made.find((f) => !f.startsWith(current) && f.endsWith(".mp4"))}</property>`)).map((u) => u.name), ["stopped"]); // another project uses it
  await clips.tidy(jobs);
  assert.deepEqual((await readdir(folder)).sort(), [...theirs, `cam-${key}.json`, ...made.filter((f) => f.startsWith(current))].sort());
});

test("scenes are drawn two at a time, but not two of the same file, and a failure keeps the others", { skip }, async (t) => {
  await fresh(t);
  let now = 0, most = 0;
  const drawing = new Set<string>();
  const scene = (name: string, file: string, fail = false): Clip => {
    const c = pattern({ name, file, gpu: true, parallel: true, options: { name } });
    return { ...c, render: async (out, ctx) => {
      most = Math.max(most, ++now); drawing.add(basename(file));
      assert.ok(now === drawing.size, "one clip of a file at a time");
      await new Promise((done) => setTimeout(done, 100));
      try { if (fail) throw new Error("it broke"); await c.render(out, ctx); } finally { now--; drawing.delete(basename(file)); }
    } };
  };
  const all = [scene("a", "x/one.ts"), scene("b", "y/one.ts"), scene("c", "two.ts"), scene("d", "three.ts")];
  const files = (c: Clip) => { v.track(c.name).add(c, { start: 0 }); };
  let v!: Parameters<Build>[0];
  const { rendered } = await run((w) => { v = w; all.forEach(files); }, { scenes: 2 });
  assert.deepEqual([rendered.toSorted(), most], [["a", "b", "c", "d"], 2]);
  assert.deepEqual((await run((w) => { v = w; all.forEach(files); }, { scenes: 2 })).rendered, []);
  most = 0;
  assert.equal((await run((w) => { v = w; all.forEach(files); }, { scenes: 1, force: true })).rendered.length, 4);
  assert.equal(most, 1);
  // Clips that don't say `parallel` have the graphics card for themselves.
  most = 0;
  assert.equal((await run((w) => { v = w; all.forEach((c, i) => files(i === 1 ? c : { ...c, parallel: false })); }, { scenes: 2, force: true })).rendered.length, 4);
  assert.equal(most, 1);
  await fresh(t);
  const broken = [scene("bad", "bad.ts", true), all[2]!];
  await assert.rejects(run((w) => { v = w; broken.forEach(files); }, { scenes: 2 }), /clip "bad" \(bad\.ts\) was not rendered: it broke/);
  assert.deepEqual((await run(one(all[2]!))).rendered, [], "the scene that was drawn next to it is kept");
  // One that only fails next to another scene, for example without memory, is drawn again by itself.
  await fresh(t);
  let tries = 0;
  const hungry: Clip = { ...all[0]!, name: "hungry", render: async (out, ctx) => { if (!tries++) throw new Error("out of memory"); assert.equal(now, 0); await all[0]!.render(out, ctx); } };
  const again = await run((w) => { v = w; [hungry, all[2]!].forEach(files); }, { scenes: 2 });
  assert.equal(tries, 2);
  assert.ok(again.log.some((l) => /hungry failed next to other scenes \(out of memory\)/.test(l)));
});

test("the timeline's length matters only to clips that look at it", { skip }, async (t) => {
  await fresh(t);
  const cut = (duration: number, c: Clip): Build => (v) => { v.track("a").add(c, { duration }); };
  await run(cut(1, pattern()));
  assert.deepEqual((await run(cut(0.5, pattern()))).rendered, []);
  const asks = () => pattern({ output: (ctx) => ({ width: 320, height: 180, frames: ctx.frames!, color: "sdr" }), render: async (out, ctx) => pattern({ frames: ctx.frames! }).render(out, ctx) });
  await run(cut(1, { ...asks(), name: "asks" }));
  assert.deepEqual((await run(cut(1, { ...asks(), name: "asks" }))).rendered, []);
  assert.deepEqual((await run(cut(0.5, { ...asks(), name: "asks" }))).rendered, ["pattern"]);
});

test("a finished file that is gone or cut short is rendered again", { skip }, async (t) => {
  await fresh(t);
  const file = async () => join(dir, ".meltor/clips", (await readdir(join(dir, ".meltor/clips"))).find((f) => f.endsWith(".mp4"))!);
  await run(one());
  await rm(await file());
  assert.match((await run(one())).why[0]!, /is gone/);
  await truncate(await file(), 1000);
  const again = await run(one());
  assert.match(again.why[0]!, /not the one Meltor wrote/);
  assert.deepEqual(again.rendered, ["pattern"]);
});

test("a render that fails or is interrupted never counts as finished", { skip }, async (t) => {
  await fresh(t);
  const half = pattern({ render: async (out) => { await writeFile(out, "half a file"); throw new Error("power cut"); } });
  await assert.rejects(run(one(half)), /clip "pattern" \(scene\.txt\) was not rendered: power cut/);
  assert.deepEqual((await run(one(), { dry: true })).why, ["not rendered yet"]);
  await run(one());
  await writeFile(join(dir, "scene.txt"), "two");
  await assert.rejects(run(one(half)), /power cut/);
  await assert.rejects(run(one(pattern({ render: () => Promise.reject(new Error("still broken")) }))), /still broken/); // and not the old clip
});

test("a clip that stands still writes each picture once and says how long it stays", { skip }, async () => {
  const output = { width: 320, height: 180, frames: 8, color: "sdr", alpha: true } as const;
  const draw = (holds: number[]) => one(pattern({ name: "still", options: holds, output, render: async (out) => {
    await must("pictures", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=0.1,format=rgba,colorchannelmixer=aa=.5", "-c:v", "png", out]);
    return { holds };
  } }));
  const { jobs } = await run(draw([2, 5, 1])), md5 = await must("md5", engine!.ffmpeg, ["-v", "error", "-i", jobs[0]!.file, "-f", "framemd5", "-"]);
  const pictures = md5.stdout.toString().split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(",").at(-1)!.trim());
  assert.deepEqual(pictures.map((p) => [...new Set(pictures)].indexOf(p)), [0, 0, 1, 1, 1, 1, 1, 2]);
  const stored = (await probe(engine!, jobs[0]!.file)).video!;
  assert.deepEqual([stored.codec, stored.alpha, stored.fps], ["png", true, [30, 1]]);
  await assert.rejects(run(draw([2, 6])), /2 numbers for 3 pictures/);
});

test("a clip can make its inputs before Meltor looks at them, but not when it only checks", { skip }, async () => {
  let made = 0, locked = 0;
  const clip = pattern({ inputs: () => ["made.txt"], prepare: async (ctx, gpu) => { made++; await gpu(); await writeFile(ctx.resolve("made.txt"), "words"); } });
  const open = async (prepare: boolean): Promise<Timeline> => {
    const v = await video({ size: [320, 180], fps: 30 }, (b) => { b.track("a").add(clip); }).load(), clips = new Clips({ engine: engine!, dir, work: join(dir, "work-prepare"), video: v.format, log: () => {} });
    const timeline = new Timeline(v, dir, engine!, clips);
    await timeline.open(prepare ? async () => { locked++; return lock(); } : undefined);
    return timeline;
  };
  await assert.rejects(open(false), /made\.txt, which does not exist/);
  assert.deepEqual([made, locked], [0, 0]);
  const inputs = [...(await open(true)).jobs.values()][0]!.inputs;
  assert.deepEqual([made, locked, Object.keys(inputs).map((f) => basename(f))], [1, 1, ["made.txt"]]);
});

test("an input that changes during the render is an error", { skip }, async (t) => {
  await fresh(t);
  const edited = pattern({ render: async (out, ctx) => { await pattern().render(out, ctx); await appendFile(join(dir, "scene.txt"), "!"); } });
  await assert.rejects(run(one(edited)), /scene\.txt changed while it rendered/);
});

test("missing files are named with their place on the timeline", { skip }, async () => {
  await assert.rejects(run((v) => { v.track("a").add("gone.mp4", { start: 2 }); v.voice("me", [{ path: "gone.wav", duration: 1 }]); }), /2 files are missing:\n.*gone\.mp4 \(track "a", clip 1 at 2 s\)\n.*gone\.wav \(voice "me", cut 1\)/);
  await assert.rejects(run(one(pattern({ inputs: () => ["nope.txt"] }))), /clip "pattern" \(scene\.txt\) needs .*nope\.txt, which does not exist/);
});

test("a wrong number of frames is an error", { skip }, async (t) => {
  await fresh(t);
  await assert.rejects(run(one(pattern({ output: { width: 320, height: 180, frames: 31, color: "sdr" } }))), /wrote 30 frames instead of 31/);
});

test("a wrong size is an error, and a clip that was kept with one is not current", { skip }, async (t) => {
  await fresh(t);
  const small = pattern({ source: "testsrc2=s=160x90:r=30" });
  await assert.rejects(run(one(small)), /clip "pattern" \(scene\.txt\).*wrote 160x90 instead of 320x180/);
  // As versions before this check kept it.
  const { file } = (await run(one())).jobs[0]!, record = file.replace(/mp4$/, "json");
  await small.render(file, {} as Parameters<Clip["render"]>[1]);
  await writeFile(record, JSON.stringify({ ...JSON.parse(await readFile(record, "utf8")), size: (await stat(file)).size }));
  for (const dry of [true, false]) assert.deepEqual((await run(one(), { dry })).why, ["its rendered file has another size than its scene"]);
  assert.deepEqual((await run(one())).why, ["current"]);
});

test("a clip's name can have any characters and any length", { skip }, async (t) => {
  await fresh(t);
  assert.deepEqual([fileName("intro/title 1"), fileName("x".repeat(300)).length], ["intro-title-1", 80]);
  for (const name of ["intro/title", "x".repeat(300)]) assert.deepEqual([(await run(one(pattern({ name })))).rendered, (await run(one(pattern({ name })))).why], [[name], ["current"]]);
});

test("options that are not JSON, and a clip without a file, are errors with the clip's name", { skip }, async () => {
  const loop: Record<string, unknown> = {}, sound = { kind: "sound", name: "said", plugin: "test 1", file: "said.txt", gpu: false, inputs: () => [], estimate: { duration: 1 }, maker: { make: async () => {} } } as const;
  loop["loop"] = loop;
  await assert.rejects(run(one(pattern({ options: { n: 1n } }))), /^MeltorError: clip "pattern" \(scene\.txt\): its options and props must be JSON values: .*BigInt$/);
  await assert.rejects(run(one(pattern({ options: loop }))), /JSON values: Converting circular structure to JSON$/);
  assert.throws(() => soundId({ ...sound, options: { n: 1n } }), /clip "said" \(said\.txt\): its options and props must be JSON values/);
  await assert.rejects(run(one(pattern({ file: undefined as unknown as string }))), /clip "pattern": its plugin has to set `file`/);
});

test("many clips at once don't make Node warn about listeners", { skip }, async () => {
  const clips = new Clips({ engine: engine!, dir, work: join(dir, ".meltor"), video: { width: 320, height: 180, fps: [30, 1], color: "sdr" }, log() {} }), before = process.listenerCount("beforeExit"), seen: number[] = [];
  await Promise.all(Array.from({ length: 12 }, (_, i) => clips.plan(pattern({ name: `n${i}`, inputs: async () => { seen.push(process.listenerCount("beforeExit")); await new Promise((r) => setTimeout(r, 10)); return []; } }))));
  assert.deepEqual([seen.length, Math.max(...seen) - before, process.listenerCount("beforeExit")], [12, 1, before]);
});

test("plugins learn how long a scene may hang", { skip }, () => {
  const context = (stallSeconds?: number) => new Clips({ engine: engine!, dir, work: join(dir, ".meltor"), video: { width: 320, height: 180, fps: [30, 1], color: "sdr" }, stallSeconds, log() {} }).context(pattern());
  assert.deepEqual([context(5).stallSeconds, context(0).stallSeconds, "stallSeconds" in context()], [5, 0, false]);
});

test("black blocks: one more try, then an error unless they are allowed", { skip }, async (t) => {
  await fresh(t);
  const black = { source: "testsrc2=s=320x180:r=30,drawbox=x=100:y=50:w=60:h=60:color=black:t=fill" };
  await assert.rejects(run(one(pattern(black))), /solid black blocks at 0\.00-1\.00 s, the same in two renders.*allowBlack/);
  assert.equal(renders.length, 2);
  await assert.rejects(run(one(pattern(black))), /it had black blocks/);
  assert.equal(renders.length, 0);
  const { rendered } = await run(one(pattern({ ...black, allowBlack: true })));
  assert.deepEqual(rendered, []); // it was looked at and accepted: no need to render it again
});

test("one clip used twice is rendered once", { skip }, async (t) => {
  await fresh(t);
  const { rendered, project } = await run((v) => { v.track("a").add(pattern()).add(pattern()); });
  assert.deepEqual([rendered, project.length], [["pattern"], 60]);
});

test("one scene with several lengths is rendered once, unless its picture depends on the length", { skip }, async (t) => {
  await fresh(t);
  const uses = (make: () => Clip): Build => (v) => { [1, 0.5, 2, 0.5].forEach((duration, i) => v.track(`t${i}`).add(make(), { duration, hold: true })); };
  for (const gpu of [false, true]) {
    const plain = () => pattern({ name: `plain-${gpu}`, gpu, parallel: gpu }), first = await run(uses(plain), { scenes: 2 });
    assert.deepEqual(first.rendered, [`plain-${gpu}`]);
    assert.equal(new Set(first.jobs.map((j) => j.file)).size, 1);
    assert.deepEqual((await run(uses(plain))).rendered, []);
    assert.equal((await run(uses(plain), { force: true })).rendered.length, 1);
  }
  // It may look at the length when it is described, or only while it renders.
  const early = () => pattern({ name: "early", output: (ctx) => ({ width: 320, height: 180, frames: ctx.frames!, color: "sdr" }), render: (out, ctx) => pattern({ name: "early", frames: ctx.output.frames! }).render(out, ctx) });
  const late = () => pattern({ name: "late", output: { width: 320, height: 180, color: "sdr" }, render: (out, ctx) => pattern({ name: "late", frames: ctx.frames! }).render(out, ctx) });
  for (const make of [early, late]) {
    const { rendered, jobs } = await run(uses(make));
    assert.equal(rendered.length, 3);
    assert.deepEqual(jobs.map((j) => j.done!.frames), [30, 15, 60, 15]);
    const again = await run(uses(make));
    assert.deepEqual([again.rendered, again.jobs.map((j) => j.done!.frames)], [[], [30, 15, 60, 15]]);
  }
});

test("a forced render that stops keeps the finished clip", { skip }, async (t) => {
  await fresh(t);
  await run(one());
  const half = pattern({ render: async (out) => { await writeFile(out, "half a file"); throw new Error("power cut"); } });
  await assert.rejects(run(one(half), { force: true }), /power cut/);
  assert.deepEqual((await run(one())).rendered, []);
});

test("clips follow each other; order of adding does not matter with a start", { skip }, async () => {
  const { project } = await run((v) => { v.track("a").add("silent.mp4", { start: 2 }).add("sound.mp4", { start: 0, duration: 1.5 }).add("picture.png", { duration: 0.5 }); });
  assert.deepEqual(project.tracks[0]!.entries.map((e) => [e.start, e.b - e.a + 1]), [[60, 30], [0, 45], [45, 15]]);
});

test("timing errors say what to do", { skip }, async () => {
  const at = (o: object, file = "silent.mp4") => run((v) => { v.track("a").add(file, o); });
  await assert.rejects(at({ duration: 3 }), /track "a", clip 1 \(silent\.mp4\): it needs 3 s of source, which is 1 s long.*hold: true/);
  assert.equal((await at({ duration: 3, hold: true })).project.length, 90);
  await assert.rejects(at({}, "picture.png"), /an image needs a duration/);
  await assert.rejects(at({ from: 5 }), /nothing is left after 5 s/);
  await assert.rejects(at({ audio: true }), /silent\.mp4 has no sound/);
  await assert.rejects(at({}, "tone.wav"), /only sound/);
  await assert.rejects(run((v) => { v.track("a").add("silent.mp4").add("sound.mp4", { start: 0.5 }); }), /clip 2 at 0\.5 s \(sound\.mp4\): it is on screen from 0\.5 to 2\.5 s, but track "a", clip 1 \(silent\.mp4\)/);
  await assert.rejects(run((v) => { v.voice("me", [{ path: "tone.wav", duration: 3 }]); }), /voice "me", cut 1 \(tone\.wav\): it needs 3 s/);
});

test("the camera's own sound is off when the voice track uses it", { skip }, async () => {
  const sound = async (build: Build) => /<producer id="p1".*?<\/producer>/s.exec((await run(build)).project.toXml())![0].includes("audio_index");
  assert.equal(await sound((v) => { v.track("a").add("sound.mp4"); }), false);
  assert.equal(await sound((v) => { v.track("a").add("sound.mp4"); v.voice("me", [{ path: "sound.mp4", duration: 1 }]); }), true);
  assert.equal(await sound((v) => { v.track("a").add("sound.mp4", { audio: false }); }), true);
});

test("a length only the render can tell", { skip }, async (t) => {
  await fresh(t);
  const unknown = pattern({ output: { width: 320, height: 180, color: "sdr" } });
  await assert.rejects(run(one(unknown), { dry: true }), /known only after it is rendered/);
  const { project } = await run((v) => { v.track("a").add(unknown).add("silent.mp4"); });
  assert.deepEqual(project.tracks[0]!.entries.map((e) => e.start), [0, 30]);
});

test("folders are inputs, without node_modules", { skip }, async (t) => {
  await fresh(t);
  await mkdir(join(dir, "data/node_modules"), { recursive: true });
  await writeFile(join(dir, "data/a.json"), "1");
  await writeFile(join(dir, "data/node_modules/x"), "1");
  const c = pattern({ inputs: () => ["data"] });
  await run(one(c));
  await writeFile(join(dir, "data/node_modules/x"), "2");
  assert.deepEqual((await run(one(c))).rendered, []);
  await writeFile(join(dir, "data/b.json"), "1");
  assert.match((await run(one(c))).why[0]!, /changed: data\/b\.json/);
  assert.ok(JSON.parse(await readFile(join(dir, ".meltor/hashes.json"), "utf8")));
});
