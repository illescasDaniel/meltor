/** Clips that are only sound, such as spoken sentences: made once, and pictures placed by their length and words. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { exec, start } from "../src/process.ts";
import { Run } from "../src/run.ts";
import { timing } from "../src/video.ts";

let engine: Engine | undefined, dir = "", home = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-spoken-")); });
beforeEach(async () => { home = await mkdtemp(join(dir, "video-")); await writeFile(join(home, "voice.txt"), "me"); });
after(() => rm(dir, { recursive: true, force: true }));

/** A "voice" that beeps half a second for each word and writes down what it was asked for. The guess is a second for each. */
const HEAD = `import { appendFileSync } from "node:fs";
import { must } from ${JSON.stringify(join(import.meta.dirname, "../src/process.ts"))};
import { video } from ${JSON.stringify(join(import.meta.dirname, "../src/video.ts"))};
const times = (text, each) => ({ duration: text.split(" ").length * each + (text.startsWith("odd") ? 0.02 : 0), words: text.split(" ").map((text, i) => ({ text, start: i * each, end: (i + 1) * each })) });
const maker = { async make(parts, ctx) {
  appendFileSync(ctx.resolve("calls.txt"), parts.map((p) => p.clip.options).join("|") + "\\n");
  for (const { clip, out, done } of parts) {
    if (clip.options === "fail") throw new Error("no voice");
    if (clip.options === "wait") await must("waiting", "sleep", ["31.7"]);
    const { duration, words } = times(clip.options, 0.5);
    await must("beep", ctx.engine.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=d=" + duration + ":r=48000", out]);
    await done(words);
  }
} };
const say = (text, by = maker) => ({ kind: "sound", name: text.split(" ")[0], plugin: "test 1", file: "voice.txt", options: text, gpu: false, inputs: () => ["voice.txt"], estimate: times(text, 1), maker: by });
export default video({ size: [320, 192], fps: 30 }, (v) => {
`;
const run = async (body: string, options = {}) => {
  const lines: string[] = [], file = join(home, `video-${Math.random()}.ts`); // Node loads a file once
  await writeFile(file, `${HEAD}${body}\n});\n`);
  return { r: new Run(file, { log: (l) => lines.push(l), ...options }), lines };
};
const calls = async () => (existsSync(join(home, "calls.txt")) ? (await readFile(join(home, "calls.txt"), "utf8")).trim().split("\n") : []);
const PICTURE = `const a = say("one two three"), b = say("four five"); v.audio("voice").add(a).add(b);
  const t = v.timing(a); v.audio("late").add(say("six"), { start: t.at("Three!") }); v.audio("end").add(say("seven"), { start: t.duration + v.timing(b).at("five") });`;
const starts = (xml: string, track: string) => Number(new RegExp(`id="pl-${track}"[^]*?blank length="(\\d+)"`).exec(xml)?.[1]) / 30;

test("--check makes nothing and goes by a guess; then all are made in one call, and other clips follow the real times", { skip }, async () => {
  const check = await run(PICTURE);
  assert.deepEqual((await check.r.check()).render, ["one", "four", "six", "seven"]);
  assert.deepEqual(await calls(), []);
  assert.match(check.lines.join("\n"), /timeline: 150 frames.*4 sounds are not made yet, so times are a guess/);
  const { mlt, project } = await (await run(PICTURE)).r.project();
  assert.deepEqual([await calls(), project.length], [["one two three|four five|six|seven"], 75]);
  const xml = await readFile(mlt, "utf8");
  assert.deepEqual([starts(xml, "late"), starts(xml, "end")], [1, 2]);
  const again = await run(PICTURE);
  assert.deepEqual((await again.r.check()).render, []);
  assert.match(again.lines.join("\n"), /timeline: 75 frames, 2.5 s, 3 tracks; no errors\n/);
});

test("lengths are whole frames, so sounds and pictures that are placed by them one after another don't overlap", { skip }, async () => {
  const { project } = await (await run(`let now = 0; for (const s of ["odd a", "odd b", "odd c", "odd d", "odd e"]) { const c = say(s), t = v.timing(c); v.audio("voice").add(c, { start: now }); now += t.duration; }`)).r.project();
  assert.equal(project.length, 155);
});

test("only a changed sentence is made again, or one that is forced, and a changed voice makes all of them again", { skip }, async () => {
  await (await run(PICTURE)).r.project();
  await (await run(PICTURE.replace("four five", "four five ten"))).r.project();
  await (await run(PICTURE, { force: ["six"] })).r.project();
  await writeFile(join(home, "voice.txt"), "you");
  await (await run(PICTURE)).r.project();
  assert.deepEqual((await calls()).slice(1), ["four five ten", "six", "one two three|four five|six|seven"]);
});

test("voice() takes them without a duration and without noise reduction", { skip }, async () => {
  const { mlt, project } = await (await run(`v.voice("me", [{ path: say("one two") }, { path: say("three"), start: 1.5 }]);`)).r.project();
  assert.equal(project.length, 60);
  assert.doesNotMatch(await readFile(mlt, "utf8"), /rnnoise|denoise/);
});

test("meltor sound makes what is missing; --clean lists sentences that are no longer said", { skip }, async () => {
  const r = await (await run(`v.audio("voice").add(say("one two"));`)).r.sound();
  assert.ok(r.moments.length > 0 && !r.silent);
  await (await run(`v.audio("voice").add(say("one"));`)).r.sound();
  const { r: last } = await run(`v.audio("voice").add(say("one"));`), pieces = [last.name, "other"].map((n) => join(last.work, "render", n, "pieces")), file = `0-119-${"0".repeat(16)}-${"1".repeat(24)}.mp4`;
  assert.deepEqual((await last.clean()).map((u) => [u.name, u.files.length]), [["one", 2]]);
  // Finished pieces of the picture go too, but not those of another video in this folder.
  for (const p of pieces) { await mkdir(p, { recursive: true }); await writeFile(join(p, file), ""); }
  await last.clean(true);
  assert.deepEqual(pieces.map((p) => existsSync(join(p, file))), [false, true]);
});

test("what was made before a failure is kept", { skip }, async () => {
  await assert.rejects((await run(`v.audio("voice").add(say("one")).add(say("fail")).add(say("three"));`)).r.project(), /no voice/);
  await (await run(`v.audio("voice").add(say("one")).add(say("two")).add(say("three"));`)).r.project();
  assert.deepEqual(await calls(), ["one|fail|three", "two|three"]);
});

test("so is what was made before the run is stopped, and the voice's program ends too", { skip }, async () => {
  const { r } = await run(`v.audio("voice").add(say("one")).add(say("wait")).add(say("three"));`), clips = join(home, ".meltor/clips");
  const p = start(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), r.file, "--mlt", join(home, "x.mlt")], { stdio: "ignore" }), ended = new Promise((done) => p.on("close", done));
  const finished = async () => (await readdir(clips).catch(() => [])).filter((f) => f.endsWith(".json"));
  const sleeps = async () => (await exec("pgrep", ["-P", String(p.pid), "sleep"])).stdout.toString().trim();
  for (let i = 0; i < 200 && !((await finished()).length && await sleeps()); i++) await new Promise((done) => setTimeout(done, 50));
  const sleep = await sleeps();
  assert.ok(sleep);
  p.kill("SIGINT");
  assert.notEqual(await ended, 0);
  assert.equal((await exec("kill", ["-0", sleep])).code, 1);
  assert.equal((await finished()).length, 1);
  await (await run(`v.audio("voice").add(say("one")).add(say("two")).add(say("three"));`)).r.project();
  assert.deepEqual((await calls()).slice(1), ["two|three"]);
});

test("several voices of one plugin are made in one call, those of another plugin in their own", { skip }, async () => {
  const { project } = await (await run(`const other = { make: maker.make }; v.voice("talk", [{ path: say("one") }, { path: say("two", other) }, { path: say("three") }]);`)).r.project();
  assert.deepEqual([(await calls()).sort(), project.length], [["one|three", "two"], 45]);
});

test("old ones are dropped like other clips", { skip }, async () => {
  await (await run(`v.audio("voice").add(say("one"));`)).r.project();
  const clips = join(home, ".meltor/clips"), old = new Date(Date.now() - 20 * 864e5);
  for (const f of await readdir(clips)) await utimes(join(clips, f), old, old);
  await (await run(`v.audio("voice").add(say("two"));`)).r.project();
  assert.deepEqual((await readdir(clips)).map((f) => f.replace(/-.*\./, ".")).sort(), ["two.json", "two.wav"]);
});

test("mistakes: a sound on a video track, a build that is another one each time", { skip }, async () => {
  await assert.rejects((await run(`v.track("a").add(say("one"));`)).r.check(), /"one" is only sound\. Use v\.audio/);
  await assert.rejects((await run(`v.audio("a").add(say("one")); v.timing(say("x" + Math.random()));`)).r.project(), /same way every time/);
});

test("at() finds words whatever their case and signs, the second time too, and says what is missing", () => {
  const words = ["It's", "a", "video", "editor.", "A", "video-editor!"].map((text, i) => ({ text, start: i, end: i + 1 })), t = timing({ name: "x" }, { duration: 6, words }, true);
  assert.deepEqual([t.at("its"), t.at("Video editor"), t.at("video editor", 2), t.at("a", 2)], [0, 2, 5, 4]);
  assert.throws(() => t.at("photo"), /"photo" is not said in it/);
  assert.throws(() => t.at("a", 3), /not said 3 times/);
  assert.throws(() => timing({ name: "x" }, { duration: 1 }, true).at("a"), /no times of words/);
});
