/**
 * Black below everything, in the copy of the project that is rendered. In a project from Shotcut, or from Meltor, nothing is
 * put onto the lowest track's own background: what is transparent there, or on a higher track where the lower ones have
 * nothing, comes out as if it were opaque, so a fade doesn't darken. So the copy puts every layer onto the background, and
 * the background is black where something can be seen through. Where an opaque clip fills the frame it is empty, which MLT
 * passes over, so these frames are the same as without it, and as quick.
 */
import { isAbsolute, join, resolve } from "node:path";
import type { Engine } from "./engine.ts";
import { SOUND } from "./pq.ts";
import { each, must } from "./process.ts";
import { isMedia, type ProjectInfo } from "./render.ts";
import { fixedRect, isOpaque, type Picture, type Probe } from "./shadows.ts";
import { type Element, element, elements, properties, property, setProperty, walk } from "./xml.ts";

const ID = "black-below";
/** Filters that change colours only. */
const COLOURS = new Set(["movit.lift_gamma_gain", "movit.saturation", "movit.lut3d", "avfilter.lut3d"]);
const SERVICES = /^(0|black|#(ff)?000000)$/i;

/** What is on the timeline in a frame: nothing, something, or a clip that hides all that is below it. */
const SOMETHING = 1, FULL = 2;

/** Changes the copy, unless its tracks are not laid out like Shotcut's. `work`: a folder for the black picture of an HLG video. */
export async function blackBelow(copy: Element, engine: Engine, folder: string, work: string, { frames, hlg }: Pick<ProjectInfo, "frames" | "hlg">, probe: Probe): Promise<void> {
  const all = [...walk(copy)], byId = new Map(all.filter((e) => e.attrs["id"]).map((e) => [e.attrs["id"], e])), timeline = all.findLast((e) => e.tag === "tractor")!;
  const tracks = elements(timeline, "track"), background = byId.get(tracks[0]?.attrs["producer"]), below = elements(background ?? timeline, "entry").map((e) => byId.get(e.attrs["producer"]));
  if (background?.tag !== "playlist" || !below.length || below.some((p) => !p || properties(p)["mlt_service"] !== "color" || !SERVICES.test(properties(p)["resource"] ?? "") || elements(p, "filter").length)) return;
  const joins = elements(timeline, "transition").map((at) => ({ at, p: properties(at) })).filter(({ p }) => !SOUND.has(p["mlt_service"] ?? ""));
  if (!joins.length || joins.some(({ p, at }, i) => p["mlt_service"] !== "movit.overlay" || at.attrs["in"] || p["in"] || ((p["disable"] ?? "0") !== "0" && (i || p["a_track"] !== "0")))) return;

  const { width, height } = elements(copy, "profile")[0]?.attrs ?? {}, frame = { width: Number(width), height: Number(height) }, root = resolve(folder, copy.attrs["root"] ?? "");
  const seen = new Uint8Array(frames), entries: { at: number; entry: Element; plain: boolean }[] = [];
  for (const { p } of joins) {
    const track = tracks[Number(p["b_track"])], list = byId.get(track?.attrs["producer"]), hidden = ["video", "both"].includes(track?.attrs["hide"] ?? "");
    if (list?.tag !== "playlist") return;
    const plain = !pictureFilters(list).length;
    if (!hidden) for (const e of clipsOn(list)) entries.push({ ...e, plain });
  }
  if (entries.some(({ at, entry }) => !Number.isFinite(at + Number(entry.attrs["in"]) + Number(entry.attrs["out"])))) return; // written by hand: only melt knows where they are
  await each(entries, 8, async ({ at, entry, plain }) => {
    const from = Number(entry.attrs["in"]), n = Number(entry.attrs["out"]) - from + 1, producer = byId.get(entry.attrs["producer"]);
    const full = plain && producer && !pictureFilters(entry).length ? await fills(producer, [from, from + n - 1], frame, root, probe) : () => false;
    for (let k = 0; k < n && at + k < frames; k++) seen[at + k] = Math.max(seen[at + k]!, full(from + k) ? FULL : SOMETHING);
  });

  const list: Element[] = [], [black] = below as [Element];
  for (let a = 0, b = 0; a < frames; a = b) {
    while (b < frames && seen[b] === seen[a]) b++;
    list.push(seen[a] === FULL ? element("blank", { length: String(b - a) }) : element("entry", seen[a] ? { producer: ID, in: "0", out: String(b - a - 1) } : { producer: black.attrs["id"]!, in: String(a), out: String(b - 1) }));
  }
  background.children = [...background.children.filter((c) => typeof c === "string" || c.tag === "property"), ...list];
  if (seen.includes(SOMETHING)) copy.children.splice(copy.children.indexOf(background), 0, await blackClip(engine, work, frame, hlg));
  for (const { at } of joins) { setProperty(at, "a_track", "0"); setProperty(at, "disable", "0"); }
}

/** The clips of a track, with their first frame on the timeline. */
function* clipsOn(list: Element): Generator<{ at: number; entry: Element }> {
  let at = 0;
  for (const e of elements(list)) {
    if (e.tag === "blank") at += Number(e.attrs["length"]);
    if (e.tag !== "entry") continue;
    yield { at, entry: e };
    at += Number(e.attrs["out"]) - Number(e.attrs["in"]) + 1;
  }
}

/** Where clips of a project fade from or to nothing, in frames of the timeline: first and last. Black is no gap there. */
export function fadesOf(root: Element): [number, number][] {
  const all = [...walk(root)], byId = new Map(all.filter((e) => e.attrs["id"]).map((e) => [e.attrs["id"], e])), found: [number, number][] = [];
  for (const list of all) if (list.tag === "playlist") for (const { at, entry } of clipsOn(list)) for (const f of elements(byId.get(entry.attrs["producer"]) ?? list, "filter")) {
    const p = properties(f), start = at + Number(f.attrs["in"] ?? p["in"] ?? 0) - Number(entry.attrs["in"]), keys = p["mlt_service"] === "movit.opacity" ? keysOf(p["opacity"] ?? "") : [];
    keys.forEach((k, i) => { const next = keys[i + 1]; if (next && k.value !== next.value && Math.min(k.value, next.value) <= 0) found.push([start + k.at, start + next.at]); });
  }
  return found;
}

/** movit takes an RGBA picture at the bottom for Rec.709, and the colours of all that is above it change. So an HLG video gets a clip with colours of its kind. */
async function blackClip(engine: Engine, work: string, { width, height }: { width: number; height: number }, hlg: boolean): Promise<Element> {
  const make = (out: number, props: Record<string, string>) => element("producer", { id: ID, in: "0", out: String(out) }, Object.entries(props).map(([k, v]) => property(k, v)));
  if (!hlg) return make(999998, { length: "999999", resource: "#000000", mlt_service: "color", mlt_image_format: "rgba" });
  const file = resolve(work, "black.mkv"); // the same bytes every time, or no piece of an earlier render is used again
  await must("making a black picture", engine.ffmpeg, ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", `color=black:s=${width}x${height}:r=25,format=yuv420p10le,lutyuv=y=64:u=512:v=512,setparams=range=tv:color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc`,
    "-frames:v", "1", "-c:v", "ffv1", "-fflags", "+bitexact", file]);
  return make(0, { length: "999999", eof: "pause", resource: file, mlt_service: "avformat-novalidate", seekable: "1", audio_index: "-1" });
}

const pictureFilters = (e: Element) => elements(e, "filter").map((at) => ({ at, p: properties(at) })).filter(({ p }) => !SOUND.has(p["mlt_service"] ?? "") && (p["disable"] ?? "0") === "0");

/** In which of its frames a clip fills the whole frame and nothing shines through. Where that isn't sure, in none. */
async function fills(producer: Element, [first, last]: [number, number], frame: { width: number; height: number }, root: string, probe: Probe): Promise<(k: number) => boolean> {
  const never = () => false, p = properties(producer), levels: ((k: number) => boolean)[] = [];
  if (!isMedia(p["mlt_service"]) && p["mlt_service"] !== "qimage") return never;
  if (elements(producer).some((e) => e.tag !== "property" && e.tag !== "filter")) return never;
  let area: readonly [number, number, number, number] = [0, 0, frame.width, frame.height], distort = false;
  for (const { at, p: f } of pictureFilters(producer)) {
    const service = f["mlt_service"] ?? "", from = Number(at.attrs["in"] ?? f["in"] ?? 0), to = Number(at.attrs["out"] ?? f["out"] ?? 0);
    if (service === "movit.opacity") {
      if (!(from <= first && (to >= last || !to)) || f["alpha"]) return never;
      const full = whole(f["opacity"] ?? "");
      levels.push((k) => full(k - from));
    } else if (service === "movit.rect") {
      const r = fixedRect(f["rect"]);
      if (!r || !(from <= first && (to >= last || !to))) return never;
      [area, distort] = [r, f["distort"] === "1"];
    } else if (!COLOURS.has(service)) return never;
  }
  const [x, y, w, h] = area, path = p["warp_resource"] ?? p["resource"] ?? "";
  if (x > 0 || y > 0 || x + w < frame.width || y + h < frame.height) return never;
  const info: Picture | undefined = await probe(isAbsolute(path) ? path : join(root, path));
  // The same shape, exactly: otherwise a thin line stays free at an edge.
  if (!info || !isOpaque(info) || (!distort && info.width * h !== info.height * w)) return never;
  return (k) => levels.every((full) => full(k));
}

/** Keyframes on frames, in their order; none where there is anything else. */
function keysOf(text: string): { at: number; mark: string; value: number }[] {
  const keys = text.split(";").map((k) => /^(\d+)([^\d=]?)=([\d.]+)$/.exec(k.trim())).map((m) => ({ at: Number(m?.[1]), mark: m?.[2] ?? "", value: Number(m?.[3]) }));
  return keys.every((k, i) => k.at > (keys[i - 1]?.at ?? -1)) ? keys : [];
}

/** In which frames an opacity is 1: a number, or keyframes on frames with 1 on both sides. */
function whole(text: string): (k: number) => boolean {
  if (!text.includes("=")) return () => Number(text) >= 1;
  const keys = keysOf(text);
  if (!keys.length) return () => false;
  return (k) => {
    const next = keys.findIndex((x) => x.at > k), before = keys.at(next < 0 ? -1 : next - 1)!, after = keys[next];
    if (!next) return after!.value >= 1;
    return before.value >= 1 && (before.at === k || !after || before.mark === "|" || (before.mark === "" && after.value >= 1));
  };
}
