import assert from "node:assert/strict";
import { test } from "node:test";
import type { Engine } from "../src/engine.ts";
import * as F from "../src/filters.ts";
import { Project } from "../src/project.ts";
import { type Picture, shadowsToGpu } from "../src/shadows.ts";
import { parseXml, properties, walk } from "../src/xml.ts";

const UHD: Picture = { width: 3840, height: 2160, pix_fmt: "yuv420p10le", sample_aspect_ratio: "1:1" }, RECT = [1200, 120, 2520, 1418] as const;
const card = (r: F.Rect = RECT, before: F.Filter[] = [], after: F.Filter[] = []) => [...before, F.rect(r), F.roundedCorners(r, 24), F.dropShadow(), ...after];

async function convert(filters: F.Filter[], info: Picture | undefined = UHD) {
  const p = new Project({ width: 3840, height: 2160, fps: [60, 1], hlg: true });
  p.add(p.track("v", "video"), { path: "/a.mov", start: 0, frames: 60, filters });
  const root = parseXml(p.toXml()), log: string[] = [], n = await shadowsToGpu(root, {} as Engine, (l) => log.push(l), async () => info);
  const all = [...walk(root)].filter((e) => e.tag === "filter").map(properties);
  return { n, services: all.map((f) => f["mlt_service"]), all, log: log.join("\n") };
}

test("rounded corners and shadow become one GPU filter", async () => {
  const { n, services, all, log } = await convert(card(RECT, [], [F.opacity(0.5)]));
  assert.deepEqual([n, services], [1, ["movit.rect", "movit.rounded_shadow", "movit.opacity"]]);
  const { in: _, out: __, ...f } = all[1]!;
  assert.deepEqual(f, { rect: "1200 120 2520 1418 1", radius: "0.0169", shadow_color: "#8c000000", shadow_radius: "45", shadow_x: "0", shadow_y: "24", mlt_service: "movit.rounded_shadow" });
  assert.match(log, /on the GPU: 1 layer$/);
  assert.equal((await convert(card([120, 1320, 960, 720], [F.crop({ left: 480, right: 480 }), F.liftGammaGain({ gain: 1.1 }), F.saturation(1.2)]))).n, 1);
});

test("layers the GPU filter would draw differently stay as they are", async () => {
  const [rect, corners, shadow] = card() as [F.Filter, F.Filter, F.Filter];
  for (const [why, filters, info] of [
    ["transparency", card(), { ...UHD, pix_fmt: "yuva444p10le" }], ["transparency", card(), { ...UHD, pix_fmt: "gbrap" }], ["transparency", card(), { ...UHD, pix_fmt: "pal8" }],
    ["transparency", card(), { ...UHD, tags: { alpha_mode: "1" } }], ["rotated", card(), { ...UHD, side_data_list: [{ rotation: -90 }] }], ["doesn't fill", card(), { ...UHD, width: 2880 }],
    ["another filter", card(RECT, [F.opacity(0.5)]), UHD], ["no movit.rect", [corners, shadow], UHD], ["no movit.rect", [F.rect([0, 0, 3840, 2160]), corners, shadow], UHD],
    ["translucent", [rect, F.custom("qtcrop", { rect: "1200 120 2520 1418 0.5" }), shadow], UHD], ["animated", [rect, F.custom("qtcrop", { rect: "0=0 0 9 9 1;9=1 1 9 9 1" }), shadow], UHD],
    ["circle", [rect, F.custom("qtcrop", { rect: "1200 120 2520 1418 1", circle: "1" }), shadow], UHD],
  ] as [string, F.Filter[], Picture][]) {
    const r = await convert(filters, info);
    assert.deepEqual([r.n, r.services], [0, filters.map((f) => f.service)], why);
    assert.match(r.log, new RegExp(why));
  }
});
