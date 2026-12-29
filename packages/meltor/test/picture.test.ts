/** `--replace-sound` notices when the picture would be another one now, also with the same number of frames. */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { opacity, volume } from "../src/filters.ts";
import { mux } from "../src/mix.ts";
import { pictureId, pictureOf, pictureTag } from "../src/picture.ts";
import { must } from "../src/process.ts";
import { type Entry, Project } from "../src/project.ts";
import { readProject } from "../src/render.ts";
import { Run } from "../src/run.ts";
import { traits } from "../src/verify.ts";
import { parseXml } from "../src/xml.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-picture-")); });
after(() => rm(dir, { recursive: true, force: true }));

const id = (scene: Partial<Entry>, more: (p: Project) => void = () => {}, frames?: [number, number]) => {
  const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: false });
  p.add(p.track("a", "video"), { path: "scene-0123456789abcdef.mp4", start: 0, frames: 30, ...scene });
  more(p);
  return pictureId(engine!, parseXml(p.toXml()), dir, frames);
};

test("the hash is about the picture only: sound changes nothing, everything else does", { skip }, async () => {
  await writeFile(join(dir, "photo.png"), "one");
  const same = await id({});
  const sound = (p: Project) => { p.gain = 3; p.add(p.track("music", "audio"), { path: "music.wav", start: 10, frames: 90 }); p.voice("me", [{ path: "me.wav", start: 0, end: 20, from: 0 }]); };
  assert.equal(await id({}, sound), same);
  assert.equal(await id({ audio: true, filters: [volume(-6)] }), same);
  assert.equal(await id({ path: "/elsewhere/scene-0123456789abcdef-30.mp4", sourceFrames: 30 }), same);
  const photo = () => id({ path: "photo.png", image: true }), one = await photo();
  await writeFile(join(dir, "photo.png"), "two");
  const others = [one, await photo(), await id({ start: 1 }), await id({ from: 1 }), await id({ frames: 31 }), await id({ path: "scene-0123456789abcdee.mp4" }), await id({ filters: [opacity(0.5)] }),
    await id({}, (p) => p.add(p.track("b", "video"), { path: "logo.png", image: true, start: 0, frames: 9 })), await id({}, undefined, [0, 9]), await id({}, undefined, [1, 10])];
  assert.equal(new Set([same, ...others]).size, others.length + 1);
});

test("a file that only has a name like Meltor's clips counts as what is in it", { skip }, async () => {
  const name = "take-0123456789abcdef.mp4", take = () => id({ path: name });
  await writeFile(join(dir, name), "one");
  const one = await take();
  await writeFile(join(dir, name), "two");
  const two = await take();
  assert.notEqual(two, one);
  // One of Meltor's own has a record next to it, and may be made again.
  await writeFile(join(dir, "take-0123456789abcdef.json"), '{ "inputs": {} }');
  const own = await take();
  await writeFile(join(dir, name), "one");
  assert.equal(await take(), own);
});

test("a file keeps the hash in its tags", { skip }, async () => {
  const [picture, opus] = [join(dir, "p.mp4"), join(dir, "s.mka")];
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=1", "-c:v", "libsvtav1", "-preset", "12", picture]);
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=d=1:r=48000", "-c:a", "libopus", opus]);
  for (const ext of ["mkv", "mp4"]) {
    const [plain, out] = [join(dir, `plain.${ext}`), join(dir, `out.${ext}`)];
    await mux(engine!, picture, opus, plain, 30);
    await mux(engine!, picture, opus, out, 30, pictureTag(out, "1-abc"));
    assert.deepEqual([(await traits(engine!, plain)).picture, (await traits(engine!, out)).picture], [undefined, "1-abc"]);
  }
  assert.deepEqual([pictureOf({ comment: "my holiday" }), pictureOf({ MELTOR_PICTURE: "0-old" })], [undefined, undefined]);
});

/** A sentence of beeps, half a second for each word, and a scene that starts with its last word. The video is always 3 s long. */
const VIDEO = (words: string, seed = 1) => `import { must } from ${JSON.stringify(join(import.meta.dirname, "../src/process.ts"))};
import { video } from ${JSON.stringify(join(import.meta.dirname, "../src/video.ts"))};
const beep = (ctx, args, out) => must("ffmpeg", ctx.engine.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", ...args, out]);
const times = (text) => ({ duration: text.split(" ").length / 2, words: text.split(" ").map((text, i) => ({ text, start: i / 2, end: i / 2 + 0.5 })) });
const maker = { async make(parts, ctx) { for (const { clip, out, done } of parts) { const t = times(clip.options.text); await beep(ctx, ["sine=f=" + 300 * clip.options.seed + ":d=" + t.duration + ":r=48000"], out); await done(t.words); } } };
const say = (text, seed) => ({ kind: "sound", name: "said", plugin: "voice 1", file: "voice", options: { text, seed }, gpu: false, inputs: () => [], estimate: times(text), maker });
const scene = { name: "scene", plugin: "test 1", file: "scene", gpu: false, inputs: () => [], output: { width: 320, height: 192, frames: 30, color: "sdr" }, tiles: false, render: (out, ctx) => beep(ctx, ["testsrc2=s=320x192:r=30:d=1,format=yuv420p10le,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv", "-c:v", "libsvtav1", "-preset", "12"], out) };
export default video({ size: [320, 192], fps: 30 }, (v) => {
  const c = say(${JSON.stringify(words)}, ${seed});
  v.track("back").add("back.mp4", { duration: 3 });
  v.audio("voice").add(c);
  v.track("front").add(scene, { start: v.timing(c).at("now") });
});
`;

test("a new sentence that moves a scene is an error, one with the same times gets into the finished file", { skip }, async () => {
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=3,format=yuv420p10le", "-c:v", "libsvtav1", "-preset", "12", join(dir, "back.mp4")]);
  let n = 0;
  const run = async (words: string, seed?: number) => { const f = join(dir, `v${++n}.ts`), lines: string[] = []; await writeFile(f, VIDEO(words, seed)); return { r: new Run(f, { log: (l) => lines.push(l), out: join(dir, `new${n}.mp4`) }), lines }; };
  // What a render does, without a graphics card.
  const { mlt } = await (await run("it starts now")).r.project(), opus = join(dir, "s.mka"), old = join(dir, "old.mp4");
  await mux(engine!, join(dir, "back.mp4"), opus, old, 90, pictureTag(old, await pictureId(engine!, (await readProject(mlt)).root, join(dir, ".meltor"))));

  const same = await run("it begins now", 2), out = await same.r.replaceSound(old);
  assert.equal((await traits(engine!, out)).picture, (await traits(engine!, old)).picture); // so it can be used the next time
  assert.doesNotMatch(same.lines.join("\n"), /warning/);
  await assert.rejects((await run("it really starts now")).r.replaceSound(old), /picture of old\.mp4 is not the one the video has now.*new sentence also moves.*Render the video again/);
  // The finished scene is not needed for it.
  await rm(join(dir, ".meltor/clips"), { recursive: true });
  await (await run("it starts now")).r.replaceSound(old);

  const before = join(dir, "before.mp4");
  await mux(engine!, join(dir, "back.mp4"), opus, before, 90);
  const unknown = await run("it really starts now");
  await unknown.r.replaceSound(before);
  assert.match(unknown.lines.join("\n"), /warning: before\.mp4 doesn't say what its picture was made from/);
  assert.match(await readFile(mlt, "utf8"), /scene-[0-9a-f]{16}\.mp4/);
});
