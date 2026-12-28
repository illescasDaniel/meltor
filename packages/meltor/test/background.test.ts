/** Black below what is transparent, and nothing else changed: the copy of a project that melt draws. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blackBelow, fadesOf } from "../src/background.ts";
import { type Engine, findEngine } from "../src/engine.ts";
import * as F from "../src/filters.ts";
import { pqInOnePass } from "../src/pq.ts";
import { must } from "../src/process.ts";
import { type Entry, Project } from "../src/project.ts";
import { pictureArgs, renderCopy } from "../src/render.ts";
import { ffprobe, type Picture } from "../src/shadows.ts";
import { type Element, elements, formatXml, parseXml, properties } from "../src/xml.ts";
import { cannotDraw, fakeGpu } from "./fake-gpu.ts";

let engine: Engine | undefined, dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-background-")); });
after(() => rm(dir, { recursive: true, force: true }));

const HD: Picture = { width: 1920, height: 1080, pix_fmt: "yuv420p" }, FILES: Record<string, Picture> = { "/a.mp4": HD, "/glass.mov": { ...HD, pix_fmt: "rgba" }, "/tall.mp4": { ...HD, width: 1440 }, "/turned.mp4": { ...HD, side_data_list: [{ rotation: 90 }] }, "/small.mp4": { ...HD, width: 640, height: 360 } };
type On = Partial<Entry> & { path: string; start: number; frames: number };
const project = (hlg: boolean, ...tracks: On[][]): Element => {
  const p = new Project({ width: 640, height: 360, fps: [30, 1], hlg });
  tracks.forEach((all, i) => { const t = p.track(`v${i}`, "video"); for (const e of all) p.add(t, e); });
  return parseXml(p.toXml());
};
const info = (root: Element, hlg = false) => ({ frames: Number(elements(root, "tractor")[0]!.attrs["out"]) + 1, hlg, fps: 30, rate: "30/1" });
/** The background as text: B for black below something, - for empty, 0 for the frames with nothing on them. */
async function below(root: Element): Promise<string> {
  await blackBelow(root, {} as Engine, "/", "/", info(root), async (path) => FILES[path]);
  return elements(elements(root, "playlist").find((l) => l.attrs["id"] === "background")!).filter((e) => e.tag !== "property").map((e) => (e.tag === "blank" ? `-${e.attrs["length"]}` : `${e.attrs["producer"] === "black" ? "0" : "B"}${Number(e.attrs["out"]) - Number(e.attrs["in"]) + 1}`)).join(" ");
}
const a = (more: Partial<On> = {}): On => ({ path: "/a.mp4", start: 0, frames: 30, ...more });

test("a video of opaque clips that fill the frame gets no layer below", async () => {
  const root = project(false, [a(), a({ path: "/small.mp4", start: 30, filters: [F.saturation(1.2), F.volume(3)] })], [a({ path: "/glass.mov", start: 5, frames: 20 })]);
  assert.equal(await below(root), "-60");
  assert.equal(elements(root, "producer").filter((p) => p.attrs["id"] === "black-below").length, 0);
});

test("black only where something can be seen through", async () => {
  const at = async (...tracks: On[][]) => below(project(false, ...tracks));
  assert.equal(await at([a({ filters: [F.fade(0.2)] })]), "B6 -18 B6");
  assert.equal(await at([a({ filters: [F.opacity(0.5)] })]), "B30");
  assert.equal(await at([a({ from: 100, filters: [F.opacity([[0, 1, "hold"], [0.5, 0.5], [0.7, 1]])] })]), "-15 B6 -9");
  assert.equal(await at([a({ filters: [F.rect([[0, [0, 0, 640, 360]], [1, [9, 9, 64, 36]]])] })]), "B30");
  assert.equal(await at([a({ filters: [F.rect([0, 0, 640, 360])] }), a({ start: 40, filters: [F.rect([0, 0, 320, 180])] })]), "-30 010 B30");
  assert.equal(await at([a({ path: "/glass.mov" })], [a({ start: 10, frames: 5 })]), "B10 -5 B15");
  // A higher track over a gap, and one with an opaque clip over a fade.
  assert.equal(await at([a({ frames: 10 }), a({ start: 20, frames: 10 })], [a({ path: "/glass.mov" })]), "-10 B10 -10");
  assert.equal(await at([a({ filters: [F.fade(0.5)] })], [a()]), "-30");
  for (const path of ["/tall.mp4", "/turned.mp4", "/unknown.mp4"]) assert.equal(await at([a({ path })]), "B30", path);
  assert.equal(await at([a({ path: "/tall.mp4", filters: [F.rect([0, 0, 640, 360], { distort: true })] })]), "-30");
  for (const f of [F.crop({ left: 10 }), F.roundedCorners([0, 0, 640, 360], 9), F.custom("movit.blur")]) assert.equal(await at([a({ filters: [f] })]), "B30", f.service);
});

test("every layer goes onto the background, and a project with other joins stays as it is", async () => {
  const root = project(false, [a({ filters: [F.fade(0.2)] })], [a()]), overlays = (r: Element) => elements(elements(r, "tractor")[0]!, "transition").map(properties).filter((t) => t["mlt_service"] !== "mix").map((t) => [t["a_track"], t["b_track"], t["disable"]]);
  assert.deepEqual(overlays(root), [["0", "1", "1"], ["1", "2", "0"]]);
  await below(root);
  assert.deepEqual(overlays(root), [["0", "1", "0"], ["0", "2", "0"]]);
  const other = project(false, [a({ filters: [F.fade(0.2)] })], [a()]), t = elements(elements(other, "tractor")[0]!, "transition").at(-1)!, blend = elements(t, "property").find((p) => p.attrs["name"] === "mlt_service")!;
  blend.children = ["frei0r.cairoblend"];
  const before = formatXml(other);
  await below(other);
  assert.equal(formatXml(other), before);
});

test("the black clip of an HLG video is the same file every time, so finished pieces are used again", { skip: engine ? false : "the engine is not installed (meltor setup)" }, async () => {
  const made: string[] = [];
  for (const n of ["one", "two"]) {
    const root = project(true, [a({ filters: [F.fade(0.2)] })]), work = join(dir, n);
    await mkdir(work);
    await blackBelow(root, engine!, "/", work, info(root, true), async (path) => FILES[path]);
    made.push((await readFile(join(work, "black.mkv"))).toString("base64"));
  }
  assert.equal(made[0], made[1]);
});

test("where clips fade from or to nothing", () => {
  const root = project(false, [a({ filters: [F.fade(0.2)] }), a({ start: 40, from: 7, filters: [F.fade(0, 0.1)] }), a({ start: 80, filters: [F.opacity([[0, 0.5], [1, 1]])] })]);
  assert.deepEqual(fadesOf(root), [[0, 6], [23, 29], [66, 69]]);
});

test("drawn: fades, opacity and transparency are black below, opaque frames are the same as without it", { skip: cannotDraw(engine) }, async () => {
  const gpu = await fakeGpu(engine!, join(dir, "gpu"), true), W = 320, H = 192;
  for (const [hlg, tags] of [[false, ["bt709", "bt709", "bt709"]], [true, ["bt2020", "arib-std-b67", "bt2020nc"]]] as const) {
    const file = join(dir, `grey-${hlg}.mkv`), glass = join(dir, `glass-${hlg}.mov`), work = join(dir, `work-${hlg}`);
    await mkdir(work);
    await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=gray:s=${W}x${H}:r=30:d=1,format=yuv420p10le,lutyuv=y=600:u=480:v=540,setparams=range=tv:color_primaries=${tags[0]}:color_trc=${tags[1]}:colorspace=${tags[2]}`, "-c:v", "ffv1", file]);
    await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=white:s=${W}x${H}:r=30:d=1,format=rgba,colorchannelmixer=aa=0.5`, "-c:v", "png", "-color_primaries", "bt709", "-color_trc", tags[1], "-colorspace", "rgb", glass]);
    const p = new Project({ width: W, height: H, fps: [30, 1], hlg }), low = p.track("low", "video"), high = p.track("high", "video");
    p.add(low, { path: file, start: 0, frames: 10, filters: [F.fade(0.1)] }); // 0-9
    p.add(low, { path: file, start: 10, frames: 5, filters: [F.opacity(0.5)] });
    p.add(low, { path: glass, start: 15, frames: 5 });
    p.add(high, { path: glass, start: 20, frames: 5 }); // over a gap
    p.add(low, { path: file, start: 28, frames: 5, filters: [F.rect([0, 0, W, H], { opacity: 0.5 })] });
    const frames = async (background: boolean): Promise<Uint16Array[]> => {
      const copy = renderCopy(parseXml(p.toXml()), dir, true), mlt = join(work, `${background}.mlt`), out = mlt.replace(".mlt", ".mp4");
      if (background) await blackBelow(copy, engine!, dir, work, { ...info(copy), hlg }, ffprobe(engine!));
      assert.equal(pqInOnePass(copy), undefined);
      await writeFile(mlt, formatXml(copy));
      await must("melt", gpu.engine.melt, pictureArgs(mlt, out, { vcodec: "av1_nvenc", cq: 18 }, hlg));
      const raw = (await must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-i", out, "-pix_fmt", "yuv420p10le", "-f", "rawvideo", "-"])).stdout as Buffer, all = new Uint16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), size = W * H * 1.5;
      return Array.from({ length: all.length / size }, (_, i) => all.subarray(i * size, (i + 1) * size));
    };
    const [without, now] = [await frames(false), await frames(true)], y = now.map((f) => f[W * (H / 2) + W / 2]!), chroma = now.map((f) => f[W * H + 40]!);
    const about = (frame: number, least: number, most: number) => assert.ok(y[frame]! >= least && y[frame]! <= most, `${hlg ? "HLG" : "SDR"}, frame ${frame}: ${y.join(" ")}`);
    assert.equal(now.length, 33);
    assert.ok(Math.abs(y[0]! - 64) <= 1 && Math.abs(chroma[0]! - 512) <= 1, `${y[0]} ${chroma[0]}`);
    assert.ok(y[0]! < y[1]! && y[1]! < y[2]! && y[2]! < y[3]! && y[6]! > y[7]! && y[8]! > y[9]!, y.join(" "));
    for (const k of [3, 4, 5, 6]) assert.deepEqual(now[k], without[k], `frame ${k}`);
    for (const k of [10, 28]) about(k, 350, 560); // 600 before
    for (const k of [15, 20]) about(k, 450, 890); // 940 before
    assert.deepEqual(now[15], now[20]);
    assert.deepEqual(now[10], now[28]);
    about(26, 64, 65);
  }
});
