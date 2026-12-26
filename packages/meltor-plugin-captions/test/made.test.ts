/** Captions of a voice that a plugin made, and of a recording without the speech model. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { PlanContext } from "@danielxir96/meltor";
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
