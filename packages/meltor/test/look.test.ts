/** Black, still and flashing parts of a finished picture. */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { describeLook, look, Watcher } from "../src/look.ts";
import { must } from "../src/process.ts";
import { verify } from "../src/verify.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-look-")); });
after(() => rm(dir, { recursive: true, force: true }));

/** Frames of `level(second, x)`, 0 to 1, at 30 fps; x is 0 to 1 from left to right. */
const watch = (seconds: number, level: (t: number, x: number) => number, transfer = "bt709") => {
  const w = new Watcher(transfer, 30);
  for (let n = 0; n < seconds * 30; n++) w.add(Uint16Array.from({ length: 160 * 90 }, (_, i) => 64 + 876 * level(n / 30, (i % 160) / 160)));
  return w.end();
};
const moving = (t: number, x: number) => 0.4 + 0.1 * ((x * 8 + t) % 1);

test("flashes are counted by how fast, how strong and how large they are", () => {
  const flicker = (hz: number, low: number, high: number, width = 1) => watch(4, (t, x) => (t >= 1 && t < 3 && x < width ? (Math.floor((t - 1) * hz * 2 + 1e-6) % 2 ? low : high) : 0.5)).flashing;
  const [f] = flicker(7.5, 0.3, 0.9);
  assert.ok(f && Math.abs(f.from - 1) < 0.2 && Math.abs(f.to - 3) < 0.2, JSON.stringify(f));
  // Three times a second is allowed; so are weak flashes, small ones, and ones between two very bright pictures.
  assert.deepEqual([flicker(3, 0.3, 0.9), flicker(7.5, 0.5, 0.52), flicker(7.5, 0.3, 0.9, 0.2), flicker(7.5, 0.95, 1)], [[], [], [], []]);
  assert.equal(flicker(7.5, 0.3, 0.9, 0.3).length, 1);
  for (const t of ["arib-std-b67", "smpte2084"]) assert.equal(watch(3, (s) => (Math.floor(s * 15 + 1e-6) % 2 ? 0.1 : 0.7), t).flashing.length, 1, t);
});

test("black, gaps and still pictures", () => {
  const r = watch(20, (t, x) => (t < 0.5 || (t >= 3 && t < 3.1) || (t >= 6 && t < 7.5) || t >= 19 ? 0 : t >= 10 && t < 14 ? 0.5 : moving(t, x)));
  assert.deepEqual([r.gaps.map((s) => s.from), r.black.map((s) => [s.from, s.to]), r.still.map((s) => [s.from, s.to]), r.flashing], [[3], [[6, 7.5], [19, 20]], [[10, 14]], []]);
  // A fade through black is no gap, and a very slow zoom is no still picture.
  const slow = watch(12, (t, x) => (t < 6 ? 0.4 + 0.02 * t * x : 0.4 * Math.min(1, Math.abs(t - 9)) * (0.9 + 0.1 * ((x * 8 + t) % 1))));
  assert.deepEqual([slow.gaps, slow.still], [[], []]);
  assert.deepEqual(describeLook(r).map((l) => l.replace(/:.*?(\d)/, ": $1")), ["black for a moment, maybe a gap between two clips: 3-3.1 s", "black for a second or longer: 6-7.5, 19-20 s", "the picture stands still for 3 s or longer: 10-14 s"]);
});

test("in a file, by its own frames", { skip }, async () => {
  const file = join(dir, "x.mp4"), clean = join(dir, "clean.mp4");
  const make = (out: string, filter: string) => must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `testsrc2=s=640x360:r=60000/1001:d=9,${filter}format=yuv420p10le`, "-c:v", "libsvtav1", "-preset", "12", out]);
  await Promise.all([make(clean, ""), make(file, "drawbox=c=black:t=fill:enable='between(n,60,63)',drawbox=c=white:t=fill:enable='between(t,2,4)*lt(mod(t,0.125),0.0625)',drawbox=c=gray:t=fill:enable='gte(t,5)',")]);
  assert.deepEqual(await look(engine!, clean, 60000 / 1001, "bt709"), { black: [], gaps: [], still: [], flashing: [] });
  const { look: r } = await verify(engine!, file, { look: true });
  assert.equal(r!.gaps.length, 1);
  assert.ok(Math.abs(r!.gaps[0]!.from - 1.001) < 0.01 && Math.abs(r!.gaps[0]!.to - 1.068) < 0.01, JSON.stringify(r));
  assert.ok(r!.flashing.length === 1 && Math.abs(r!.flashing[0]!.from - 2) < 0.2 && Math.abs(r!.flashing[0]!.to - 4) < 0.2, JSON.stringify(r));
  assert.ok(r!.still.length === 1 && Math.abs(r!.still[0]!.from - 5) < 0.1, JSON.stringify(r));
  // Where the video itself fades out and in it is meant to be black, with a frame of room; the rest is still named.
  const gaps = async (...fades: [number, number][]) => (await verify(engine!, file, { look: true, fades: fades.map(([from, to]) => ({ from, to })) })).look!.gaps.length;
  assert.deepEqual([await gaps([0.8, 1.04], [1.04, 1.3]), await gaps([0.8, 1.02]), await gaps([1.06, 1.3])], [0, 1, 1]);
  assert.equal((await verify(engine!, clean)).look, undefined);
  // When the look fails, the file is still right.
  const ffmpeg = join(dir, "ffmpeg");
  await writeFile(ffmpeg, `#!/usr/bin/env bash\ncase "$*" in *extractplanes*) echo "no memory" >&2; exit 1;; esac\nexec ${JSON.stringify(engine!.ffmpeg)} "$@"\n`, { mode: 0o755 });
  const failed = await verify(Object.create(engine!, { ffmpeg: { value: ffmpeg } }), clean, { look: true });
  assert.deepEqual([failed.look, failed.problems], [undefined, ["no sound"]]);
  assert.match(failed.warnings.join(), /^looking through .*clean\.mp4 failed:\n.*no memory/);
});
