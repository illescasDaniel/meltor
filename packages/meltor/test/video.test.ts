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

test("mistakes in voice(), gain() and volume name the option", async () => {
  const voice = (cut: object, options: object = {}) => load((v) => { v.voice("me", [{ path: "a.wav", duration: 1, ...cut }], options); });
  await voice({ start: 1, from: 2 }, { crossfade: 3, fadeIn: 0, denoise: 1, filters: [], fadeOut: undefined });
  await assert.rejects(voice({ volume: -20 }), /voice "me", cut 1: unknown option "volume"\. Options: path, start, duration, from/);
  await assert.rejects(voice({ from: "1" }), /voice "me", cut 1: from is "1": expected 0 or more seconds/);
  await assert.rejects(voice({ duration: 0 }), /cut 1: duration is 0: expected more than 0 seconds/);
  await assert.rejects(voice({ duration: undefined }), /cut 1 \(a\.wav\): duration is missing/);
  await assert.rejects(voice({ path: undefined }), /cut 1: path is missing/);
  await assert.rejects(voice({}, { crossfad: 4 }), /voice "me": unknown option "crossfad"\. Options: denoise, crossfade, fadeIn, fadeOut, filters/);
  await assert.rejects(voice({}, { toString: 4 }), /unknown option "toString"/);
  for (const crossfade of [-1, 2.5, "4", NaN, null]) await assert.rejects(voice({}, { crossfade }), /voice "me": crossfade is .*: expected a whole number of frames, 0 or more/);
  for (const denoise of [2, -1, NaN, "x"]) await assert.rejects(voice({}, { denoise }), /voice "me": denoise is .*: expected 0 to 1/);
  await assert.rejects(voice({}, { filters: {} }), /filters is an object: expected a list of filters/);
  await assert.rejects(load((v) => { v.voice("me", [{ path: "a.wav", duration: 1 }], 4 as unknown as object); }), /voice "me": expected \{ denoise/);
  for (const db of [NaN, "x", undefined]) await assert.rejects(load((v) => { v.track("a").add("x.mp4"); v.gain(db as number); }), /gain is .*: expected a number of dB/);
  for (const volume of [NaN, "x", Infinity]) await assert.rejects(load((v) => { v.track("a").add("x.mp4", { volume: volume as number }); }), /track "a", clip 1: volume is .*: expected a number of dB/);
});

test("a voice and a track can't have the same name in the project", async () => {
  const cuts = [{ path: "a.wav", duration: 1 }];
  await assert.rejects(load((v) => { v.voice("me", cuts); v.audio("me-b").add("b.wav"); }), /"me-b" can't be a track: voice "me" uses the names me-a to me-z/);
  await assert.rejects(load((v) => { v.track("me-a").add("b.mp4"); v.voice("me", cuts); }), /voice "me" uses the track names me-a to me-z, and there is a track "me-a"/);
  await load((v) => { v.voice("me", cuts); v.voice("me-a", cuts); v.track("me-music").add("a.mp4"); v.track("me-").add("a.mp4"); });
});

test("tracks stack in the order they are first used", async () => {
  const v = await load((v) => { v.track("low").add("a.mp4"); v.track("top").add("b.mp4"); v.track("low").add("c.mp4"); });
  assert.deepEqual(v.tracks.map((t) => [t.name, t.items.length]), [["low", 2], ["top", 1]]);
});
