import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findEngine, must } from "@danielxir96/meltor";
import { decode, endless, holes, loudness, part, quietest } from "../src/listen.ts";

const sound = new Float32Array(16000 * 12), tone = (a: number, b: number) => { for (let i = a * 16000; i < b * 16000; i++) sound[i] = 0.3 * Math.sin(i / 10); };
tone(1, 2); tone(4, 5); tone(7, 8); tone(8.3, 8.7); tone(9, 10);
const loud = loudness(sound), word = (start: number, end: number, text = "x") => ({ text, start, end });

test("holes: loud sound between the words is found, silence and short sounds are not", () => {
  assert.deepEqual(holes(loud, 12, [word(1, 2), word(7, 8), word(9, 10)]), [[2, 7]]);
  assert.deepEqual(holes(loud, 12, []), []);
});

test("quietest: a cut is not in a word", () => {
  const at = quietest(loud, 4, 8);
  assert.ok(at > 5 && at < 7, String(at));
});

test("endless: a model that repeats itself, not a person who does", () => {
  const say = (text: string) => text.split(" ").map((t, i) => word(i, i + 1, t));
  assert.ok(endless(say(`It's small. ${"No, no, ".repeat(6)}no`)));
  assert.ok(endless(say(Array(10).fill("the best score").join(" "))));
  assert.ok(!endless(say("wait wait wait wait wait. No, no, no, no, no, no, no")));
});

test("part: seconds after #t=, and a file whose own name looks like that", async () => {
  assert.deepEqual(part("a/take.mov"), { path: "a/take.mov" });
  assert.deepEqual(part("take.mov#t=12.5,30"), { path: "take.mov", from: 12.5, duration: 17.5 });
  assert.deepEqual(part("take.mov#t=12.5"), { path: "take.mov", from: 12.5 });
  assert.deepEqual(part("take.mov#t=,30"), { path: "take.mov", from: 0, duration: 30 });
  assert.deepEqual(part("take#2.mov"), { path: "take#2.mov" });
  assert.deepEqual(part("take.mov#t="), { path: "take.mov#t=" });
  const dir = await mkdtemp(join(tmpdir(), "meltor-speech-")), odd = join(dir, "x.wav#t=1,2");
  try { await writeFile(odd, ""); assert.deepEqual(part(odd), { path: odd }); } finally { await rm(dir, { recursive: true }); }
});

let engine: ReturnType<typeof findEngine> | undefined;
try { engine = findEngine(); } catch { /* not installed */ }
test("decode: times are those of the file, also of a part, and when the sound starts later than the picture", { skip: !engine && "the engine is not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "meltor-speech-")), { ffmpeg } = engine!, at = (s: Float32Array): number => s.findIndex((x) => Math.abs(x) > 0.05) / 16000;
  const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 0.03, `${a}, not ${b}`);
  try {
    // A tone from second 2 in a sound that itself starts at second 1 of the file.
    const file = join(dir, "late.mkv");
    await must("making a file", ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=s=64x64:r=25:d=5", "-itsoffset", "1", "-f", "lavfi", "-i", "sine=r=48000:d=4,volume='gte(t,1)':eval=frame", "-c:v", "ffv1", "-c:a", "pcm_s16le", file]);
    near(at(await decode(ffmpeg, file, 0, undefined)), 2);
    const middle = await decode(ffmpeg, file, 1.5, 2);
    near(at(middle), 0.5);
    near(middle.length / 16000, 2);
    await assert.rejects(decode(ffmpeg, file, 60, 1), /there is none after 60 s/);
    await assert.rejects(decode(ffmpeg, join(dir, "no.mov"), 0, undefined), /does not exist/);
  } finally { await rm(dir, { recursive: true }); }
});
