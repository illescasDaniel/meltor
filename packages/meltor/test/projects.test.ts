/** Projects that Meltor didn't write, such as those of Shotcut or by hand: what is accepted, what is refused, and how long they are. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { pictureId } from "../src/picture.ts";
import { must } from "../src/process.ts";
import { readProject, render, type RenderSettings } from "../src/render.ts";
import { validate } from "../src/validate.ts";
import { cannotDraw, fakeGpu } from "./fake-gpu.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-projects-")); });
after(() => rm(dir, { recursive: true, force: true }));

const profile = (colorspace = 709) => `<profile width="320" height="192" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="5" display_aspect_den="3" frame_rate_num="30" frame_rate_den="1" colorspace="${colorspace}"/>`;
const props = (p: Record<string, string>) => Object.entries(p).map(([k, v]) => `<property name="${k}">${v}</property>`).join("");
const source = (id: string, resource: string, more: Record<string, string> = {}) => `<producer id="${id}" in="0" out="29">${props({ length: "30", resource, ...more })}</producer>`;
const filter = (service: string, more: Record<string, string> = {}) => `<filter>${props({ mlt_service: service, ...more })}</filter>`;
const playlist = (id: string, ...producers: string[]) => `<playlist id="${id}">${producers.map((p) => `<entry producer="${p}" in="0" out="29"/>`).join("")}</playlist>`;
const RED = source("p", "red", { mlt_service: "color" });
let n = 0;
const write = async (body: string, { name = `p${++n}.mlt`, attributes = "", head = profile() } = {}) => { const f = join(dir, name); await writeFile(f, `<?xml version="1.0"?>\n<mlt${attributes}>${head}${body}</mlt>`); return f; };
/** A timeline with one track. */
const one = (sources: string, producers: string[], inside = "", out = ` out="${producers.length * 30 - 1}"`) => `${sources}${playlist("a", ...producers)}<tractor id="t" in="0"${out}><track producer="a"/>${inside}</tractor>`;
const check = async (file: string, options?: Parameters<typeof validate>[2]) => { const { errors, warnings } = await validate(file, engine!, options); return { errors: errors.join("\n"), warnings: warnings.join("\n") }; };

test("files that are missing are errors, with the clip and the whole path", { skip }, async () => {
  await writeFile(join(dir, "there.png"), "x");
  const all = await write(one(source("p", "there.png") + source("q", "gone.png", { mlt_service: "qimage" }) + source("s", "2:gone.mp4", { mlt_service: "timewarp" }) + source("r", "row%03d.png", { mlt_service: "qimage" }), ["p", "q", "s", "r"], filter("avfilter.lut3d", { "av.file": "gone.cube" })));
  const { errors } = await check(all);
  assert.deepEqual(errors.split("\n"), [
    `filter (avfilter.lut3d) on tractor t: gone.cube is missing: there is no file ${join(dir, "gone.cube")}`, `producer q (qimage): gone.png is missing: there is no file ${join(dir, "gone.png")}`,
    `producer r (qimage): row%03d.png is missing: there is no file ${join(dir, "row%03d.png")}`, `producer s (timewarp): gone.mp4 is missing: there is no file ${join(dir, "gone.mp4")}`]);
  assert.match((await check(await write(one(source("p", "gone.mp4"), ["p"])))).errors, /producer p: gone\.mp4 is missing/);
  // For clips that are not made yet, and for the sound alone, which needs no pictures.
  assert.equal((await check(all, { files: "none" })).errors, "");
  assert.doesNotMatch((await check(all, { files: "heard" })).errors, /png|cube/);
  // What nothing on the timeline uses is a warning, and what is missing in a project that is a clip is found too.
  const unused = await check(await write(source("u", "gone.mp4") + one(RED, ["p"])));
  assert.deepEqual([unused.errors, /producer u: .*gone\.mp4, but nothing on the timeline uses it/.test(unused.warnings)], ["", true]);
  await write(one(source("p", "gone.png"), ["p"]), { name: "inner.mlt" });
  assert.match((await check(await write(one(source("p", "inner.mlt", { mlt_service: "xml" }), ["p"])))).errors, /producer p \(xml\): in inner\.mlt: gone\.png is missing/);
});

test("what is no file is not looked for", { skip }, async () => {
  for (const f of ["row001.png", "row002.png"]) await writeFile(join(dir, f), "x");
  const sources = [["red", { mlt_service: "color" }], ["#ff00ff00", {}], ["color:blue", {}], ["noise", {}], ["", { mlt_service: "qtext", text: "a.b/c" }], ["row%03d.png", { mlt_service: "qimage" }], [".all.png", { mlt_service: "qimage" }], ["https://example.invalid/a.mp4", { mlt_service: "avformat" }]] as const;
  const file = await write(one(sources.map(([r, more], i) => source(`p${i}`, r, more)).join(""), sources.map((_, i) => `p${i}`), filter("qtext", { argument: "a/b.png" })));
  assert.equal((await check(file)).errors, "");
});

test("a relative root starts at the current folder, as in melt", { skip }, async () => {
  await mkdir(join(dir, "media"), { recursive: true });
  await writeFile(join(dir, "media/one.png"), "x");
  const project = one(source("p", "one.png"), ["p"]), good = await write(project, { attributes: ` root="${relative(process.cwd(), join(dir, "media"))}"` }), bad = await write(project, { attributes: ' root="media"' });
  assert.equal((await check(good)).errors, "");
  assert.match((await check(bad)).errors, new RegExp(`there is no file ${join(process.cwd(), "media/one.png")}`));
  assert.equal((await readProject(good)).root.attrs["root"], join(dir, "media"));
});

test("the length of a project is the one that melt plays", async () => {
  const frames = async (body: string, o = {}) => (await readProject(await write(body, o))).info.frames, two = playlist("b", "p", "p");
  assert.equal(await frames(one(RED, ["p"], "", "")), 30); // no `out`
  assert.equal(await frames(`${RED}${playlist("a", "p")}${two}<tractor id="t"><track producer="a"/><track producer="b"/></tractor>`), 60);
  assert.equal(await frames(one(RED, ["p"], "", ' out="44"')), 30); // its tracks are shorter
  assert.equal(await frames(one(RED, ["p", "p"], "", ' out="29"')), 30); // Shotcut's `out` counts where the tracks are longer
  assert.equal(await frames(`${RED}<playlist id="a"><entry producer="p" in="10" out="59"/><blank length="5"/></playlist><tractor id="t" in="0" out="54"><track producer="a"/></tractor>`), 25); // a clip can't go past its source
  // An entry without `in` and `out` plays what its producer shows, with only one of them the rest of the source.
  const entry = (cut: string, length = '<property name="length">1000</property>') => frames(`<producer id="p" in="10" out="99">${length}<property name="resource">red</property><property name="mlt_service">color</property></producer><playlist id="a"><entry producer="p"${cut}/></playlist><tractor id="t"><track producer="a"/></tractor>`);
  assert.deepEqual([await entry(""), await entry("", ""), await entry(' in="5"'), await entry(' out="50"')], [90, 90, 995, 51]);
  const { info } = await readProject(await write(one(RED, ["p"], "", ""), { head: "" }));
  assert.deepEqual([info.width, info.height, info.fps, info.frames], [720, 576, 25, 30]); // no <profile>: PAL
  await assert.rejects(readProject(await write(one('<producer id="p"><property name="resource">a.mp4</property></producer>', [], "", "") .replace("</playlist>", '<entry producer="p"/></playlist>'))), /length of the timeline is not known/);
  await assert.rejects(readProject(await write(one(RED, [], "", ""))), /the timeline is empty/);
  await assert.rejects(readProject(await write(one(RED, ["p"]), { attributes: ' profile="atsc_1080p_30"' })), /only a name/);
});

test("a project that is longer than its tracks says so, and a clip can't go on after its file", { skip }, async () => {
  assert.match((await check(await write(one(RED, ["p"], "", ' out="44"')))).warnings, /tractor t: it should last 1\.5 s, but its tracks end at 1 s/);
  await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x192:r=30:d=1", "-c:v", "libsvtav1", "-preset", "12", join(dir, "short.mp4")]);
  const clip = (out: number) => write(`<producer id="p"><property name="resource">short.mp4</property></producer><playlist id="a"><entry producer="p" in="0" out="${out}"/></playlist><tractor id="t" in="0" out="${out}"><track producer="a"/></tractor>`);
  assert.equal((await check(await clip(29))).errors, "");
  assert.match((await check(await clip(44))).errors, /producer p: a clip goes on to frame 44, but short\.mp4 ends at frame 29/);
});

test("a project can't contain itself, and nothing can come after what uses it", { skip }, async () => {
  const t = (body: string) => write(body).then(check).then((r) => r.errors);
  assert.match(await t(`${RED}<tractor id="t" in="0" out="29"><track producer="t"/></tractor>`), /track in tractor t refers to that tractor: a project can't contain itself/);
  assert.match(await t(`${RED}<playlist id="a"><entry producer="a" in="0" out="29"/></playlist><tractor id="t" in="0" out="29"><track producer="a"/></tractor>`), /entry in playlist a refers to that playlist: a project can't contain itself/);
  assert.match(await t(`${RED}<tractor id="t" in="0" out="29"><track producer="x"/></tractor><tractor id="x" in="0" out="29"><track producer="t"/></tractor>`), /refers to "x", which is further down/);
  assert.match((await check(await write(one(source("p", "self.mlt", { mlt_service: "xml" }), ["p"]), { name: "self.mlt" }))).errors, /the project contains itself: self\.mlt > self\.mlt/);
});

test("filters that melty is built without, and transitions to a track that isn't there, are errors that say what to do", { skip }, async () => {
  const t = (inside: string) => write(one(RED, ["p"], inside)).then((f) => check(f)).then((r) => r.errors);
  assert.equal(await t(filter("dynamictext", { argument: "x" })), 'filter (dynamictext) on tractor t: melty is built without Shotcut\'s "Text: Simple": remove it or use "Text: Rich" (qtext)');
  assert.equal(await t(filter("frei0r.nosuch")), "filter (frei0r.nosuch) on tractor t: melty is built without this filter: remove it");
  assert.match(await t(filter("mask_start", { filter: "frei0r.alphaspot" })), /its mask needs frei0r\.alphaspot: melty is built without Shotcut's "Mask: Simple Shape"/);
  assert.equal(await t(filter("mask_start", { filter: "0" }) + filter("mask_apply")), "");
  const join = (b: number, more = {}) => `<transition>${props({ mlt_service: "movit.overlay", a_track: "0", b_track: String(b), ...more })}</transition>`;
  assert.match(await t(join(7)), /transition \(movit\.overlay\) on tractor t: b_track is 7, but the last track is 0/);
  assert.equal(await t(join(7, { disable: "1" })), "");
});

test("colour tags that don't fit together are refused before the render", { skip }, async () => {
  const t = async (colorspace: number, transfer?: string) => (await check(await write(one(RED, ["p"], "").replace("<track ", `${transfer ? props({ "shotcut:colorTransfer": transfer }) : ""}<track `), { head: profile(colorspace) }))).errors;
  for (const good of [t(709), t(709, "sdr"), t(2020, "arib-std-b67")]) assert.equal(await good, "");
  assert.match(await t(2020), /BT\.2020, but the project doesn't say that it is HLG/);
  assert.match(await t(2020, "sdr"), /BT\.2020 without HLG can't be rendered/);
  assert.match(await t(2020, "smpte2084"), /in PQ \(HDR10\), which can't be rendered/);
  assert.match(await t(709, "arib-std-b67"), /says HLG, but its profile is not BT\.2020/);
});

/** Two clips with a dissolve between them, as Shotcut has it: a tractor whose tracks are cuts of both, and markers. */
const dissolve = (at: number, frames: number, after: number, marker = "one") => {
  const cut = (service: string, more = {}) => `<transition out="${frames - 1}">${props({ a_track: "0", b_track: "1", mlt_service: service, ...more })}</transition>`, out = at + frames + after - 1;
  return `<producer id="p" in="0" out="419">${props({ length: "420", resource: "red.mp4" })}</producer><producer id="q" in="0" out="419">${props({ length: "420", resource: "blue.mp4" })}</producer>
<tractor id="x" in="0" out="${frames - 1}">${props({ "shotcut:transition": "lumaMix" })}<track producer="p" in="${at}" out="${at + frames - 1}"/><track producer="q" in="0" out="${frames - 1}"/>${cut("luma")}${cut("mix", { start: "-1", accepts_blanks: "1" })}</tractor>
<playlist id="a"><entry producer="p" in="0" out="${at - 1}"/><entry producer="x" in="0" out="${frames - 1}"/><entry producer="q" in="${frames}" out="${frames + after - 1}"/></playlist>
<tractor id="t" in="0" out="${out}"><properties name="shotcut:markers"><properties name="0">${props({ text: marker, start: "00:00:00.500", end: "00:00:00.500", color: "#008000" })}</properties></properties><track producer="a"/></tractor>`;
};
const clips = async () => { for (const c of ["red", "blue"]) await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", `color=${c}:s=320x192:r=30:d=14,format=yuv420p`, "-f", "lavfi", "-i", "sine=d=14", "-c:v", "libsvtav1", "-preset", "12", "-c:a", "libopus", join(dir, `${c}.mp4`)]); };

test("markers change nothing in the picture, the cuts of a dissolve do", { skip }, async () => {
  await clips();
  const id = async (body: string) => { const f = await write(body); assert.deepEqual(await check(f), { errors: "", warnings: "" }); return pictureId(engine!, (await readProject(f)).root, dir); };
  const same = await id(dissolve(30, 15, 30));
  assert.equal(await id(dissolve(30, 15, 30, "another")), same);
  assert.notEqual(await id(dissolve(30, 15, 30).replace('<track producer="q" in="0" out="14"/>', '<track producer="q" in="1" out="15"/>')), same);
});

test("a dissolve is drawn right, also over two pieces and in a part", { skip: cannotDraw(engine) }, async () => {
  await clips();
  const gpu = await fakeGpu(engine!, join(dir, "gpu"), true), mlt = await write(dissolve(105, 31, 234)), work = join(dir, "work");
  const go = async (name: string, settings: RenderSettings = {}) => {
    const out = join(dir, name);
    await render(gpu.engine, mlt, out, { jobs: 2, retries: 0, lufs: null, ...settings }, work, () => {});
    const { stdout } = await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", out, "-vf", "scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"]);
    return Array.from({ length: stdout.length / 3 }, (_, i) => [...stdout.subarray(i * 3, i * 3 + 3)]);
  };
  const all = await go("all.mp4"), is = (i: number, r: number, b: number) => { const [x, y, z] = all[i]!; assert.ok(Math.abs(x! - r) < 25 && y! < 25 && Math.abs(z! - b) < 25, `frame ${i}: ${x} ${y} ${z}`); };
  assert.equal(all.length, 370);
  assert.ok((await gpu.calls()).length > 1);
  is(50, 254, 0); is(104, 254, 0); is(108, 224, 30); is(120, 127, 127); is(140, 0, 254); is(300, 0, 254);
  assert.deepEqual(await go("part.mp4", { frames: [100, 140], reuse: false }), all.slice(100, 141));
});
