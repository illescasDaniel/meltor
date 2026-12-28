/** Finished pieces of the picture are used again, but only where nothing changed. */
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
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
import { canDraw, fakeGpu } from "./fake-gpu.ts";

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
  // A part of the video uses the same pieces as all of it.
  assert.deepEqual(choose([[0, 119], [120, 239], [60, 239], [180, 299]], [60, 400]), [[[60, 239]], [[240, 400]]]);
  assert.deepEqual(choose([[0, 119], [120, 239], [240, 479]], [60, 400]), [[[120, 239]], [[60, 119], [240, 400]]]);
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
  // The bottom layer counts only when it isn't black.
  const bottom = async (colour: string, out: string) => { const x = project({}).toXml().replace(/(<producer id="black"[^>]*out=")\d+("[^]*?name="resource">)[^<]*/, (_, a, b) => `${a}${out}${b}${colour}`); return (await pieceIds(engine!, renderCopy(parseXml(x), dir, true), dir))(parts[1]); };
  const black = await bottom("0", "199");
  assert.deepEqual([await bottom("0", "999") === black, await bottom("red", "199") === black], [true, false]);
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
  assert.deepEqual([(await keptPieces(work)).length, (await readdir(join(work, "pieces"))).filter((f) => f.endsWith(".mp4")).length], [8, 8]);
  // Damaged pieces are found when they are joined.
  for (const f of await readdir(join(work, "pieces"))) if (f.startsWith("0-119-")) await writeFile(join(work, "pieces", f), "broken");
  assert.deepEqual(await go(400), all);
  assert.match(lines.join("\n"), /may be damaged, so they are made again/);
  assert.equal(new Set(md5).size, 1);
  // Parts of the video use its pieces, and leave them where they are.
  const kept = async () => (await readdir(join(work, "pieces"))).filter((f) => f.endsWith(".mp4")).length, before = await kept();
  for (const first of [30, 60]) assert.deepEqual(await go(400, { frames: [first, first + 479] }), [`${first}-119`, `480-${first + 479}`]);
  assert.equal(await kept(), before + 3); // 480-509 is in 480-539
  assert.deepEqual(await go(400), []);
  // Saved by Shotcut, with times in seconds, it is still the same project.
  const saved = join(dir, "saved.mlt"), text = await readFile(join(dir, "x.mlt"), "utf8"), clock = (n: string) => `00:00:${(Number(n) / 30).toFixed(3).padStart(6, "0")}`;
  await writeFile(saved, text.replace(/ (in|out|length)="(\d+)"/g, (_, k, n) => ` ${k}="${clock(n)}"`).replace(/(name="length">)(\d+)/g, (_, k, n) => k + clock(n)));
  await render(gpu.engine, saved, join(dir, "saved.mp4"), { jobs: 2, retries: 0, lufs: null }, work, () => {});
  assert.deepEqual([await gpu.calls(), await countFrames(engine!, join(dir, "saved.mp4"))], [[], 600]);
});

test("a picture with pieces from earlier renders is bit-identical to a new one", { skip: skip || (canDraw() ? false : "xvfb-run is not installed") }, async () => {
  const gpu = await fakeGpu(engine!, join(dir, "gpu3"), true), work = join(dir, "work4"), mlt = join(dir, "z.mlt");
  let n = 0;
  for (const [name, source] of [["scene", "testsrc2=s=320x192:r=30:d=14"], ["title", "color=orange:s=320x192:r=30:d=2"]] as const) await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", `${source},format=yuv420p10le`, "-c:v", "libsvtav1", "-preset", "12", join(dir, `${name}.mp4`)]);
  const go = async (titleAt: number, length: number, settings: RenderSettings = {}) => {
    const p = new Project({ width: 320, height: 192, fps: [30, 1], hlg: false }), out = join(dir, `z${++n}.mp4`);
    p.add(p.track("scene", "video"), { path: "scene.mp4", start: 0, frames: length, filters: [opacity([[0, 0], [length / 30 - 0.1, 1]])] });
    p.add(p.track("title", "video"), { path: "title.mp4", start: titleAt, frames: 30, filters: [opacity(0.5)] });
    await writeFile(mlt, p.toXml());
    await render(gpu.engine, mlt, out, { jobs: 2, retries: 0, lufs: null, ...settings }, work, () => {});
    return { calls: await gpu.calls(), frames: (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", out, "-map", "0:v", "-f", "framemd5", "-"])).stdout.toString().split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(",").at(-1)!.trim()) };
  };
  const old = await go(130, 370), moved = await go(260, 370), again = await go(260, 370, { reuse: false }), part = await go(260, 370, { frames: [100, 365] });
  assert.deepEqual([moved.calls, again.calls], [["120-239", "240-369"], ["0-119", "120-239", "240-369"]]);
  assert.deepEqual(moved.frames, again.frames);
  assert.deepEqual(old.frames.flatMap((f, i) => (f === moved.frames[i] ? [] : [i])), [...Array(30).keys()].flatMap((i) => [130 + i]).concat([...Array(30).keys()].map((i) => 260 + i)));
  assert.deepEqual(part.frames, moved.frames.slice(100, 366));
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
