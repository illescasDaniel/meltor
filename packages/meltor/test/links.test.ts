/** Names that mean something else to melt: %, ?, = and #. The sound and a picture go through the real melt, which needs no graphics card for them. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type Engine, findEngine } from "../src/engine.ts";
import { lut } from "../src/filters.ts";
import { plain, withLinks } from "../src/links.ts";
import { input, probe } from "../src/media.ts";
import { startMelt } from "../src/melt.ts";
import { must } from "../src/process.ts";
import { Project } from "../src/project.ts";
import { sheets } from "../src/sheet.ts";
import { measureSound } from "../src/sound.ts";
import { drawSvg } from "../src/svg-text.ts";
import { elements, formatXml, parseXml, properties } from "../src/xml.ts";

let engine: Engine | undefined, top = "", dir = "";
try { engine = findEngine(); } catch { /* the tests that need it are skipped */ }
const skip = engine ? false : "the engine is not installed (meltor setup)", ffmpeg = (...args: string[]) => must("ffmpeg", engine!.ffmpeg, ["-v", "error", "-y", ...args]);
before(async () => { top = await mkdtemp(join(tmpdir(), "meltor-links-")); dir = join(top, "50% done, a=b?#%d"); await mkdir(dir); });
after(() => rm(top, { recursive: true, force: true }));

test("a plain name", () => assert.equal(plain("100% a=b?#c:%d é"), "100- a-b--c--d é"));

test("the copy for melt has links where a path needs one, and the project keeps its paths", async () => {
  const p = new Project({ width: 320, height: 180, fps: [30, 1], hlg: false }), t = p.track("a", "video"), good = join(top, "good.mp4"), work = join(dir, "work");
  for (const f of [good, join(dir, "a%d.png"), join(dir, "b.mp4"), join(top, "c=?.mp4"), join(top, "t%.cube")]) await writeFile(f, "");
  const at = (path: string, start: number, more: object = {}) => p.add(t, { path, start, frames: 10, ...more });
  at(good, 0); at(join(dir, "a%d.png"), 10, { image: true }); at(join(dir, "b.mp4"), 20); at(join(top, "c=?.mp4"), 30, { speed: 2, filters: [lut(join(top, "t%.cube"))] }); at(join(dir, "frame%04d.png"), 40, { image: true });
  const root = parseXml(p.toXml()), before = formatXml(root), copy = await withLinks(root, dir, work, "links");
  assert.equal(formatXml(root), before);
  const all = elements(copy, "producer").slice(1).map(properties), to = async (path: string) => { const [, link, rest = ""] = /^\/proc\/self\/cwd\/(links\/[\w.]+)(\/.*)?$/.exec(path)!; return (await readlink(join(work, link!))) + rest; };
  assert.equal(all[0]!["resource"], good);
  for (const [i, path] of [[1, "a%d.png"], [2, "b.mp4"], [4, "frame%04d.png"]] as const) assert.equal(await to(all[i]!["resource"]!), join(dir, path));
  assert.match(all[1]!["resource"]!, /^[^%?=#]+\.png$/);
  assert.match(all[2]!["resource"]!, /^[^%?=#]+\/b\.mp4$/); // only its folder needs one
  assert.match(all[4]!["resource"]!, /^[^%?=#]+\/frame%04d\.png$/); // numbered pictures stay numbered
  assert.ok(all[3]!["resource"]!.startsWith("2:/proc/self/cwd/links/"));
  assert.equal(await to(all[3]!["warp_resource"]!), join(top, "c=?.mp4"));
  assert.equal(await to(properties(elements(elements(copy, "producer")[4]!, "filter")[0]!)["av.file"]!), join(top, "t%.cube"));
});

test("the sound of a video with such a name, in such a folder and from such files", { skip }, async () => {
  const p = new Project({ width: 320, height: 180, fps: [30, 1], hlg: false }), t = p.track("a", "audio"), mlt = join(dir, "100% a=b?#%d.mlt"), wav = join(dir, "s%d?.wav");
  await ffmpeg("-f", "lavfi", "-i", "sine=d=1", wav);
  p.add(t, { path: wav, start: 0, frames: 15 });
  p.add(t, { path: wav, start: 15, frames: 15, speed: 0.5 });
  await writeFile(mlt, p.toXml());
  const { lufs, peak } = await measureSound(engine!, mlt, {}, join(dir, "work ?%d"));
  assert.ok(lufs > -40 && peak > -30, `${lufs} LUFS, ${peak} dBFS`);
});

test("%d in the name of an image is not a number to fill in", { skip }, async () => {
  const image = join(top, "x%d.png"), draw = async (path: string, colour: string) => ffmpeg("-f", "lavfi", "-i", `color=${colour}:s=64x64`, "-frames:v", "1", "-update", "1", path);
  await draw(image, "red"); for (const n of [0, 1, 2]) await draw(join(top, `x${n}.png`), "blue");
  const first = async (...args: string[]) => [...(await ffmpeg(...args, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")).stdout.subarray(0, 3)];
  const red = ([r, g, b]: number[]) => assert.ok(r! > 200 && g! < 60 && b! < 60, `${r} ${g} ${b}`);
  assert.equal((await probe(engine!, image)).video!.width, 64);
  red(await first(...input(image)));
  const [sheet] = await sheets(engine!, [{ file: image, label: "x" }], top, () => join(top, "sheet.png"), false);
  red(await first("-i", sheet!, "-vf", "crop=4:4:40:40"));
  // As melt reads it in an SDR video, but without the filters, which need a graphics card.
  const p = new Project({ width: 64, height: 64, fps: [30, 1], hlg: false }), work = join(dir, "draw");
  await mkdir(work);
  p.add(p.track("a", "video"), { path: image, start: 0, frames: 3, image: true });
  const path = properties(elements(await withLinks(parseXml(p.toXml()), dir, work, "links"), "producer")[1]!)["resource"]!;
  const log = await open(join(work, "log"), "w");
  try {
    const melt = startMelt(engine!, [`qimage:${path}`, "out=0", "-consumer", `avformat:${join(work, "x.png")}`, "f=image2", "update=1", "vcodec=png", "pix_fmt=rgba", "mlt_image_format=rgba", "an=1", "real_time=-1"], { log: log.fd, cwd: work, decoderThreads: 1, offscreen: true });
    await new Promise((done) => { melt.on("close", done); });
  } finally { await log.close(); }
  red(await first("-i", join(work, "x.png"), "-vf", "crop=4:4").catch(async (e) => { throw new Error(`${e}: ${await readFile(join(work, "log"), "latin1")}`); }));
});

test("an SVG file with such a name is drawn", { skip }, async () => {
  const svg = join(dir, "card%d=?.svg"), work = join(dir, "svg%d");
  await mkdir(work);
  await writeFile(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><rect width="64" height="32" fill="#00ff00"/></svg>`);
  const { png, width, height } = await drawSvg(engine!, svg, work, assert.fail);
  assert.deepEqual([width, height, [...(await ffmpeg(...input(png), "-pix_fmt", "rgb24", "-f", "rawvideo", "-")).stdout.subarray(0, 3)]], [64, 32, [0, 255, 0]]);
});
