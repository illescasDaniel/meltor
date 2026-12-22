/** HDR10 metadata, the SDR table, light levels, and checks of finished files. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { addMetadata, av1MetadataTypes, defaultLut, encodeArgs, frameLight, hevcSeiTypes, lutSize, metadataBoxes, parseMetadata, pqToNits } from "../src/hdr10.ts";
import { must } from "../src/process.ts";
import { checkDtd, checkValue, parseDtd } from "../src/validate.ts";
import { findIn, soundSource, verify } from "../src/verify.ts";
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
  const a = encodeArgs("libsvtav1", 18, 120, "p6", m);
  assert.equal(a[a.indexOf("-svtav1-params") + 1], "mastering-display=G(0.265,0.69)B(0.15,0.06)R(0.68,0.32)WP(0.3127,0.329)L(1000,0.005):content-light=788,98");
  assert.ok(!encodeArgs("libsvtav1", 18, 120, "p6", undefined).includes("-svtav1-params"));
});

test("metadata units are found in AV1 and HEVC streams", () => {
  const obu = (type: number, body: number[]) => [(type << 3) | 2, body.length, ...body], nal = (type: number, body: number[]) => [0, 0, 1, type << 1, 1, ...body];
  assert.deepEqual([...av1MetadataTypes(Uint8Array.from([...obu(2, []), ...obu(5, [1, 9, 9]), ...obu(5, [2, 9]), ...obu(6, [42, 2, 1])]))], [1, 2]);
  assert.deepEqual([...hevcSeiTypes(Buffer.from([...nal(39, [137, 4, 0, 0, 3, 1, 2, 0x80]), ...nal(39, [144, 1, 7, 0x80]), ...nal(1, [5, 1, 1, 0x80])]))], [137, 144]);
  assert.deepEqual([...hevcSeiTypes(Buffer.from(nal(39, [255, 2, 1, 9, 0x80])))], [257]);
});

test("metadata goes into an MP4 once, and the file still plays", { skip }, async () => {
  const f = await make("hlg.mp4", ["-f", "lavfi", "-i", "color=gray:s=320x192:r=30:d=0.2,format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv", "-c:v", "libsvtav1", "-preset", "12"]);
  const md = { peak: 1000, maxCll: 400, maxFall: 100 };
  await addMetadata(f, md);
  await assert.rejects(addMetadata(f, md), /already/);
  const out = await make("pq.mp4", ["-i", f, "-f", "lavfi", "-i", "sine=d=0.2", ...encodeArgs("libsvtav1", 40, 30, "p1", md), "-c:a", "libopus"]);
  const good = await verify(engine!, out, { transfer: "pq", frames: 6 });
  assert.deepEqual(good.problems, []);
  assert.match(good.found.join("; "), /HDR10; mastering peak 1000 nits; MaxCLL 400, MaxFALL 100; HDR metadata in the video stream; no SDR table/);
  assert.deepEqual((await verify(engine!, out, { transfer: "pq", frames: 7, lut: true })).problems, ["6 frames, not 7", "no SDR table attached"]);
  assert.match((await verify(engine!, out, { transfer: "hlg" })).problems.join("; "), /color_transfer is smpte2084.*colr box says 9\/16\/9, not 9\/18\/9/);
});

test("an SDR file passes as SDR, and a missing sound is a problem", { skip }, async () => {
  const f = await make("sdr.mp4", ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=0.5,format=yuv420p10le", "-c:v", "libsvtav1", "-preset", "12"]);
  assert.deepEqual((await verify(engine!, f)).problems, ["no sound"]);
  assert.match((await verify(engine!, f, { transfer: "hlg" })).problems.join("; "), /color_primaries is/);
});

test("sound is found where it comes from", { skip }, async () => {
  const src = await make("noise.wav", ["-f", "lavfi", "-i", "anoisesrc=d=40:seed=7:r=48000"]), cut = await make("cut.wav", ["-ss", "31.25", "-i", src, "-t", "4"]);
  const { time, likeness } = await soundSource(engine!, src, cut, 1);
  assert.ok(Math.abs(time - 32.25) < 0.001, String(time));
  assert.ok(likeness > 0.99, String(likeness));
  const x = Float32Array.from({ length: 200000 }, (_, i) => Math.sin(i * i)); // crosses the blocks the search works in
  for (const at of [0, 65000, 198000]) assert.equal(findIn(x, x.slice(at, at + 2000)).lag, at);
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
