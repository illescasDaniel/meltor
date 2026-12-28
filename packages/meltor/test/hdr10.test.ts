/** HDR10 metadata, the SDR table, light levels, and checks of finished files. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Engine, findEngine } from "../src/engine.ts";
import { addMetadata, av1MetadataTypes, defaultLut, finishAv1, frameLight, hevcSeiTypes, insertObus, lightLevel, lutSize, metadataBoxes, metadataObus, parseMetadata, pqToNits } from "../src/hdr10.ts";
import { convert, countFrames, probe } from "../src/media.ts";
import { exec, must } from "../src/process.ts";
import { checkDtd, checkValue, parseDtd } from "../src/validate.ts";
import { compare, findIn, soundSource, verify } from "../src/verify.ts";
import { parseXml } from "../src/xml.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-hdr-")); });
after(() => rm(dir, { recursive: true, force: true }));
const make = async (name: string, args: string[]) => { const f = join(dir, name); await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", ...args, f]); return f; };

test("the SDR table is complete, grey stays grey and graphics white is 239", () => {
  const text = defaultLut(), rows = text.split("\n").slice(4, -1).map((l) => l.split(" ").map(Number));
  assert.equal(lutSize(text), 33);
  assert.deepEqual([rows[0], rows.at(-1)], [[0, 0, 0], [1, 1, 1]]);
  for (let i = 0; i < 33; i++) { const g = rows[i * (1 + 33 + 33 * 33)]!; assert.ok(Math.max(...g) - Math.min(...g) < 2e-3); }
  assert.ok(rows[24]![0]! > rows[24]![2]!); // red runs fastest
  assert.ok(Math.abs(pqToNits(0.5806888) - 203) < 0.1);
  for (const [bad, why] of [["1 1 1\n", /no LUT_3D_SIZE/], ["LUT_3D_SIZE 2\n0 0 0\n", /1 table lines, expected 2\^3/], ["LUT_3D_SIZE 2\n0 0\n", /bad table line/]] as const) assert.throws(() => lutSize(bad), why);
});

test("light: the brightest 0.01 % doesn't count, the mean does", () => {
  const nits = [0, 100, 1000], hist = (o: Record<number, number>) => [0, 1, 2].map((i) => o[i] ?? 0);
  assert.deepEqual(frameLight(hist({ 1: 100000 }), nits), [100, 100]);
  assert.equal(frameLight(hist({ 0: 50000, 1: 49995, 2: 5 }), nits)[0], 100);
  assert.equal(frameLight(hist({ 0: 50000, 1: 49000, 2: 1000 }), nits)[0], 1000);
});

test("metadata: values, boxes and the encoder's text", () => {
  const m = parseMetadata("1000, 788,98"), b = metadataBoxes(m);
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => b.readUInt16BE(8 + i * 2)), [13250, 34500, 7500, 3000, 34000, 16000, 15635, 16450]);
  assert.deepEqual([b.readUInt32BE(24), b.readUInt32BE(28), b.readUInt16BE(40), b.readUInt16BE(42)], [10000000, 50, 788, 98]);
  assert.throws(() => parseMetadata("1000,400"), /PEAK,MAXCLL,MAXFALL/);
  assert.throws(() => parseMetadata("1000,0,0"), /MaxCLL 0 .*expected 1 <= MaxCLL/);
  const o = metadataObus(m), display = 3 + 4 + 1 + 3;
  assert.deepEqual([...o.subarray(0, 8)], [0x2a, 6, 1, 788 >> 8, 788 & 255, 0, 98, 0x80]);
  assert.deepEqual([...o.subarray(8, 11), o.at(-1)], [0x2a, 26, 2, 0x80]);
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => o.readUInt16BE(display + i * 2)), [0.68, 0.32, 0.265, 0.69, 0.15, 0.06, 0.3127, 0.329].map((x) => Math.round(x * 65536))); // red first, unlike in the boxes
  assert.deepEqual([o.readUInt32BE(display + 16) / 256, o.readUInt32BE(display + 20)], [1000, 82]);
  assert.deepEqual([...av1MetadataTypes(o)], [1, 2]);
});

test("metadata goes behind every sequence header, wherever the stream is cut", async () => {
  const obu = (type: number, n: number) => [(type << 3) | 2, ...(n < 128 ? [n] : [(n & 127) | 128, n >> 7]), ...Array.from({ length: n }, (_, i) => i & 255)];
  const a = [...obu(2, 0), ...obu(1, 11)], b = [...obu(6, 300), ...obu(2, 0), ...obu(1, 11)], c = [(4 << 3) | 6, 0, 2, 10, 10], units = Buffer.from([1, 2, 3]);
  const through = async (parts: Buffer[]) => Buffer.concat(await Readable.from(parts).pipe(insertObus(units)).toArray());
  const whole = Buffer.from([...a, ...b, ...c]), want = [...a, 1, 2, 3, ...b, 1, 2, 3, ...c];
  for (const size of [1, 2, 7, 128, 1000]) assert.deepEqual([...await through(Array.from({ length: Math.ceil(whole.length / size) }, (_, i) => whole.subarray(i * size, (i + 1) * size)))], want, `pieces of ${size}`);
  for (const [bad, why] of [[whole.subarray(0, -1), /middle of a unit/], [Buffer.from([1 << 3, 0]), /without a size/]] as const)
    await assert.rejects(pipeline(Readable.from([bad]), insertObus(units), new Writable({ write: (_, __, done) => done() })), why);
});

test("metadata units are found in AV1 and HEVC streams", () => {
  const obu = (type: number, body: number[]) => [(type << 3) | 2, body.length, ...body], nal = (type: number, body: number[]) => [0, 0, 1, type << 1, 1, ...body];
  assert.deepEqual([...av1MetadataTypes(Uint8Array.from([...obu(2, []), ...obu(5, [1, 9, 9]), ...obu(5, [2, 9]), ...obu(6, [42, 2, 1])]))], [1, 2]);
  assert.deepEqual([...hevcSeiTypes(Buffer.from([...nal(39, [137, 4, 0, 0, 3, 1, 2, 0x80]), ...nal(39, [144, 1, 7, 0x80]), ...nal(1, [5, 1, 1, 0x80])]))], [137, 144]);
  assert.deepEqual([...hevcSeiTypes(Buffer.from(nal(39, [255, 2, 1, 9, 0x80])))], [257]);
});

const grey = (transfer: string, y: number) => ["-f", "lavfi", "-i", `color=gray:s=320x192:r=30:d=0.2,format=yuv420p10le,geq=lum=${y}:cb=512:cr=512,setparams=color_primaries=bt2020:color_trc=${transfer}:colorspace=bt2020nc:range=tv`, "-c:v", "libsvtav1", "-preset", "12"];

test("an AV1 file becomes HDR10 without a new encode", { skip }, async () => {
  const f = await make("hlg.mp4", grey("arib-std-b67", 573)), video = join(dir, "pq-video.mp4"), md = { peak: 1000, maxCll: 400, maxFall: 100 };
  await finishAv1(engine!, f, video, "30/1", md);
  await assert.rejects(addMetadata(video, md), /already/);
  const out = await make("pq.mp4", ["-i", video, "-f", "lavfi", "-i", "sine=d=0.2", "-c:v", "copy", "-c:a", "libopus"]);
  const good = await verify(engine!, out, { transfer: "pq", frames: 6 });
  assert.deepEqual(good.problems, []);
  assert.match(good.found.join("; "), /HDR10; mastering peak 1000 nits; MaxCLL 400, MaxFALL 100; HDR metadata in the video stream; no SDR table/);
  assert.deepEqual((await verify(engine!, out, { transfer: "pq", frames: 7, lut: true })).problems, ["6 frames, not 7", "no SDR table attached"]);
  assert.match((await verify(engine!, out, { transfer: "hlg" })).problems.join("; "), /color_transfer is smpte2084.*colr box says 9\/16\/9, not 9\/18\/9/);
  const picture = async (x: string) => (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", x, "-map", "0:v:0", "-f", "md5", "-"])).stdout.toString();
  assert.equal(await picture(out), await picture(f));
  const bare = join(dir, "bare.mp4");
  await finishAv1(engine!, f, bare, "30/1", undefined);
  assert.match((await verify(engine!, bare, { transfer: "pq" })).problems.join("; "), /no mastering metadata.*missing in the video stream: mastering, light/);
});

test("the light level is the same measured on HLG and on PQ: white is 203 nits", { skip }, async () => {
  const hlg = await make("light-hlg.mp4", grey("arib-std-b67", 721)), pq = await make("light-pq.mp4", grey("smpte2084", 573));
  for (const [f, isPq] of [[hlg, false], [pq, true]] as const) { const { maxCll, maxFall } = await lightLevel(engine!, f, 320, 192, isPq); for (const x of [maxCll, maxFall]) assert.ok(Math.abs(x - 203) <= 3, String(x)); }
});

test("an SDR file passes as SDR, and a missing sound is a problem", { skip }, async () => {
  const f = await make("sdr.mp4", ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=0.5,format=yuv420p10le", "-c:v", "libsvtav1", "-preset", "12"]);
  assert.deepEqual((await verify(engine!, f)).problems, ["no sound"]);
  assert.match((await verify(engine!, f, { transfer: "hlg" })).problems.join("; "), /color_primaries is/);
});

test("a file is compared with its project: size, frame rate, frames and colours", { skip }, async () => {
  const sdr = ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1,format=yuv420p10le", "-f", "lavfi", "-i", "sine=d=1", "-c:a", "libopus", "-c:v", "libsvtav1", "-preset", "12"], tags = ["-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc"];
  const file = await make("as-planned.mp4", sdr), hlg = await make("hlg.mp4", [...sdr.slice(0, 3), `${sdr[3]},setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv`, ...sdr.slice(4), ...tags]);
  const project = { width: 320, height: 180, fps: 30, frames: 30, hlg: false }, problems = async (f: string, p: object, more = {}) => (await verify(engine!, f, { project: { ...project, ...p }, ...more })).problems;
  assert.deepEqual([await problems(file, {}), await problems(hlg, { hlg: true })], [[], []]);
  assert.deepEqual(await problems(file, { width: 640, height: 360 }), ["the picture is 320x180, not 640x360 as in the project"]);
  assert.deepEqual(await problems(file, { fps: 60, frames: 60 }), ["the picture has 30 fps, not 60 as in the project", "30 frames, not 60"]);
  assert.deepEqual(await problems(file, { fps: 30000 / 1001 }), ["the picture has 30 fps, not 29.97 as in the project"]);
  assert.deepEqual(await problems(file, { hlg: true }), ["the picture is SDR, but the project is HLG"]);
  assert.deepEqual(await problems(hlg, {}), ["the picture is HLG, but the project is SDR"]);
  assert.deepEqual((await verify(engine!, hlg, { transfer: "sdr" })).problems, ["the picture is HLG, not SDR"]);
});

test("10 bits are 10 bits, and sound that starts late is a warning", { skip }, async () => {
  const input = ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1", "-f", "lavfi", "-i", "sine=d=1"];
  assert.deepEqual((await verify(engine!, await make("eight.mkv", [...input, "-c:v", "ffv1", "-pix_fmt", "yuv410p"]))).problems, ["the picture is yuv410p, not 10-bit"]);
  const good = await make("on-time.mkv", [...input, "-c:v", "ffv1", "-pix_fmt", "yuv420p10le"]), late = await make("too-late.mkv", ["-i", good, "-itsoffset", "0.5", "-i", good, "-map", "0:v", "-map", "1:a", "-c", "copy"]);
  assert.deepEqual([(await verify(engine!, good)).warnings, (await verify(engine!, late)).warnings], [[], ["the sound starts 0.50 s after the picture"]]);
});

test("sound is found where it comes from", { skip }, async () => {
  const src = await make("noise.wav", ["-f", "lavfi", "-i", "anoisesrc=d=40:seed=7:r=48000"]), cut = await make("cut.wav", ["-ss", "31.25", "-i", src, "-t", "4"]);
  const { time, likeness } = await soundSource(engine!, src, cut, 1);
  assert.ok(Math.abs(time - 32.25) < 0.001, String(time));
  assert.ok(likeness > 0.99, String(likeness));
  const x = Float32Array.from({ length: 200000 }, (_, i) => Math.sin(i * i)); // crosses the blocks the search works in
  for (const at of [0, 65000, 198000]) assert.equal(findIn(x, x.slice(at, at + 2000)).lag, at);
});

test("sound that is not in the source is an error, and places that are as good are named", { skip }, async () => {
  const noise = (name: string, seed: number) => make(name, ["-f", "lavfi", "-i", `anoisesrc=d=6:seed=${seed}:r=48000`]), src = await noise("one.wav", 1), other = await noise("other.wav", 2);
  await assert.rejects(soundSource(engine!, src, other, 1), /is not in .*one\.wav: the most similar place, at .* s, has a likeness of only 0\.0/);
  const loop = await make("loop.wav", ["-stream_loop", "2", "-i", src]), cut = await make("loop-cut.wav", ["-ss", "7", "-i", loop, "-t", "3"]);
  const first = await soundSource(engine!, loop, cut, 0), near = await soundSource(engine!, loop, cut, 0, 2, 13.1);
  assert.deepEqual([first.others.length, near.time, near.others], [2, 13, [7, 1]]);
  // Louder than the part that is looked for, but not like it.
  const x = Float32Array.from({ length: 60000 }, (_, i) => Math.sin(i * i) * (i < 30000 ? 1 : 0.01));
  assert.deepEqual(findIn(x, x.slice(40000, 42000)), { lag: 40000, likeness: findIn(x, x.slice(40000, 42000)).likeness, others: [] });
  const silent = await make("silent.mp4", ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1", "-c:v", "libsvtav1", "-preset", "12"]);
  for (const [a, b, at, why] of [[src, silent, 0, /silent\.mp4 has no sound/], [silent, src, 0, /silent\.mp4 has no sound/], [src, src, -1, /starts at 0/], [src, src, 9, /ends before 9 s/], [cut, src, 0, /is not in|is shorter/]] as const) await assert.rejects(soundSource(engine!, a, b, at), why);
});

test("the command says what it found, and its exit code too", { skip }, async () => {
  const run = async (...args: string[]) => { const r = await exec(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args], { cwd: dir }); return [r.code, `${r.stdout}${r.stderr}`] as const; };
  await make("tone.wav", ["-f", "lavfi", "-i", "sine=f=440:d=9"]); await make("tone-cut.wav", ["-f", "lavfi", "-i", "sine=f=440:d=3"]); await make("noise-cut.wav", ["-f", "lavfi", "-i", "anoisesrc=d=3:seed=5"]);
  const tone = await run("sync", "tone.wav", "tone-cut.wav", "0", "--expect", "5"), lost = await run("sync", "tone.wav", "noise-cut.wav", "0");
  assert.deepEqual([tone[0], lost[0]], [0, 1]);
  assert.match(tone[1], /0 s in the file is 5\.0000 s in the source .*: OK\nwarning: it is as much like \d+ other places/);
  assert.match(lost[1], /is not in tone\.wav/);
  await writeFile(join(dir, "hlg.mlt"), '<mlt><profile width="640" height="360" frame_rate_num="30" frame_rate_den="1" colorspace="2020"/><producer id="p"><property name="length">30</property><property name="resource">red</property></producer><tractor out="29"><property name="shotcut:colorTransfer">arib-std-b67</property><track producer="p"/></tractor></mlt>');
  await make("small.mkv", ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=1", "-f", "lavfi", "-i", "sine=d=1", "-c:v", "ffv1", "-pix_fmt", "yuv420p10le"]);
  const wrong = await run("verify", "small.mkv", "--project", "hlg.mlt", "--no-look");
  assert.equal(wrong[0], 1);
  assert.match(wrong[1], /PROBLEM: the picture is 320x180, not 640x360 as in the project\nPROBLEM: the picture is SDR, but the project is HLG/);
});

test("pictures side by side: other shapes fit in, and there is always a new picture or an error", { skip }, async () => {
  const wide = await make("wide.mp4", ["-f", "lavfi", "-i", "color=white:s=320x180:r=30:d=1", "-c:v", "libsvtav1", "-preset", "12"]), tall = await make("tall.mkv", ["-f", "lavfi", "-i", "color=white:s=180x320:r=30:d=2", "-c:v", "ffv1"]);
  const squeezed = await make("squeezed.mkv", ["-f", "lavfi", "-i", "color=white:s=240x180:r=30:d=2,setsar=4/3", "-c:v", "ffv1"]), photo = await make("photo.jpg", ["-i", wide, "-frames:v", "1"]), sound = await make("only-sound.wav", ["-f", "lavfi", "-i", "sine=d=1"]);
  const out = join(dir, "side.png"), size = async () => { const v = (await probe(engine!, out)).video!; return [v.width, v.height]; };
  await compare(engine!, [wide, tall, squeezed, photo], 0.5, out);
  assert.deepEqual(await size(), [3840, 540]);
  const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", out, "-vf", "crop=3840:1:0:270,format=gray", "-f", "rawvideo", "-"]), white = [0, 1, 2, 3].map((i) => stdout.subarray(i * 960, (i + 1) * 960).filter((x) => x > 200).length);
  assert.ok(white.every((x, i) => Math.abs(x - [960, 304, 960, 960][i]!) <= 2), String(white));
  await compare(engine!, [squeezed], 1.99, out); // inside the last picture
  assert.deepEqual(await size(), [960, 540]);
  await rm(out);
  await assert.rejects(compare(engine!, [tall, wide], 1.5, out), /wide\.mp4 has no picture at 1\.5 s: it ends at 1 s/);
  await assert.rejects(compare(engine!, [sound], 0, out), /only-sound\.wav has no picture/);
  await assert.rejects(compare(engine!, [wide], -1, out), /starts at 0/);
  assert.equal(existsSync(out), false);
});

test("sound is found to the millisecond in every kind of file, at any second", { skip }, async () => {
  const src = await make("sync.wav", ["-f", "lavfi", "-i", "anoisesrc=d=5:seed=8:r=48000:a=0.1", "-ac", "2"]), opus = await make("sync.mka", ["-i", src, "-c:a", "libopus", "-b:a", "320k"]);
  // A key frame every second: a seek in an MKV goes there, and the sound that belongs to it lies before it.
  const picture = await make("sync-picture.mp4", ["-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=5,format=yuv420p10le", "-c:v", "libsvtav1", "-preset", "12", "-g", "30"]), files: [file: string, late: number][] = [];
  for (const ext of ["mkv", "mp4"]) {
    const both = ["-i", picture, "-i", opus, "-map", "0:v", "-map", "1:a", "-c", "copy"];
    files.push([await make(`sync.${ext}`, both), 0], [await make(`sync-once.${ext}`, ["-i", picture, "-i", src, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "libopus"]), 0]);
    files.push([await make(`sync-late.${ext}`, both.toSpliced(2, 0, "-itsoffset", "0.5")), 0.5]); // its sound starts later than its picture
  }
  files.push([await make("sync.mov", ["-i", src, "-c:a", "pcm_s24le"]), 0], [src, 0]);
  for (const [file, late] of files) for (const at of [0, 0.004, 0.7, 1, 2, 2.013, 3, 4.4]) {
    if (at < late) continue;
    const a = await soundSource(engine!, src, file, at, 0.5), b = await soundSource(engine!, file, src, at - late, 0.5); // also as the source
    assert.ok(Math.abs(a.time - (at - late)) < 0.0005 && a.likeness > 0.95, `${file} at ${at}: ${a.time}, ${a.likeness}`);
    assert.ok(Math.abs(b.time - at) < 0.0005, `${file} as the source, at ${at}: ${b.time}`);
  }
});

test("the sound of a converted part starts at its first frame, wherever a seek lands", { skip }, async () => {
  const src = await make("part.wav", ["-f", "lavfi", "-i", "anoisesrc=d=5:seed=9:r=48000:a=0.1", "-ac", "2"]), picture = await make("part-picture.mp4", ["-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=5,format=yuv420p", "-c:v", "libsvtav1", "-preset", "12", "-g", "30"]);
  // As a picture with transparency, whose conversion needs no graphics card.
  const video = { width: 320, height: 192, fps: [30, 1] as const, color: "sdr" as const }, source = { color: "sdr" as const, alpha: true, fps: 30 };
  const cut = (file: string, from: number) => convert(engine!, file, join(dir, "part.mov"), { source, video, part: { from, frames: 30 } });
  const files: [name: string, late: number, video: string, audio: string][] = [["opus.mkv", 0, "copy", "libopus"], ["aac.mkv", 0, "copy", "aac"], ["opus.mp4", 0, "copy", "libopus"], ["pcm.mov", 0, "png", "pcm_s24le"], ["late.mkv", 0.5, "copy", "libopus"], ["late.mov", 0.5, "png", "pcm_s24le"]];
  for (const [name, late, v, a] of files) {
    const file = await make(`part-${name}`, ["-i", picture, "-itsoffset", String(late), "-i", src, "-map", "0:v", "-map", "1:a", "-c:v", v, "-c:a", a, "-b:a", "256k"]);
    for (const from of [0, 0.5, 2, 71 / 30, 4]) {
      await cut(file, from);
      // The samples without their timestamps, as melt takes them.
      const heard = await make("heard.wav", ["-i", join(dir, "part.mov"), "-map", "0:a"]), at = Math.max(0.1, late - from + 0.1), { time, likeness } = await soundSource(engine!, src, heard, at, 0.35);
      assert.ok(Math.abs(time - (from + at - late)) < 0.0005 && likeness > 0.8, `${name} from ${from}: ${((time - from - at + late) * 1000).toFixed(1)} ms, ${likeness}`);
      assert.equal(await countFrames(engine!, join(dir, "part.mov")), 30);
    }
  }
  await cut(picture, 2);
  assert.deepEqual([(await probe(engine!, join(dir, "part.mov"))).audio, await countFrames(engine!, join(dir, "part.mov"))], [false, 30]);
});

test("property values are checked by type, also in keyframes", () => {
  const bad = (type: string, v: string, o = {}) => { const r = checkValue({ type, ...o }, v); return [r.errors.length, r.warnings.length]; };
  assert.deepEqual([bad("float", "0=1;30|=x"), bad("float", "0=1;30|=0.5"), bad("float", "5", { maximum: 2 }), bad("integer", "true"), bad("boolean", "2"), bad("rect", "0 0 10"), bad("rect", "0=0 0 10 10 1;9=1 1 9 9 1"),
    bad("color", "#12345"), bad("color", "red"), bad("string", "x", { values: ["a", 1] }), bad("string", "1", { values: ["a", 1] })],
  [[1, 0], [0, 0], [0, 1], [0, 0], [1, 0], [1, 0], [0, 0], [1, 0], [0, 0], [1, 0], [0, 0]]);
});

test("the structure is checked against a DTD", () => {
  const dtd = parseDtd('<!ELEMENT a (b*, (c | d)+) ><!ELEMENT b (#PCDATA) ><!ELEMENT c EMPTY ><!ELEMENT d e >\n<!ELEMENT e ANY ><!ATTLIST a id ID #IMPLIED ><!ATTLIST c of IDREF #REQUIRED kind (x|y) "x" >');
  const check = (xml: string) => checkDtd(parseXml(xml), dtd).map((e) => e.replace("structure: ", ""));
  assert.deepEqual(check('<a id="q"><b>text</b><c of="q"/><d><e/><e/></d></a>'), []);
  assert.deepEqual(check('<a><c of="z" kind="w"/><b/></a>'), ['a: <c>, <b> in the wrong place, order or number', 'c: kind="w" is not one of (x|y)', 'c refers to "z", which does not exist']);
  assert.deepEqual(check("<a><c/><f/></a>").slice(1), ['c: the attribute "of" is missing', "<f> is not an MLT element"]);
});
