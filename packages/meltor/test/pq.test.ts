/** HDR10 in one render: which projects can, and the folder melt is started from. The colours are checked on the graphics card, before every HDR10 render. */
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Engine } from "../src/engine.ts";
import * as f from "../src/filters.ts";
import { pqEngine, pqInOnePass } from "../src/pq.ts";
import { Project } from "../src/project.ts";
import { element, type Element, elements, parseXml, properties, property } from "../src/xml.ts";

const box = [10, 10, 100, 100] as const, round = [f.rect(box), f.roundedCorners(box, 9), f.dropShadow()];
const copy = (...layers: f.Filter[][]): Element => {
  const p = new Project({ width: 1920, height: 1080, fps: [60, 1], hlg: true });
  layers.forEach((filters, i) => p.add(p.track(`t${i}`, "video"), { path: `/${i}.mp4`, start: 0, frames: 9, filters }));
  return parseXml(p.toXml());
};
const services = (root: Element) => elements(root, "producer").slice(1).map((p) => elements(p, "filter").map((x) => properties(x)["mlt_service"]));

test("a layer that ends on the CPU goes back to movit, the others stay as they are", () => {
  const root = copy([f.saturation(1.1)], round, [], [...round, f.fade(0.1), f.volume(3)]);
  assert.equal(pqInOnePass(root), undefined);
  assert.deepEqual(services(root), [["movit.saturation"], ["movit.rect", "qtcrop", "dropshadow", "movit.flip", "movit.flip"], [], ["movit.rect", "qtcrop", "dropshadow", "movit.opacity", "volume"]]);
  const voice = new Project({ width: 1920, height: 1080, fps: [30, 1], hlg: true });
  voice.voice("me", [{ path: "/me.wav", start: 0, end: 60, from: 9 }]);
  assert.match(voice.toXml(), /avfilter\.compensationdelay/);
  assert.equal(pqInOnePass(parseXml(voice.toXml())), undefined);
  const off = copy(round), last = elements(elements(off, "producer")[1]!, "filter").at(-1)!;
  last.children.push(property("disable", "1"));
  assert.equal(pqInOnePass(off), undefined);
  assert.deepEqual(services(off), [["movit.rect", "qtcrop", "movit.flip", "movit.flip", "dropshadow"]]);
});

test("what may skip the conversion, or go through it twice, is made in two steps", () => {
  const before = copy(round, [f.custom("avfilter.hue")]), text = JSON.stringify(before);
  assert.equal(pqInOnePass(before), "the filter avfilter.hue");
  assert.equal(JSON.stringify(before), text);
  const add = (to: "tractor" | "playlist", child: Element) => { const root = copy([]); elements(root, to).at(-1)!.children.push(child); return pqInOnePass(root); };
  assert.equal(add("tractor", element("transition", {}, [property("mlt_service", "luma")])), "the transition luma");
  assert.equal(add("tractor", element("filter", {}, [property("mlt_service", "qtcrop")])), "the filter qtcrop");
  assert.equal(add("playlist", element("link", {}, [property("mlt_service", "timeremap")])), "a link");
  assert.equal(add("tractor", element("filter", {}, [property("mlt_service", "volume")])), undefined);
});

test("melt starts from a folder like the engine's, with another shader", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "meltor-pq-test-")), from = join(dir, "engine"), to = join(dir, "work/pq");
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const d of ["bin", "lib", "share/mlt-7", "share/movit"]) await mkdir(join(from, d), { recursive: true });
  for (const x of ["bin/melt", "bin/ffmpeg", "VERSION", "share/movit/blur.frag"]) await writeFile(join(from, x), x);
  await assert.rejects(pqEngine(new Engine(from), to), /has no ycbcr_conversion_effect\.frag/);
  await writeFile(join(from, "share/movit/ycbcr_conversion_effect.frag"), "movit's");
  await mkdir(join(dir, "work"));
  for (let again = 0; again < 2; again++) {
    const pq = await pqEngine(new Engine(from), to);
    assert.equal(pq.dir, to);
    assert.deepEqual((await readdir(to)).sort(), ["VERSION", "bin", "lib", "share"]);
    assert.ok((await lstat(pq.melt)).isFile()); // melt finds its files from where it really is
    assert.ok((await lstat(pq.ffmpeg)).isSymbolicLink());
    assert.match(await readFile(join(to, "share/movit/ycbcr_conversion_effect.frag"), "utf8"), /HLG to PQ/);
  }
  assert.equal(await readFile(join(from, "share/movit/ycbcr_conversion_effect.frag"), "utf8"), "movit's");
  assert.deepEqual((await readdir(from)).sort(), ["VERSION", "bin", "lib", "share"]);
});
