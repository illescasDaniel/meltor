/** Finished pieces of the picture are used again, but only where nothing changed. */
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { custom, opacity, volume } from "../src/filters.ts";
import { countFrames } from "../src/media.ts";
import { pieceIds } from "../src/picture.ts";
import { choosePieces, encodeKey, keptPieces, PieceStore, type Span } from "../src/pieces.ts";
import { must } from "../src/process.ts";
import { type Entry, Project } from "../src/project.ts";
import { render, renderCopy, type RenderSettings } from "../src/render.ts";
import { parseXml } from "../src/xml.ts";
import { fakeGpu } from "./fake-gpu.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-pieces-")); });
after(() => rm(dir, { recursive: true, force: true }));

test("kept pieces: they fit the key frames, don't overlap, and what is missing is the rest", () => {
  const choose = (kept: Span[], all: Span) => { const { used, missing } = choosePieces(kept.map((span) => ({ span })), all, 120); return [used.map((u) => u.span), missing]; };
  assert.deepEqual(choose([], [0, 999]), [[], [[0, 999]]]);
  assert.deepEqual(choose([[0, 239], [240, 359], [600, 999]], [0, 999]), [[[0, 239], [240, 359], [600, 999]], [[360, 599]]]);
  assert.deepEqual(choose([[120, 479], [0, 239], [360, 479], [480, 599]], [0, 599]), [[[120, 479], [480, 599]], [[0, 119]]]);
  // The old end of a video that is longer now, one that starts between two key frames, and one outside.
  assert.deepEqual(choose([[840, 999], [100, 219], [1080, 1199]], [0, 1099]), [[], [[0, 1099]]]);
  // A part that starts at frame 60 has other key frames.
  assert.deepEqual(choose([[120, 239], [180, 299]], [60, 400]), [[[180, 299]], [[60, 179], [300, 400]]]);
});

const project = (scene: Partial<Entry>, more: (p: Project) => void = () => {}) => {
  const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: false }), a = p.track("a", "video");
  p.add(a, { path: "one.mp4", start: 0, frames: 100 });
  p.add(a, { path: "two.mp4", start: 100, frames: 100, ...scene });
  more(p);
  return p;
};
const ids = async (p: Project, ...spans: Span[]) => { const of = await pieceIds(engine!, renderCopy(parseXml(p.toXml()), dir, true), dir), out = []; for (const s of spans) out.push(await of(s)); return out; };

test("a piece is another one only when something in it is", { skip }, async () => {
  for (const f of ["one", "two", "logo"]) await writeFile(join(dir, `${f}.mp4`), f);
  const parts = [[0, 99], [50, 149], [100, 199]] as const, [a, b, c] = await ids(project({}), ...parts), same = [a, b, c];
  const changed = async (p: Project) => (await ids(p, ...parts)).map((x, i) => x !== same[i]);
  assert.ok(a && b && c && new Set(same).size === 3);
  assert.deepEqual(await changed(project({}, (p) => { p.gain = 3; p.add(p.track("music", "audio"), { path: "two.mp4", start: 10, frames: 500 }); })), [false, false, false]);
  assert.deepEqual(await changed(project({ filters: [volume(-3)] })), [false, false, false]);
  assert.deepEqual(await changed(project({ filters: [opacity(0.5)] })), [false, true, true]);
  assert.deepEqual(await changed(project({ frames: 90 })), [false, true, true]);
  assert.deepEqual(await changed(project({}, (p) => p.add(p.track("title", "video"), { path: "logo.mp4", start: 160, frames: 20 }))), [false, false, true]);
  await writeFile(join(dir, "two.mp4"), "another");
  assert.deepEqual(await changed(project({})), [false, true, true]);
  // What fonts or other files can change is never known to be the same.
  await writeFile(join(dir, "sign.svg"), "<svg/>");
  for (const scene of [{ filters: [custom("qtext", { argument: "Hello" })] }, { path: "sign.svg", image: true }, { path: "frames-%04d.png", image: true }, { path: "gone.mp4" }]) assert.deepEqual((await ids(project(scene), ...parts)).map((x) => x === undefined), [false, true, true]);
  // In a project from elsewhere: links, filters of an entry, and what isn't known, such as times that aren't frames.
  const [other] = [parts[2]], xml = project({}).toXml(), at = xml.lastIndexOf("</producer>"), entries = [...xml.matchAll(/<entry [^>]*producer="[^"]*"[^>]*\/>/g)], last = entries.at(-1)!;
  const from = async (x: string) => (await pieceIds(engine!, renderCopy(parseXml(x), dir, true), dir))(other);
  const link = (map: string) => from(`${xml.slice(0, at)}<link><property name="mlt_service">timeremap</property><property name="time_map">${map}</property></link>${xml.slice(at)}`);
  const entry = (inside: string, x = last[0]) => from(xml.slice(0, last.index) + x.replace("/>", `>${inside}</entry>`) + xml.slice(last.index + last[0].length)), bright = (n: number) => entry(`<filter><property name="mlt_service">brightness</property><property name="level">${n}</property></filter>`);
  const seen = [await from(xml), await link("0=0"), await link("0=1"), await bright(1), await bright(2)];
  assert.ok(seen.every(Boolean), String(seen));
  assert.equal(new Set(seen).size, 5);
  assert.deepEqual([await entry("<other/>"), await entry("", last[0].replace(/out="\d+"/, 'out="00:00:03.000"'))], [undefined, undefined]);
  // A clip that is made again under its name, with the same size: for a large file its time counts too.
  await writeFile(join(dir, "clip-0123456789abcdef.mov"), Buffer.alloc(4 << 20));
  const [big] = await ids(project({ path: "clip-0123456789abcdef.mov" }), [100, 199]);
  await utimes(join(dir, "clip-0123456789abcdef.mov"), 1, 1);
  assert.notEqual((await ids(project({ path: "clip-0123456789abcdef.mov" }), [100, 199]))[0], big);
});

test("a render makes the pieces that changed or are missing, and the file is the same as from a full render", { skip }, async () => {
  const gpu = await fakeGpu(engine!, join(dir, "gpu")), work = join(dir, "work"), md5: string[] = [];
  for (const [name, d] of [["back", 20], ["logo", 1]] as const) await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=320x192:r=30:d=${d},format=yuv420p10le`, "-c:v", "libsvtav1", "-preset", "12", join(dir, `${name}.mp4`)]);
  let n = 0, lines: string[] = [];
  const go = async (logoAt: number | undefined, settings: RenderSettings = {}, frames = 600) => {
    const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: false }), out = join(dir, `out${++n}.mp4`), mlt = join(dir, "x.mlt");
    p.add(p.track("back", "video"), { path: "back.mp4", start: 0, frames });
    if (logoAt !== undefined) p.add(p.track("logo", "video"), { path: "logo.mp4", start: logoAt, frames: 30 });
    await writeFile(mlt, p.toXml());
    lines = [];
    await render(gpu.engine, mlt, out, { jobs: 2, retries: 0, lufs: null, ...settings }, work, (l) => lines.push(l));
    if (!settings.frames) md5.push((await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", out, "-map", "0:v", "-f", "md5", "-"])).stdout.toString());
    assert.equal(await countFrames(engine!, out), settings.frames ? settings.frames[1] - settings.frames[0] + 1 : frames);
    return gpu.calls();
  };
  // Stopped after some pieces: the next one makes only the rest. The one beside it was stopped too, if it wasn't done.
  const all = ["0-119", "120-239", "240-359", "360-479", "480-599"];
  await gpu.fail(480, true);
  await assert.rejects(go(undefined), /piece 5 .*melt ended with 1/);
  assert.deepEqual(await gpu.calls(), all);
  await gpu.fail(480, false);
  assert.ok(["480-599", "360-479,480-599"].includes(String(await go(undefined))));
  assert.match(lines.join("\n"), /1[26] of 20 s are unchanged and used again/);
  assert.deepEqual(await go(undefined), []);
  assert.deepEqual(await go(250), ["240-359"]);
  assert.deepEqual(await go(250, { cq: 30 }), all);
  assert.deepEqual(await go(250, { reuse: false }), all);
  assert.deepEqual(await go(250, { frames: [240, 599] }), []);
  // The piece that no longer shows the logo is made again too.
  assert.deepEqual(await go(400), ["240-359", "360-479"]);
  assert.equal(new Set(md5).size, 1); // the fake melt draws the same picture for all of them
  // Five now, and three with the other quality, whose picture is still the same.
  assert.deepEqual([(await keptPieces(dir)).length, (await readdir(join(work, "pieces"))).filter((f) => f.endsWith(".mp4")).length], [8, 8]);
  // Damaged pieces are found when they are joined.
  for (const f of await readdir(join(work, "pieces"))) if (f.startsWith("0-119-")) await writeFile(join(work, "pieces", f), "broken");
  assert.deepEqual(await go(400), all);
  assert.match(lines.join("\n"), /may be damaged, so they are made again/);
  assert.equal(new Set(md5).size, 1);
  // Parts that start elsewhere have other key frames. The pieces they take the place of go.
  const kept = async () => (await readdir(join(work, "pieces"))).filter((f) => f.endsWith(".mp4")).length;
  const before = await kept();
  for (const first of [30, 60, 90]) assert.equal((await go(400, { frames: [first, first + 479] })).length, 4);
  assert.ok(await kept() <= before + 5, `${await kept()} pieces`);
});

test("when joining fails for good, pieces are made again only once", { skip }, async () => {
  const gpu = await fakeGpu(engine!, join(dir, "gpu2")), work = join(dir, "work2"), p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: false }), mlt = join(dir, "y.mlt");
  p.add(p.track("back", "video"), { path: "back.mp4", start: 0, frames: 360 });
  await writeFile(mlt, p.toXml());
  const go = (name: string) => render(gpu.engine, mlt, join(dir, name), { jobs: 2, retries: 0, lufs: null }, work, () => {});
  await go("y1.mp4");
  await gpu.calls();
  for (const f of await readdir(join(work, "pieces"))) if (f.startsWith("120-239-")) await rm(join(work, "pieces", f));
  await rm(join(work, "picture.mp4"), { recursive: true, force: true });
  await mkdir(join(work, "picture.mp4/x"), { recursive: true }); // a file can't be written there
  await assert.rejects(go("y2.mp4"), /joining the pieces/);
  assert.deepEqual((await gpu.calls()).sort(), ["0-119", "120-239", "240-359"]);
});

test("a project from someone else can't make a render delete other files", { skip }, async () => {
  const [work, home] = [join(dir, "work3"), join(dir, "home")], store = new PieceStore(work, "0".repeat(16), engine!, parseXml(project({}).toXml()), dir), files = ["letter.txt", "film.mp4", "folder"];
  await mkdir(join(home, "folder"), { recursive: true });
  await mkdir(work);
  for (const f of files.slice(0, 2)) await writeFile(join(home, f), "mine");
  await symlink("../home", join(work, "pieces"));
  await store.open();
  await store.tidy([]);
  assert.deepEqual([(await readdir(home)).sort(), (await lstat(join(work, "pieces"))).isSymbolicLink()], [files.toSorted(), false]);
  // Also not when the whole work folder is somewhere else: only what a render writes there goes.
  for (const f of [...files.slice(0, 2), "0000.mp4", "0001.attempt1.log", "list.txt"]) await writeFile(join(work, "pieces", f), "");
  await store.open();
  assert.deepEqual((await readdir(join(work, "pieces"))).sort(), ["film.mp4", "letter.txt"]);
});

test("the settings and the engine belong to a piece", { skip }, async () => {
  const keys = await Promise.all([encodeKey(engine!, ["cq=18"]), encodeKey(engine!, ["cq=18"]), encodeKey(engine!, ["cq=19"])]);
  assert.deepEqual([keys[0] === keys[1], keys[0] === keys[2]], [true, false]);
});
