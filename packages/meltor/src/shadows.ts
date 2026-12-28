/**
 * Rounded corners and shadows on the GPU: in the copy of the project that is rendered, a `qtcrop` + `dropshadow` pair
 * becomes one `movit.rounded_shadow`, a filter melty adds. The pair runs on the CPU, so a 4K layer would leave the
 * graphics card and come back for every frame.
 *
 * The GPU filter draws the shadow of the rounded rectangle, not of the layer. So a pair is replaced only when both are the
 * same: an opaque source that fills the rectangle.
 */
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Engine } from "./engine.ts";
import { input } from "./media.ts";
import { exec } from "./process.ts";
import { type Element, elements, properties, property, walk } from "./xml.ts";

const SERVICE = "movit.rounded_shadow";
const OPAQUE = /^(yuv4|yuvj4|nv12|nv16|nv24|p010|p016|p210|p410|rgb24|bgr24|rgb48|bgr48|gbrp(?!a)|gray)/;
/** Filters that may come before the rectangle: they leave an opaque layer opaque. */
const KEEP_OPAQUE = new Set(["crop", "movit.lift_gamma_gain", "movit.saturation", "movit.lut3d"]);

type Props = Record<string, string>;
export interface Picture { width: number; height: number; pix_fmt?: string; sample_aspect_ratio?: string; tags?: Props; side_data_list?: { rotation?: number }[] }
export type Probe = (path: string) => Promise<Picture | undefined>;

export const hasGpuShadows = (engine: Engine): boolean => existsSync(join(engine.share, "movit/filter_movit_rounded_shadow.yml"));

/** Reads every file once. */
export function ffprobe(engine: Engine): Probe {
  const known = new Map<string, Promise<Picture | undefined>>(), read: Probe = async (path) => {
    try {
      const r = await exec(engine.ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,pix_fmt,sample_aspect_ratio:stream_tags=alpha_mode,rotate:stream_side_data=rotation", "-of", "json", ...input(path)]);
      return (JSON.parse(r.stdout.toString()) as { streams?: Picture[] }).streams?.[0];
    } catch { return undefined; }
  };
  return (path) => { const p = known.get(path) ?? read(path); known.set(path, p); return p; };
}

const on = (v: string | undefined): boolean => (v ?? "0") !== "0";
const transparent = (info: Picture): boolean => !OPAQUE.test(info.pix_fmt ?? "") || on(info.tags?.["alpha_mode"]);
/** Rotated, or its pixels are not square. */
const bent = (info: Picture): boolean => !["1:1", "0:1", "N/A"].includes(info.sample_aspect_ratio ?? "1:1") || !!info.tags?.["rotate"] || !!info.side_data_list?.some((s) => s.rotation);
/** No transparency, and its size is what it says. */
export const isOpaque = (info: Picture): boolean => !transparent(info) && !bent(info);

/** x y w h of a fixed, opaque rectangle in pixels; undefined for keyframes, percentages or an opacity. */
export function fixedRect(s = ""): [number, number, number, number] | undefined {
  const v = s.replace(/[/:x]/g, " ").trim().split(/\s+/).map(Number);
  if (v.some(Number.isNaN) || (v.length !== 4 && !(v.length === 5 && v[4] === 1)) || v[2]! <= 0 || v[3]! <= 0) return undefined;
  return v.slice(0, 4) as [number, number, number, number];
}

/** Why this pair must stay on the CPU; undefined if the GPU filter draws the same. */
async function reason(producer: Props, before: Props[], crop: Props, shadow: Props, spans: Set<string>, root: string, probe: Probe): Promise<string | undefined> {
  const last = before.at(-1), rect = fixedRect(crop["rect"]);
  if ([...before, crop, shadow].some((f) => on(f["disable"]))) return "a disabled filter";
  if (spans.size !== 1) return "filters with different in/out points";
  if (on(crop["circle"]) || (crop["color"] ?? "#00000000") !== "#00000000") return "a circle or a coloured background";
  if (!rect) return "an animated, relative or translucent rectangle";
  if (last?.["mlt_service"] !== "movit.rect" || String(fixedRect(last["rect"])) !== String(rect)) return "no movit.rect with the same rectangle right before it";
  if (before.slice(0, -1).some((f) => !KEEP_OPAQUE.has(f["mlt_service"] ?? ""))) return "another filter before the rectangle";
  if (!/^(avformat.*|timewarp|qimage|pixbuf)$/.test(producer["mlt_service"] ?? "")) return "a source that is not a media file";
  const path = producer["warp_resource"] ?? producer["resource"] ?? "", info = await probe(isAbsolute(path) ? path : join(root, path));
  if (!info) return "a source ffprobe can't read";
  if (transparent(info)) return "a source with transparency";
  if (bent(info)) return "a rotated source or non-square pixels";
  let { width: w, height: h } = info;
  for (const f of before.slice(0, -1)) {
    if (f["mlt_service"] !== "crop") continue;
    if (["center", "use_profile", "center_bias"].some((k) => on(f[k]))) return "an automatic crop";
    const [left, right, top, bottom] = ["left", "right", "top", "bottom"].map((k) => (/^\s*-?\d+\s*$/.test(f[k] ?? "0") ? Number(f[k] ?? 0) : NaN)) as [number, number, number, number];
    w -= left + right;
    h -= top + bottom;
    if (Number.isNaN(w + h)) return "an animated crop";
  }
  if (w <= 0 || h <= 0) return "an empty crop";
  const scale = Math.min(rect[2] / w, rect[3] / h);
  if ((last["distort"] ?? "0") !== "1" && (rect[2] - w * scale > 1 || rect[3] - h * scale > 1)) return "a source that doesn't fill the rectangle";
  return undefined;
}

/** Replace the pairs in a render copy, and say how many were and why the others weren't. */
export async function shadowsToGpu(mlt: Element, engine: Engine, log: (line: string) => void, probe: Probe = ffprobe(engine)): Promise<number> {
  const kept = new Map<string, number>();
  let done = 0;
  for (const p of walk(mlt)) {
    if (p.tag !== "producer" && p.tag !== "chain") continue;
    const filters = elements(p, "filter"), props = filters.map(properties);
    for (let i = 0; i < filters.length - 1; i++) {
      const crop = props[i]!, shadow = props[i + 1]!;
      if (crop["mlt_service"] !== "qtcrop" || shadow["mlt_service"] !== "dropshadow") continue;
      const spans = new Set(filters.slice(0, i + 2).map((f, k) => `${f.attrs["in"] ?? props[k]!["in"]} ${f.attrs["out"] ?? props[k]!["out"]}`));
      const why = await reason(properties(p), props.slice(0, i), crop, shadow, spans, mlt.attrs["root"] ?? ".", probe);
      if (why) { kept.set(why, (kept.get(why) ?? 0) + 1); continue; }
      const f = filters[i]!;
      f.children = [...f.children.filter((c) => typeof c === "string" || c.tag !== "property"), ...Object.entries({
        rect: crop["rect"]!, radius: crop["radius"] ?? "0", shadow_color: shadow["color"] ?? "#b4636363", shadow_radius: shadow["radius"] ?? "1",
        shadow_x: shadow["x"] ?? "8", shadow_y: shadow["y"] ?? "8", ...(crop["in"] ? { in: crop["in"] } : {}), ...(crop["out"] ? { out: crop["out"] } : {}), mlt_service: SERVICE,
      }).map(([k, v]) => property(k, v))];
      p.children.splice(p.children.indexOf(filters[i + 1]!), 1);
      done++;
    }
  }
  if (done) log(`rounded corners and shadows on the GPU: ${done} layer${done > 1 ? "s" : ""}`);
  for (const [why, n] of kept) log(`rounded corners and shadows on the CPU, which is slower: ${n} layer${n > 1 ? "s" : ""}, because of ${why}`);
  return done;
}
