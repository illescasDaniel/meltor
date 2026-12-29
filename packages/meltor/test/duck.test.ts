/** Music that goes down while someone speaks. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Clips } from "../src/clips.ts";
import { duck, speechIn, speechOf } from "../src/duck.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import { planSound, startMix } from "../src/mix.ts";
import { must } from "../src/process.ts";
import { Timeline } from "../src/timeline.ts";
import { type Build, video } from "../src/video.ts";
import { elements, parseXml, properties } from "../src/xml.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-duck-"));
  if (!engine) return;
  const make = (source: string, name: string) => must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", source, "-c:a", "pcm_s24le", join(dir, name)]);
  // Speech from 1 to 2, 2.5 to 3 and 6 to 7 s, over noise 34 dB below it, with a click at 4.5 s.
  await make("aevalsrc='(0.5*(between(t,1,2)+between(t,2.5,3)+between(t,6,7)+between(t,4.5,4.51))+0.01)*sin(2*PI*300*t)':s=48000:d=9", "voice.wav");
  await make("sine=f=1000:r=48000:d=12,volume=0.5", "music.wav");
});
after(() => rm(dir, { recursive: true, force: true }));

const level = (f: ReturnType<typeof duck>) => (f?.props as Record<string, string> | undefined)?.["level"];

test("the keyframes: down before the voice, up after it, and down through short pauses", () => {
  const o = { attack: 0.2, release: 0.5, gap: 1 };
  assert.equal(level(duck([[60, 90], [100, 120], [300, 330]], 0, 600, 30, o)), "0=0;54=0;60=-8;120=-8;135=0;294=0;300=-8;330=-8;345=0;599=0");
  // Music that starts and ends in the middle of the words, and one that starts while it goes down.
  assert.equal(level(duck([[60, 90]], 70, 10, 30, o)), "0=-8;9=-8");
  assert.equal(level(duck([[60, 90]], 57, 100, 30, { ...o, depth: -12 })), "0=-6;3=-12;33=-12;48=0;99=0");
  assert.equal(duck([[60, 90]], 200, 10, 30, o), undefined);
  assert.equal(duck([], 0, 10, 30, o), undefined);
  // Two voices at the same time, in any order.
  assert.equal(level(duck([[80, 100], [60, 90]], 0, 200, 30, o)), "0=0;54=0;60=-8;100=-8;115=0;199=0");
});

test("a few words in a long recording with a noisy room", () => {
  const x = Float32Array.from({ length: 60 * 8000 }, (_, i) => (i >= 240000 && i < 256000 ? 0.3 : 0.01) * Math.sin(i * 1.3));
  assert.deepEqual(speechOf(x, 1800, 8000 / 30, 2), [[900, 960]]);
  // Two clicks don't hide words that are quieter.
  for (const at of [1000, 90000]) x.fill(1, at, at + 300);
  assert.deepEqual(speechOf(x, 1800, 8000 / 30, 2).filter(([a, b]) => b - a > 5), [[900, 960]]);
});

test("silence and quiet noise are no speech", () => {
  assert.deepEqual([speechOf(new Float32Array(8000), 30, 8000 / 30, 2), speechOf(new Float32Array(8000).fill(0.001), 30, 8000 / 30, 2), speechOf(new Float32Array(0), 30, 8000 / 30, 2)], [[], [], []]);
});

const build = async (make: Build, listen = true) => {
  const v = await video({ size: [320, 192], fps: 30 }, make).load(), lock = () => Promise.reject(new Error("no GPU needed"));
  const t = new Timeline(v, dir, engine!, new Clips({ engine: engine!, dir, work: join(dir, "work"), video: v.format, log: () => {} }));
  await t.open();
  return (await t.build({ lock, listen })).toXml();
};
const levels = (xml: string) => elements(parseXml(xml), "producer").find((p) => properties(p)["resource"]?.endsWith("music.wav"))!.children
  .flatMap((f) => (typeof f !== "string" && f.tag === "filter" && properties(f)["mlt_service"] === "volume" ? [properties(f)["level"]] : []));

test("speech is found in a file and moves the music", { skip }, async () => {
  const near = (a: readonly (readonly [number, number])[], b: [number, number][]) => assert.ok(a.length === b.length && a.every(([x, y], i) => Math.abs(x - b[i]![0]) <= 1 && Math.abs(y - b[i]![1]) <= 1), JSON.stringify(a));
  near(await speechIn(engine!, join(dir, "voice.wav"), 0, 270, [30, 1]), [[30, 60], [75, 90], [180, 210]]);
  near(await speechIn(engine!, join(dir, "voice.wav"), 45, 60, [30, 1]), [[0, 15], [30, 45]]);

  const xml = await build((v) => { v.voice("me", [{ path: "voice.wav", start: 2, duration: 9 }]); v.audio("music").add("music.wav", { volume: -6, duck: { under: "me", depth: -20 } }); });
  const [fixed, moving] = levels(xml);
  assert.equal(fixed, "-6");
  assert.match(moving!, /^0=0;(81|82|83)=0;(89|90|91)=-20;(149|150|151)=-20;\d+=0;\d+=0;(239|240|241)=-20;(269|270|271)=-20;\d+=0;359=0$/);
  // Without a look at the voice, as in --check: all of it counts.
  assert.equal(levels(await build((v) => { v.audio("me").add("voice.wav", { start: 2 }); v.audio("music").add("music.wav", { duck: ["me"] }); }, false))[0], "0=0;52=0;60=-8;330=-8;348=0;359=0");

  // What melt makes of it: the 1000 Hz of the music alone.
  const mlt = join(dir, "x.mlt"), wav = join(dir, "x.wav");
  await writeFile(mlt, xml);
  const mix = await startMix(engine!, mlt, wav, join(dir, "x.log"), planSound({}), 30);
  try { await mix.done(); } finally { await mix.stop(); }
  const music = async (at: number) => {
    const { stderr } = await must("ffmpeg", engine!.ffmpeg, ["-hide_banner", "-ss", String(at), "-t", "0.3", "-i", wav, "-af", `${"bandpass=f=1000:width_type=h:w=50,".repeat(3)}volumedetect`, "-f", "null", "-"]);
    return Number(/mean_volume: (-?[\d.]+)/.exec(stderr)![1]);
  };
  const [up, down, again] = [await music(1), await music(3.2), await music(6.5)];
  assert.ok(Math.abs(up - down - 20) < 1.5 && Math.abs(up - again) < 0.5, JSON.stringify([up, down, again]));
});

test("a voice at another speed", { skip }, async () => {
  const [moving] = levels(await build((v) => { v.audio("me").add("voice.wav", { speed: 1.5, from: 0.75 }); v.audio("music").add("music.wav", { duration: 6, duck: { under: "me", attack: 0.1, release: 0.1, gap: 0 } }); }));
  // Speech from 1 to 2 s of the file: (1 - 0.75) / 1.5 to (2 - 0.75) / 1.5 s here.
  const at = moving!.split(";").map((k) => parseInt(k)), want = [0, 2, 5, 25, 28, 32, 35, 45, 48, 102, 105, 125, 128, 179];
  assert.ok(at.length === want.length && at.every((f, i) => Math.abs(f - want[i]!) <= 1), moving);
});

test("mistakes in duck name the clip", { skip }, async () => {
  const music = (duckUnder: unknown, more: Build = () => {}): Promise<string> => build((v) => { void more(v); v.audio("music").add("music.wav", { duck: duckUnder as string }); });
  await assert.rejects(music("me"), /track "music", clip 1: duck: there is no track "me"\. Tracks: music/);
  await assert.rejects(music("music"), /it is on that track itself/);
  await assert.rejects(music({ under: "me", deep: 3 }), /duck: unknown option "deep"\. Options: under, depth/);
  await assert.rejects(music({ under: "me", depth: 8 }), /depth is 8: expected -60 to 0 dB/);
  await assert.rejects(music({ under: [] }), /needs the name of the track/);
  await assert.rejects(music("me", (v) => { v.track("me").add("music.wav"); }), /it has only sound/);
});
