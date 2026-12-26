import assert from "node:assert/strict";
import { test } from "node:test";
import { findEngine } from "@danielxir96/meltor";
import { Encoder } from "../src/capture.ts";

let ffmpeg: string | undefined;
try { ffmpeg = findEngine().ffmpeg; } catch { /* skipped */ }

test("a drawing that stops in the middle of a frame leaves no FFmpeg behind", { skip: ffmpeg ? false : "needs the engine of meltor setup", timeout: 10_000 }, async () => {
  const encoder = new Encoder(ffmpeg!, ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", "640x360", "-r", "30", "-i", "-", "-f", "null", "-"]);
  await encoder.frame(0, [Buffer.alloc(640 * 360 * 4)]);
  await encoder.frame(1, [Buffer.alloc(1000)]);
  await encoder.kill(); // waits until it has ended
  assert.equal(await encoder.frame(2, [Buffer.alloc(1000)]), false);
});
