/**
 * Colour tables (.cube). A project has Shotcut's own filter for them, FFmpeg's lut3d, which runs on the CPU: every frame leaves the
 * graphics card and comes back, and HDR10 takes a second encode. So in the copy that is rendered it becomes movit.lut3d, a
 * filter that melty has since the version after v0.3.1. An older one keeps FFmpeg's.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Engine } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import { lutSize } from "./hdr10.ts";
import { type Element, element, elements, properties, property, walk } from "./xml.ts";

export const LUT = "avfilter.lut3d";
const GPU = "movit.lut3d", LARGEST = 129; // points on a side that movit.lut3d takes

/** Stops when FFmpeg or movit.lut3d would not read the table, or not the same way. */
export async function checkLut(path: string, where: string): Promise<void> {
  try {
    if (!/\.cube$/i.test(path)) throw new MeltorError("its name has to end in .cube");
    const text = await readFile(path, "utf8");
    if (text.startsWith("\ufeff")) throw new MeltorError("it starts with a byte order mark. Save it as plain UTF-8, without one");
    let sized = false;
    if (/^.{500}/m.test(text)) throw new MeltorError("a line is too long");
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      const [key = "", ...v] = line.trim().split(/\s+/);
      if (/^[-+.\d]/.test(key) && !sized) throw new MeltorError(`line ${i + 1}: colours before LUT_3D_SIZE`);
      if (/^[A-Za-z]/.test(key) && /^\s/.test(line)) throw new MeltorError(`line ${i + 1}: remove the space before ${key}`);
      sized ||= key === "LUT_3D_SIZE";
      if (!/^[A-Za-z]/.test(key) || key === "TITLE" || key === "LUT_3D_SIZE") continue;
      const wanted = { DOMAIN_MIN: 0, DOMAIN_MAX: 1 }[key];
      if (wanted === undefined) throw new MeltorError(`line ${i + 1}: ${key} is not supported${key === "LUT_1D_SIZE" ? ", only 3D tables are" : ""}`);
      if (v.length !== 3 || v.some((x) => Number(x) !== wanted)) throw new MeltorError(`line ${i + 1}: only a table from 0 to 1 is supported`);
    }
    const size = lutSize(text);
    if (size < 2 || size > LARGEST) throw new MeltorError(`LUT_3D_SIZE is ${size}: expected 2 to ${LARGEST}`);
  } catch (e) { throw new MeltorError(`${where}: colour table ${path}: ${message(e)}`); }
}

export const hasGpuLut = (engine: Engine): boolean => existsSync(join(engine.share, "movit/filter_movit_lut3d.yml"));

/** Changes the copy of a project that is rendered. Only where the picture stays the same: `gpu`, and a table that both read. */
export async function lutsToGpu(copy: Element, folder: string, gpu: boolean, log: (line: string) => void): Promise<void> {
  const root = resolve(folder, copy.attrs["root"] ?? "");
  let done = 0;
  for (const p of walk(copy)) {
    let before = false; // a movit filter on the way
    for (const f of elements(p, "filter")) {
      const props = properties(f), service = props["mlt_service"] ?? "", path = resolve(root, props["av.file"] ?? "");
      if (service === LUT && props["av.interp"] === "tetrahedral") {
        if (gpu && await checkLut(path, "").then(() => true, () => false)) {
          f.children = [...f.children.filter((c) => typeof c === "string" || !(c.attrs["name"]?.startsWith("av.") || c.attrs["name"] === "mlt_service")), property("resource", path), property("mlt_service", GPU)];
          before = true;
          done++;
        } else if (!before && p.tag !== "tractor") {
          // Straight from a file, FFmpeg takes BT.2020 for Rec.709. What comes from movit says what it is, so it goes through a filter that changes nothing.
          p.children.splice(p.children.indexOf(f), 0, element("filter", Object.fromEntries(["in", "out"].flatMap((k) => (f.attrs[k] === undefined ? [] : [[k, f.attrs[k]]]))),
            [...["in", "out"].flatMap((k) => (props[k] === undefined ? [] : [property(k, props[k])])), property("mlt_service", "movit.saturation"), property("saturation", "1")]));
        }
      }
      before ||= service.startsWith("movit.");
    }
  }
  if (done) log(`colour tables on the GPU: ${done}`);
}
