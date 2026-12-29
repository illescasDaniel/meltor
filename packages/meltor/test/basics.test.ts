import assert from "node:assert/strict";
import { test } from "node:test";
import * as f from "../src/filters.ts";
import { hasBlock } from "../src/media.ts";
import { rate, roundEven, short, toFrames, toSeconds } from "../src/time.ts";
import { elements, formatXml, parseXml, properties, setProperty, textOf, walk } from "../src/xml.ts";
import { isSoftware } from "../src/browser/browser.ts";

test("frame rates are exact fractions", () => {
  assert.deepEqual(rate(59.94), [60000, 1001]);
  assert.deepEqual(rate(25), [25, 1]);
  assert.throws(() => rate(59.9), /59\.94/);
  // What v.fps gives, and what people write.
  for (const [n, d] of [[24000, 1001], [30000, 1001], [60000, 1001], [120000, 1001]] as const) assert.deepEqual(rate(n / d), [n, d]);
  assert.deepEqual([rate(23.98), rate([60000, 1001]), rate(23.97602)], [[24000, 1001], [60000, 1001], [24000, 1001]]);
  for (const wrong of [[59.94, 1], [30, 0], [30], ["30", "1"], "30"]) assert.throws(() => rate(wrong as unknown as number), /expected two whole numbers above 0/);
  assert.equal(toFrames(10, [60000, 1001]), 599);
  assert.equal(toFrames(toSeconds(12345, [60000, 1001]), [60000, 1001]), 12345);
});

test("halves round to the even number", () => {
  assert.deepEqual([0.5, 1.5, 2.5, 2.4, 2.6].map(roundEven), [0, 2, 2, 2, 3]);
  assert.equal(short(0.1 + 0.2), "0.3");
  // 0.1 + 0.2 is a little more than 0.3, but the same frame.
  assert.deepEqual([0.3, 0.1 + 0.2, 0.1, 0.7 - 0.6].map((s) => toFrames(s, [25, 1])), [8, 8, 2, 2]);
});

test("XML survives a round trip", () => {
  const e = parseXml(`<?xml version="1.0"?><!DOCTYPE mlt [<!ENTITY x "y">]><a t="1 &amp; &quot;2&quot;"><!-- no --><b>x &lt; y</b><c/><![CDATA[<raw>]]></a>`);
  assert.equal(e.attrs["t"], '1 & "2"');
  assert.deepEqual([...walk(e)].map((x) => x.tag), ["a", "b", "c"]);
  assert.equal(textOf(e.children[0] as typeof e), "x < y");
  const plain = parseXml("<a><b q='1'>é &amp; ñ</b></a>");
  assert.deepEqual(elements(parseXml(formatXml(plain))), elements(plain));
  assert.throws(() => parseXml("<a>\n<b></a>", "x.mlt"), /x\.mlt, line 2: <\/a> closes <b>/);
  assert.throws(() => parseXml("<a>"), /never closed/);
});

test("MLT properties can be read and replaced", () => {
  const e = parseXml('<filter><property name="a">1</property></filter>');
  setProperty(e, "a", "2");
  setProperty(e, "b", "3");
  assert.deepEqual(properties(e), { b: "3", a: "2" });
});

test("filters turn seconds into frames", () => {
  const clip = { frames: 120, toFrames: (s: number) => s * 60 };
  const props = (x: f.Filter) => (typeof x.props === "function" ? x.props(clip) : x.props);
  assert.equal(props(f.rect([[0, [0, 0, 10, 20]], [1, [5, 0, 10, 20]]]))["rect"], "0=0 0 10 20 1;60=5 0 10 20 1");
  assert.equal(props(f.rect([1, 2, 3, 4]))["rect"], "1 2 3 4 1");
  assert.equal(props(f.fade(0.5, 0.25))["opacity"], "0=0;30=1;104=1;119=0");
  assert.equal(props(f.fade(0, 0.5))["opacity"], "0=1;89=1;119=0");
  assert.equal(props(f.volume(-6))["level"], "-6");
  assert.equal(props(f.liftGammaGain({ gain: [1, 2, 3] }))["gain_g"], "2.0000");
  // The easing belongs to the keyframe it starts from, as in MLT's mlt_animation.c.
  assert.equal(props(f.opacity([[0, 0, "sineIn"], [0.5, 1, "hold"], [1, 0, "linear"], [1.5, 1, "bounceInOut"], [2, 0]]))["opacity"], "0a=0;30|=1;60=0;90D=1;120=0");
  assert.equal(props(f.rect([[0, [0, 0, 10, 20], "cubicOut"], [1, [5, 0, 10, 20]]]))["rect"], "0h=0 0 10 20 1;60=5 0 10 20 1");
  for (const wrong of [NaN, "-6", [], [[0, "a"]], [0, 1], null]) assert.throws(() => f.volume(wrong as unknown as number), /volume is .*: expected a number of dB, or keyframes/);
  for (const wrong of [NaN, "x", 2, -1]) assert.throws(() => f.denoise(wrong as number), /denoise is .*: expected 0 to 1/);
  assert.throws(() => props(f.volume([[0, 0, "easeIn" as f.Easing], [1, 1]])), /unknown easing "easeIn" of the keyframe at 0 s.*cubicOut/);
});

test("a black block is found, thin black lines are not", () => {
  const picture = () => new Uint8Array(480 * 270).fill(90);
  const fill = (p: Uint8Array, x: number, y: number, w: number, h: number) => { for (let j = y; j < y + h; j++) p.fill(0, j * 480 + x, j * 480 + x + w); return p; };
  assert.equal(hasBlock(picture()), false);
  assert.equal(hasBlock(fill(picture(), 100, 50, 12, 12)), true);
  assert.equal(hasBlock(fill(picture(), 468, 258, 12, 12)), true);
  assert.equal(hasBlock(fill(picture(), 0, 100, 480, 11)), false);
});

test("software drawing is recognised", () => {
  assert.ok(isSoftware("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)"));
  assert.ok(isSoftware("none"));
  assert.ok(!isSoftware("ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4070/PCIe/SSE2, OpenGL ES 3.2)"));
});
