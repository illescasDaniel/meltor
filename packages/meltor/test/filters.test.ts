/** What the filters write for MLT, and which arguments they don't take. */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as F from "../src/filters.ts";
import { type Entry, Project } from "../src/project.ts";
import { type Build, video } from "../src/video.ts";
import { elements, parseXml, properties } from "../src/xml.ts";

/** The filters of a clip of so many frames at 30 fps, as the project has them. */
function written(filters: readonly F.Filter[], frames = 30, hlg = false, more: Partial<Entry> = {}): Record<string, string>[] {
  const p = new Project({ width: 320, height: 180, fps: [30, 1], hlg });
  p.add(p.track("a", "video"), { path: "/a.mp4", start: 0, frames, filters, ...more });
  return elements(elements(parseXml(p.toXml()), "producer")[1]!, "filter").map(properties);
}
const value = (filter: F.Filter, name: string, frames = 30) => written([filter], frames)[0]![name];

test("a fade that is longer than its clip gets shorter, in and out alike", () => {
  const keys = (frames: number, ...seconds: [number, number?]) => value(F.fade(...seconds), "opacity", frames);
  assert.deepEqual([keys(30, 0.2), keys(30, 0.2, 0), keys(30, 0, 0.2), keys(30, 0)], ["0=0;6=1;23=1;29=0", "0=0;6=1", "0=1;23=1;29=0", "0=1"]);
  assert.deepEqual([keys(30, 1), keys(30, 1.2), keys(30, 0.6), keys(31, 0.5), keys(31, 2, 1)], ["0=0;15=1;29=0", "0=0;15=1;29=0", "0=0;15=1;29=0", "0=0;15=1;30=0", "0=0;20=1;30=0"]);
  assert.deepEqual([keys(10, 1, 0), keys(10, 0, 1)], ["0=0;9=1", "0=1;9=0"]);
  for (let n = 1; n < 40; n++) for (const [a, b] of [[1, 1], [0.3, 0.9], [5, 0.1], [0, 3], [3, 0]] as const) {
    const all = keys(n, a, b)!.split(";").map((k) => k.split("=").map(Number) as [number, number]);
    assert.ok(all.every(([f], i) => f >= 0 && f < n && (!i || f > all[i - 1]![0])) && all.some(([, v]) => v === 1), `${n} frames, ${a} and ${b}: ${JSON.stringify(all)}`);
  }
});

test("numbers have no exponent", () => {
  assert.equal(value(F.rect([5.55112e-17, -3e-7, 100, 1e6]), "rect"), "0 -0.0000003 100 1000000 1");
  assert.equal(value(F.rect([[0, [1e-16, 0, 9, 9]]]), "rect"), "0=0 0 9 9 1");
  assert.equal(value(F.opacity(1 - 0.9 - 0.1), "opacity"), "0");
  assert.equal(value(F.opacity([[0, 1 - 0.9 - 0.1], [1, 1]]), "opacity"), "0=0;30=1");
  assert.equal(value(F.custom("x", { a: 1e-9, b: "1e-9", c: -0.25 }), "a"), "0.000000001");
});

test("keyframes outside the clip: it shows its part of the movement", () => {
  assert.equal(value(F.opacity([[-1, 0], [1, 1]]), "opacity"), "0=0.5;30=1");
  assert.equal(value(F.opacity([[-1, 0.25, "hold"], [0.5, 1]]), "opacity"), "0|=0.25;15=1");
  assert.equal(value(F.opacity([[-2, 0], [-1, 1], [0, 0.5], [2, 0]]), "opacity"), "0=0.5;60=0");
  assert.equal(value(F.opacity([[-2, 0, "cubicIn"], [-1, 0.75]]), "opacity"), "0=0.75");
  assert.equal(value(F.rect([[-1, [0, 0, 100, 100]], [1, [100, 50, 200, 100]]]), "rect"), "0=50 25 150 100 1;30=100 50 200 100 1");
  assert.equal(value(F.volume([[-1, -60], [1, 0]]), "level"), "0=-30;30=0");
  // The later of two on one frame counts.
  assert.equal(value(F.opacity([[-1, 0], [0.5, 1], [0.5, 0]]), "opacity"), `0=0;15=0`);
  for (const easing of ["cubicIn", "smooth"] as const) assert.throws(() => written([F.opacity([[-1, 0, easing], [1, 1]])]), new RegExp(`a keyframe is before the start of the clip, and its movement goes on in the clip as "${easing}"`));
  assert.throws(() => written([F.opacity([[-1, 0], [0.5, 1, "smooth"], [1, 0]])]), /as "smooth"/);
});

test("the opacity of a rectangle is a filter of its own, which every version of MLT knows", () => {
  const all = written([F.rect([0, 0, 100, 50], { opacity: 0.5 }), F.saturation(1)]);
  assert.deepEqual(all.map((f) => [f["mlt_service"], f["rect"] ?? f["opacity"]]), [["movit.rect", "0 0 100 50 1"], ["movit.opacity", "0.5"], ["movit.saturation", undefined]]);
  assert.deepEqual(written([F.rect([[0, [0, 0, 9, 9]], [1, [0, 0, 99, 99]]], { opacity: 0.25 })]).map((f) => f["rect"] ?? f["opacity"]), ["0=0 0 9 9 1;30=0 0 99 99 1", "0.25"]);
  assert.equal(written([F.rect([0, 0, 100, 50], { opacity: 1 })]).length, 1);
});

test("the radius of rounded corners is in pixels", () => {
  // MLT's 1 is half of the shorter side.
  const radius = (r: F.Rect, pixels: number) => value(F.roundedCorners(r, pixels), "radius");
  assert.deepEqual([radius([0, 0, 320, 180], 45), radius([0, 0, 180, 320], 45), radius([0, 0, 320, 180], 90), radius([0, 0, 320, 180], 500), radius([0, 0, 320, 180], 0)], ["0.5000", "0.5000", "1.0000", "1.0000", "0.0000"]);
});

test("graphicsWhite is only for HLG", () => {
  assert.deepEqual([written([F.graphicsWhite()], 30, true).map((f) => f["gain_r"]), written([F.graphicsWhite()])], [["0.5870"], []]);
});

test("filters stop at arguments they don't take", () => {
  const any = F as unknown as Record<string, (...a: unknown[]) => F.Filter>, rect = /expected \[x, y, width, height\] in pixels/;
  for (const [name, args, error] of [
    ["rect", [[0, 0, 100]], rect], ["rect", [[0, 0, NaN, 10]], rect], ["rect", [[0, 0, 0, 10]], rect], ["rect", ["0 0 1 1"], rect], ["rect", [[[0, [0, 0, 9]]]], /rect at 0 s is \[0, 0, 9\]/], ["rect", [[]], rect], ["rect", [], rect],
    ["rect", [[0, 0, 9, 9], { opacty: 1 }], /rect: unknown option "opacty". Options: opacity, distort/], ["rect", [[0, 0, 9, 9], { opacity: 2 }], /rect: opacity is 2: expected 0 to 1/],
    ["opacity", [NaN], /opacity is NaN: expected 0 to 1/], ["opacity", [1.5], /expected 0 to 1/], ["opacity", [[[0, 0], [NaN, 1]]], /the time of a keyframe is NaN/], ["opacity", [[[0, 0], [1, "1"]]], /opacity at 1 s is "1"/], ["opacity", [[[0, 0], 1]], /a keyframe is 1: expected \[second, value\]/],
    ["fade", [-1], /fade: in is -1: expected 0 or more seconds/], ["fade", [1, "2"], /fade: out is "2"/], ["saturation", ["x"], /saturation is "x": expected a number/], ["liftGammaGain", [{ gain: [1, 2] }], /gain is \[1, 2\]: expected a number or \[r, g, b\]/], ["liftGammaGain", [{ gian: 1 }], /unknown option "gian"/],
    ["crop", [{ left: -5 }], /crop: left is -5: expected 0 or more pixels/], ["crop", [{ lft: 5 }], /unknown option "lft"/], ["crop", [], /crop: expected \{ left, right, top, bottom \}/], ["crop", [{ top: NaN }], /top is NaN/],
    ["roundedCorners", [[0, 0, 9, 9], -1], /the radius is -1/], ["roundedCorners", [[0, 0, 0, 0], 1], rect], ["roundedCorners", [[0, 0, 9, 9]], /the radius is undefined/], ["dropShadow", [{ radius: -1 }], /radius is -1/],
    ["dropShadow", [{ color: "black" }], /color is "black": expected #AARRGGBB or #RRGGBB/], ["dropShadow", [{ color: "#abc" }], /#AARRGGBB or #RRGGBB/], ["lut", [undefined], /lut: the path is undefined/], ["custom", ["x", { a: NaN }], /x: a is NaN/], ["custom", [""], /custom: the service is ""/],
  ] as const) assert.throws(() => any[name]!(...args), (e: Error) => e.name === "MeltorError" && error.test(e.message), `${name}(${JSON.stringify(args)})`);
  // What a calculation leaves over is fine, and so are the ends of the ranges.
  for (const f of [F.opacity(1.0000000001), F.dropShadow({ color: "#8C000000" }), F.dropShadow({ color: "#ffffff" }), F.rect([[0, [5, 5, 0, 0]], [1, [0, 0, 9, 9]]]), F.crop({}), F.fade(0)]) assert.ok(f.service);
});

test("add() stops at values it doesn't take, and names the clip and the option", async () => {
  for (const [options, error] of [
    [{ rect: [0, 0, 100] }, /track "a", clip 1: rect is \[0, 0, 100\]: expected \[x, y, width, height\]/], [{ rect: [0, 0, 100, NaN] }, /rect is/], [{ fade: { on: 1 } }, /clip 1: fade: unknown option "on". Options: in, out/], [{ fade: { in: -1 } }, /fade: in is -1/], [{ fade: "1" }, /fade is "1": expected 0 or more seconds, or \{ in, out \}/],
    [{ volume: "loud" }, /volume is "loud": expected a number of dB/], [{ filters: F.volume(1) }, /filters is an object: expected a list of filters/], [{ filters: [undefined] }, /expected a list of filters/], [{ hold: "yes" }, /hold is "yes": expected true or false/], [{ color: "hdr" }, /color is "hdr": expected "auto" or "as-is"/], [{ rekt: 1 }, /unknown option "rekt"/],
  ] as [object, RegExp][]) await assert.rejects(video({}, ((v) => { v.track("a").add("a.mp4", options); }) as Build).load(), error);
});
