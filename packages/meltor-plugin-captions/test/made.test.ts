/** Captions of a voice that a plugin made, and of a recording without the speech model. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findBrowser, findEngine, type PlanContext, type RenderContext } from "@danielxir96/meltor";
import { captions } from "../src/index.ts";

let dir = "";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-captions-")); process.env["MELTOR_HOME"] = dir; });
after(() => rm(dir, { recursive: true, force: true }));

test("a voice that a plugin made brings its words: no word file, no model, and its own length", async () => {
  const words = [{ text: "Hello", start: 0.1, end: 0.4 }, { text: "Melder.", start: 0.5, end: 0.9 }], folder = join(dir, "words");
  const ctx = { dir, resolve: (p: string) => join(dir, p), video: { width: 1920, height: 1080, fps: [60, 1], color: "sdr" }, log: () => {}, browser: () => "browser" } as unknown as PlanContext;
  const clip = captions({ words, duration: 1.5 }, { folder, names: { melder: "Meltor" }, srt: "a.srt" });
  await clip.prepare!(ctx, () => assert.fail("no graphics card is needed"));
  assert.ok(!existsSync(folder));
  assert.match(await readFile(join(dir, "a.srt"), "utf8"), /Hello Meltor\./);
  assert.equal((await (clip.output as (c: PlanContext) => { frames?: number })(ctx)).frames, 90);
  // Another take of the same sentence has other times: the captions are drawn again.
  assert.notDeepEqual(clip.options, captions({ words: [words[0]!, { ...words[1]!, end: 1 }], duration: 1.5 }, { folder }).options);
  assert.throws(() => captions({ words: [], duration: 1 }), /no times/);
});

test("a recording without the speech model: the command of this plugin is named, before the wait for the graphics card", async () => {
  await writeFile(join(dir, "talk.wav"), "");
  const ctx = { dir, resolve: (p: string) => join(dir, p), log: () => {} } as unknown as PlanContext;
  await assert.rejects(captions("talk.wav").prepare!(ctx, () => assert.fail("no graphics card is needed")), /npx meltor-plugin-captions setup \(/);
});

test("a size or a number of words that shows nothing is an error", () => {
  for (const size of [0, -1, NaN, Infinity]) assert.throws(() => captions("talk.wav", { size }), /size is .*, not a number above 0/);
  for (const words of [0, -3, 1.5, NaN]) assert.throws(() => captions("talk.wav", { words }), /words is .*, not a whole number from 1/);
  captions("talk.wav", { size: 0.5, words: 1 });
});

test("two recordings with one name don't show each other's words", async () => {
  const ctx = { dir, resolve: (p: string) => join(dir, p), log: () => {} } as unknown as PlanContext, none = (): never => assert.fail("no graphics card is needed");
  await mkdir(join(dir, "captions"), { recursive: true });
  for (const name of ["day", "other"]) { await mkdir(join(dir, name), { recursive: true }); await writeFile(join(dir, name, "intro.wav"), ""); }
  await writeFile(join(dir, "captions/intro.words.json"), '{"words": [[0, 1, "Hello"]]}');
  await captions("day/intro.wav").prepare!(ctx, none);
  await captions([{ path: "day/intro.wav", duration: 1 }], { style: "box" }).prepare!(ctx, none);
  await assert.rejects(captions("other/intro.wav").prepare!(ctx, none), /day\/intro\.wav and other\/intro\.wav would share a file for their words\. .*another `folder`/);
  await assert.rejects(async () => captions("other/intro.wav").inputs(ctx), /would share a file/, "--check says it too");
  await mkdir(join(dir, "second"), { recursive: true });
  await writeFile(join(dir, "second/intro.words.json"), '{"words": [[0, 1, "Bye"]]}');
  await captions("other/intro.wav", { folder: "second" }).prepare!(ctx, none);
});

let engine: Engine | undefined, browser: string | undefined;
try { engine = findEngine(); browser = findBrowser(); } catch { /* the test is skipped */ }
test("a word that is wider than the picture breaks, and none of it is cut off", { skip: engine && browser ? false : "needs the engine and the browser of meltor setup" }, async () => {
  const width = 180, height = 320, video = { width, height, fps: [30, 1] as const, color: "sdr" as const }, out = join(dir, "long.png");
  const clip = captions({ words: [{ text: "Donaudampfschifffahrtsgesellschaft", start: 0, end: 1 }], duration: 1 }, { style: "pop" });
  const ctx = { dir, cache: join(dir, ".cache"), resolve: (p: string) => resolve(dir, p), video, browser: () => browser!, engine: engine!, output: { ...video, fps: 30, frames: 30, alpha: true }, log: () => {} } as unknown as RenderContext;
  await clip.still!(0.6, out, ctx);
  const alpha = spawnSync(engine!.ffmpeg, ["-v", "error", "-i", out, "-vf", "alphaextract", "-f", "rawvideo", "-pix_fmt", "gray", "-"]).stdout;
  assert.equal(alpha.length, width * height);
  const seen = (x: number): boolean => Array.from({ length: height }, (_, y) => alpha[y * width + x]!).some((a) => a > 0);
  assert.ok(seen(width / 2) && !seen(0) && !seen(width - 1));
});
