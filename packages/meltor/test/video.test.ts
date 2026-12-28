import assert from "node:assert/strict";
import { test } from "node:test";
import { type Builder, video } from "../src/video.ts";

const load = (build: (v: Builder) => void, settings = {}) => video(settings, build).load();

test("the size, rate and colour are checked", async () => {
  assert.deepEqual((await load((v) => { v.track("a").add("x.mp4"); }, { size: "4k", fps: 59.94, color: "hlg" })).format, { width: 3840, height: 2160, fps: [60000, 1001], color: "hlg" });
  await assert.rejects(load(() => {}, { size: "8k" }), /video size "8k": use 4k/);
  await assert.rejects(load(() => {}, { size: [1921, 1080] }), /even numbers/);
  await assert.rejects(load(() => {}, { color: "hdr10" }), /--preset youtube/);
  await assert.rejects(load(() => {}, { fps: 59.9 }), /fps 59\.9/);
  await assert.rejects(load(() => {}), /the video is empty/);
});

test("mistakes in add() name the clip", async () => {
  await assert.rejects(load((v) => { v.track("a").add("x.mp4", { at: 3 } as object); }), /track "a", clip 1: unknown option "at"\. Options: start/);
  await assert.rejects(load((v) => { v.track("a").add("x.mp4", { start: -1 }); }), /track "a", clip 1: start is -1/);
  await assert.rejects(load((v) => { v.track("a").add("x.mp4", { duration: 0 }); }), /duration is 0: expected more than 0/);
  await assert.rejects(load((v) => { v.track("a").add(undefined as unknown as string); }), /takes a file path or a clip/);
  await assert.rejects(load((v) => { v.track("a"); v.audio("a"); }), /"a" is already a video track/);
  await assert.rejects(load((v) => { v.voice("me", []); }), /no cuts/);
  await assert.rejects(load((v) => { v.track("a").add("x.mp4", { speed: 0 }); }), /track "a", clip 1: speed is 0: expected 0\.1 to 20/);
});

test("tracks stack in the order they are first used", async () => {
  const v = await load((v) => { v.track("low").add("a.mp4"); v.track("top").add("b.mp4"); v.track("low").add("c.mp4"); });
  assert.deepEqual(v.tracks.map((t) => [t.name, t.items.length]), [["low", 2], ["top", 1]]);
});
