/**
 * Finds mistakes in an MLT project before it is rendered: its structure against MLT's own DTD, every service and property
 * against the metadata MLT ships, and the files it needs. melt itself goes on without what it can't find. This can't see
 * mistakes in meaning; verify.ts checks the finished file.
 */
import { LUT } from "./lut.ts";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parse } from "yaml";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { exec } from "./process.ts";
import { input } from "./media.ts";
import { DELAY } from "./project.ts";
import { isMedia, readProject } from "./render.ts";
import { short } from "./time.ts";
import { type Element, elements, parseXml, properties, walk } from "./xml.ts";

export interface Report { errors: string[]; warnings: string[] }

/** Properties every service takes: MLT's basics, and Shotcut's own keys. */
const GENERIC = new Set(["mlt_service", "in", "out", "length", "eof", "resource", "id", "disable", "always_active", "a_track", "b_track", "_loader",
  "_fezzik", "mlt_image_format", "xml_retain", "set.test_audio", "ttl", "seekable", "audio_index", "video_index", "aspect_ratio",
  "accepts_blanks"]); // the last one is what `mix` notes about itself
const GENERIC_PREFIX = /^(shotcut:|kdenlive:|meta\.|_|set\.)/;
/** Minimums in the metadata that are only for sliders: negative lift renders fine. */
const NO_MINIMUM = /^movit\.lift_gamma_gain lift_[rgb]$/;
const KIND: Record<string, string> = { producer: "producer", chain: "producer", filter: "filter", transition: "transition" };

interface Parameter { identifier: string; type?: string; minimum?: number | string; maximum?: number | string; values?: unknown[] }
type Parameters = Map<string, Parameter>;

/**
 * `files`: which ones have to be there. "heard": those of clips with sound, for work on the sound alone, which doesn't look at
 * the colours either; "none": for a project whose clips are not made yet. Default: all.
 */
export async function validate(file: string, engine: Engine, { files = "all" }: { files?: "all" | "heard" | "none" } = {}): Promise<Report> {
  if (!await exists(file)) throw new MeltorError(`${file} does not exist`);
  const written = parseXml(await readFile(file, "utf8"), file);
  const errors = checkDtd(written, parseDtd(await readFile(join(engine.share, "xml/mlt-xml.dtd"), "utf8"))), warnings: string[] = [];
  const project = errors.length ? undefined : await readProject(file), root = project?.root ?? written; // only with a right structure it can be read as melt does
  const used = new Map<string, Element[]>(), parents = new Map([...walk(root)].flatMap((e) => elements(e).map((c): [Element, Element] => [c, e])));
  /** "filter f1 (volume) on producer p2" */
  const where = (e: Element, service = properties(e)["mlt_service"]): string => {
    const name = (x: Element) => `${x.tag}${x.attrs["id"] ? ` ${x.attrs["id"]}` : ""}`, on = parents.get(e);
    return `${name(e)}${service ? ` (${service})` : ""}${on && on !== root ? ` on ${name(on)}` : ""}`;
  };
  for (const e of walk(root)) {
    const service = properties(e)["mlt_service"], kind = KIND[e.tag];
    if (!kind || service === undefined || service === "color" || service === "colour") continue;
    used.set(`${kind} ${service}`, [...(used.get(`${kind} ${service}`) ?? []), e]);
    // A mask is made by another filter, whose name is a property.
    const mask = service === "mask_start" ? properties(e)["filter"] : undefined;
    if (mask && mask !== "0" && !used.has(`filter ${mask}`)) used.set(`filter ${mask}`, []);
  }
  const metadata = await readMetadata(engine, new Set(used.keys())), av = [...used.keys()].some((k) => k.startsWith("filter avfilter.")) ? await ffmpegFilters(engine) : undefined;
  const missing = (service: string): boolean => (service.startsWith("avfilter.") ? !!av && !av.has(service.slice("avfilter.".length)) : !metadata.has(`filter ${service}`));
  for (const [key, all] of used) {
    const [kind, service] = key.split(" ") as [string, string], known = metadata.get(key);
    for (const e of all) {
      if (!known) {
        if (kind === "filter" && missing(service)) { errors.push(`${where(e)}: ${notBuilt(service)}`); continue; }
        if (service === LUT && Object.keys(properties(e)).every((k) => /^(av\.(file|interp)|mlt_service|in|out|_.*|shotcut:.*)$/.test(k))) continue; // the one Meltor writes, and looks into
        if (service === DELAY && Object.keys(properties(e)).every((k) => /^(av\.(m|cm|mm)|mlt_service|in|out|_.*|shotcut:.*)$/.test(k))) continue; // the one a voice gets
        if (service.startsWith("avfilter.")) warnings.push(`${where(e)}: avfilter service, parameters not checked`);
        else errors.push(`${where(e)}: unknown ${kind} service`);
        continue;
      }
      for (const [name, value] of Object.entries(properties(e))) {
        if (GENERIC.has(name) || GENERIC_PREFIX.test(name)) continue;
        if (service === "mask_start" && name === "filter" && value && value !== "0" && missing(value)) errors.push(`${where(e)}: its mask needs ${value}: ${notBuilt(value)}`);
        const p = known.get(name);
        if (!p) { (kind === "producer" ? warnings : errors).push(`${where(e)}: unknown property '${name}'`); continue; }
        const found = checkValue(NO_MINIMUM.test(`${service} ${name}`) ? { ...p, minimum: -Infinity } : p, value);
        errors.push(...found.errors.map((x) => `${where(e)}: ${name}: ${x}`));
        warnings.push(...found.warnings.map((x) => `${where(e)}: ${name}: ${x}`));
      }
    }
  }
  for (const e of walk(root)) {
    if (e.tag !== "transition") continue;
    const p = { ...e.attrs, ...properties(e) }, tracks = elements(parents.get(e)!, "track").length;
    for (const k of ["a_track", "b_track"]) if (p["disable"] !== "1" && Number(p[k]) >= tracks) errors.push(`${where(e)}: ${k} is ${p[k]}, but the last track is ${tracks - 1}`);
  }
  if (project) {
    const { frames, fps } = project.info, shown = onTimeline(root), timeline = [...walk(root)].findLast((e) => e.tag === "tractor")!, last = Number(timeline.attrs["out"] ?? NaN);
    if (files !== "heard") errors.push(...checkColor(root, timeline));
    if (files !== "none") {
      const gone = await missingFiles(root, dirname(resolve(file)), [await realpath(file)], files === "heard");
      for (const [e, text] of gone) (shown.has(e) ? errors : warnings).push(`${where(e)}: ${text}${shown.has(e) ? "" : ", but nothing on the timeline uses it"}`);
      errors.push(...await pastTheEnd(engine, root, dirname(resolve(file)), shown, fps));
    }
    if (last + 1 > frames) warnings.push(`${where(timeline)}: it should last ${short((last + 1) / fps)} s, but its tracks end at ${short(frames / fps)} s, and so does the video`);
  }
  return { errors: [...new Set(errors)].sort(), warnings: [...new Set(warnings)].sort() };
}
// ---- files

const PLAYS_FILE = /^(avformat(-novalidate)?|timewarp|qimage|pixbuf|xml(-clip|-nogl)?|kdenlivetitle|glaxnimate|consumer|melt_file)$/;
/** Properties of filters and transitions that name a file. Others can look like it, such as the text or the shape in a `resource`. */
const FILES: Record<string, string> = { "movit.lut3d": "resource", gpstext: "resource", gpsgraphic: "resource", watermark: "resource", mask_start: "filter.resource", luma: "resource", "movit.luma_mix": "resource", composite: "luma" };

/** The file that an element names, as it is written there. Undefined for a colour, a text, a URL and other things that are no file. */
function fileOf(e: Element): string | undefined {
  const p = properties(e), service = p["mlt_service"] ?? "", source = e.tag === "producer" || e.tag === "chain";
  let v: string | undefined;
  if (source) {
    // Shotcut saves a clip that it couldn't open as the text INVALID, and melt then tries its file again.
    const any = /^(|loader|loader-nogl|abnormal)$/.test(service) || (service === "qtext" && p["text"] === "INVALID");
    if (any || (PLAYS_FILE.test(service) && !p["xmldata"])) v = p["resource"];
    if (service === "timewarp") v = v?.slice(v.indexOf(":") + 1);
    v = v?.replace(/^(avformat(-novalidate)?|qimage|pixbuf|xml|kdenlivetitle):/, "");
    if (any && v && !/[/.]/.test(v)) return undefined; // the name of a service, such as "noise"
  } else if (e.tag === "filter" || e.tag === "transition") {
    v = service.startsWith("avfilter.") ? p["av.file"] ?? p["av.filename"] : p[FILES[service] ?? ""];
    if (v && /%|(^|\/)luma\d\d\.pgm$/.test(v)) return undefined; // one of the wipes that MLT draws itself
  }
  v = v?.replaceAll("&#38;", "&").replace(/^file:(\/\/)?/, "");
  return !v || v === "-" || /^<|^[a-z][\w+.-]+:|(^|\/)\+[^/]*$/i.test(v) ? undefined : v; // a drawing, a URL or "color:red", a text
}

/** Is it there? Also as a row of pictures (img%04d.png, .all.png), and with settings behind a question mark. */
async function exists(path: string): Promise<boolean> {
  const isFile = (f: string) => stat(f).then((s) => !s.isDirectory(), () => false), plain = path.replace(/\\?\?[^/]*$/, ""), name = basename(plain);
  if (await isFile(path) || await isFile(plain)) return true;
  const row = /%\d*d/.test(name) ? new RegExp(`^${name.split(/%\d*d/).map((x) => x.replace(/[^\w]/g, "\\$&")).join("\\d+")}$`) : name.startsWith(".all.") ? new RegExp(`\\${extname(name)}$`, "i") : undefined;
  return !!row && (await readdir(dirname(plain)).catch(() => [])).some((f) => row.test(f));
}

/** What refers to a file that isn't there, also in projects that are clips of this one. `chain`: this project and those it is in. */
async function missingFiles(root: Element, folder: string, chain: readonly string[], heard = false): Promise<[Element, string][]> {
  const found: [Element, string][] = [], base = root.attrs["root"] ? resolve(root.attrs["root"]) : folder;
  for (const e of walk(root)) {
    const name = fileOf(e), p = properties(e), service = p["mlt_service"];
    if (name === undefined || (heard && !((e.tag === "producer" || e.tag === "chain") && (service === undefined || isMedia(service)) && p["audio_index"] !== "-1"))) continue;
    const path = resolve(base, name);
    if (!await exists(path)) found.push([e, `${name === path ? "" : `${name} is missing: `}there is no file ${path}`]);
    else if (/^xml/.test(service ?? "") || (service === undefined && /\.(mlt|kdenlive|xml)$/i.test(path))) {
      const real = await realpath(path);
      if (chain.includes(real)) { found.push([e, `the project contains itself: ${[...chain.slice(chain.indexOf(real)), real].map((f) => basename(f)).join(" > ")}`]); continue; }
      const inner = await readFile(real, "utf8").then((t) => parseXml(t, real), () => undefined);
      if (!inner) continue;
      const shown = onTimeline(inner);
      for (const [x, text] of await missingFiles(inner, dirname(path), [...chain, real], heard)) if (shown.has(x)) found.push([e, `in ${name}: ${text}`]);
    }
  }
  return found;
}

/** All elements that the timeline, the last tractor, is made of. */
function onTimeline(root: Element): Set<Element> {
  const all = [...walk(root)], byId = new Map(all.filter((e) => e.attrs["id"]).map((e) => [e.attrs["id"], e])), seen = new Set<Element>();
  const visit = (e: Element | undefined): void => {
    if (!e || seen.has(e) || (e.tag === "track" && e.attrs["hide"] === "both")) return;
    seen.add(e);
    visit(byId.get(e.attrs["producer"]));
    elements(e).forEach(visit);
  };
  visit(all.findLast((e) => e.tag === "tractor"));
  return seen;
}

/** Clips that go on after the end of a source whose `length` the project doesn't say. melt cuts them, and everything after them would be early. */
async function pastTheEnd(engine: Engine, root: Element, folder: string, shown: ReadonlySet<Element>, fps: number): Promise<string[]> {
  const byId = new Map([...walk(root)].map((e) => [e.attrs["id"], e])), found: string[] = [], ends = new Map<string, number>();
  for (const e of shown) {
    const source = e.tag === "entry" || e.tag === "track" ? byId.get(e.attrs["producer"]) : undefined, out = Number(e.attrs["out"] ?? NaN), name = source && fileOf(source);
    if (!name || Number.isNaN(out) || properties(source)["length"] !== undefined || !/^(avformat)?$/.test(properties(source)["mlt_service"] ?? "")) continue;
    const path = resolve(folder, root.attrs["root"] ?? "", name);
    if (!ends.has(path)) {
      const r = await exec(engine.ffprobe, ["-v", "error", "-show_entries", "format=format_name,duration", "-of", "json", ...input(path)]);
      const { format_name: format = "", duration } = r.code ? {} : (JSON.parse(r.stdout.toString()) as { format?: { format_name?: string; duration?: string } }).format ?? {};
      ends.set(path, duration === undefined || /image2|_pipe/.test(format) ? Infinity : Math.round(Number(duration) * fps));
    }
    const frames = ends.get(path)!;
    if (out >= frames) found.push(`producer ${source.attrs["id"]}: a clip goes on to frame ${out}, but ${name} ends at frame ${frames - 1}. End the clip there, or give the producer a "length"`);
  }
  return found;
}

/** Meltor renders SDR and HLG. Tags that say something else, or not enough, would give a file with wrong colours. */
function checkColor(root: Element, timeline: Element): string[] {
  const wide = elements(root, "profile")[0]?.attrs["colorspace"] === "2020", transfer = properties(timeline)["shotcut:colorTransfer"] ?? "", hint = "In Shotcut, set Settings > Video Mode > Custom to BT.2020 and HLG HDR";
  if (transfer === "smpte2084") return [`the project is in PQ (HDR10), which can't be rendered. ${hint}; --preset youtube then makes HDR10 from it`];
  if (transfer === "arib-std-b67") return wide ? [] : [`the project says HLG, but its profile is not BT.2020. ${hint}`];
  return wide ? [`the profile says BT.2020, but the project doesn't say that it is HLG, and BT.2020 without HLG can't be rendered. ${hint}, or use a BT.709 mode`] : [];
}

// ---- services

/** Filters of Shotcut that need parts of MLT which melty is built without, and what does the same. */
const NOT_BUILT: Record<string, [name: string, instead?: string]> = {
  affine: ["Size, Position & Rotate", '"Size & Position" with GPU effects (movit.rect)'], boxblur: ["Blur: Box", 'the "Blur: Box" of a newer Shotcut (box_blur)'], cairoblend_mode: ["Blend Mode", 'the "Blend Mode" for GPU effects'],
  charcoal: ["Sketch"], dance: ["Audio Dance Visualization"], dust: ["Old Film: Dust"], dynamic_loudness: ["Normalize: One Pass", "nothing: Meltor sets the loudness of the whole video (--lufs)"],
  dynamictext: ["Text: Simple", '"Text: Rich" (qtext)'], gradientmap: ["Gradient Map"], grain: ["Old Film: Grain"], hslprimaries: ["HSL Primaries"], hslrange: ["HSL Range"], invert: ["Invert Colors"],
  lift_gamma_gain: ["Color Grading", '"Color Grading" with GPU effects (movit.lift_gamma_gain)'], lines: ["Old Film: Scratches"], loudness: ["Normalize: Two Pass", "nothing: Meltor sets the loudness of the whole video (--lufs)"],
  oldfilm: ["Old Film: Projector"], "opencv.tracker": ["Motion Tracker"], outline: ["Outline"], rbpitch: ["Pitch"], sepia: ["Sepia Tone"], shape: ["Mask: From File"], spot_remover: ["Spot Remover"], strobe: ["Alpha Strobe"],
  subtitle: ["Subtitle Burn In"], tcolor: ["Old Film: Technicolor"], threshold: ["Threshold"], timer: ["Timer"], vidstab: ["Stabilize"], vignette: ["Vignette", '"Vignette" with GPU effects (movit.vignette)'], wave: ["Wave"],
  "avfilter.fspp": ["Reduce Noise: Quantization"], "avfilter.smartblur": ["Reduce Noise: Smart Blur"], "avfilter.vaguedenoiser": ["Reduce Noise: Wavelet"],
  "frei0r.alpha0ps": ["Alpha Channel: Adjust"], "frei0r.alphaspot": ["Mask: Simple Shape"], "frei0r.bluescreen0r": ["Chroma Key: Simple"], "frei0r.c0rners": ["Corner Pin"], "frei0r.cairogradient": ["Gradient"],
  "frei0r.colgate": ["White Balance", '"White Balance" with GPU effects (movit.white_balance)'], "frei0r.coloradj_RGB": ["Color Grading", '"Color Grading" with GPU effects (movit.lift_gamma_gain)'],
  "frei0r.glow": ["Glow", '"Glow" with GPU effects (movit.glow)'], "frei0r.IIRblur": ["Blur", '"Blur: Gaussian" of a newer Shotcut (avfilter.gblur) or "Blur" with GPU effects (movit.blur)'],
  "frei0r.saturat0r": ["Saturation", '"Saturation" with GPU effects (movit.saturation)'], "frei0r.select0r": ["Chroma Key: Advanced"], "frei0r.sharpness": ["Sharpen", '"Sharpen" with GPU effects (movit.sharpen)'],
};
const notBuilt = (service: string): string => {
  const [name, instead] = NOT_BUILT[service] ?? [];
  return `melty is built without ${name ? `Shotcut's "${name}"` : "this filter"}: remove it${instead ? ` or use ${instead}` : ""}`;
};

/** The names of the filters in the engine's FFmpeg; undefined if it doesn't say. */
async function ffmpegFilters(engine: Engine): Promise<Set<string> | undefined> {
  const r = await exec(engine.ffmpeg, ["-hide_banner", "-v", "error", "-filters"]).catch(() => undefined), names = [...(r?.stdout.toString() ?? "").matchAll(/^ [.\w|]+ (\w+) +\S+->/gm)].map((m) => m[1]!);
  return names.length ? new Set(names) : undefined;
}

/** Parameters of the wanted services ("filter volume"), from the .yml files MLT ships. */
async function readMetadata(engine: Engine, wanted: ReadonlySet<string>): Promise<Map<string, Parameters>> {
  const files = (await readdir(engine.share, { recursive: true })).filter((f) => /^[^/]+\/[^/]+\.yml$/.test(f)), found = new Map<string, Parameters>();
  await Promise.all(files.map(async (f) => {
    const text = await readFile(join(engine.share, f), "utf8");
    const field = (name: string) => new RegExp(`^${name}:\\s*["']?([^"'\\n#]*?)["']?\\s*(?:#.*)?$`, "m").exec(text)?.[1], key = `${field("type")} ${field("identifier")}`;
    if (!wanted.has(key)) return;
    const data = parse(text, { logLevel: "silent" }) as { parameters?: Parameter[] } | null;
    found.set(key, new Map((data?.parameters ?? []).filter((p) => p?.identifier !== undefined).map((p) => [String(p.identifier), p])));
  }));
  return found;
}

/** The values of a property: one, or one per keyframe ("0=1;30|=0.5"; the sign or letter is its easing). */
const values = (v: string): string[] => (/^[-\d:.]+[-~|!$<>a-zA-D]?=/.test(v) ? v.split(";").filter((k) => k.includes("=")).map((k) => k.slice(k.indexOf("=") + 1)) : [v]);
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export function checkValue(p: Omit<Parameter, "identifier">, value: string): Report {
  const errors: string[] = [], warnings: string[] = [];
  for (const x of values(value).map((s) => s.trim())) {
    if (p.type === "float" || p.type === "integer") {
      if (!NUMBER.test(x)) {
        if (!(p.type === "integer" && /^(true|false)$/i.test(x))) errors.push(`'${x}' is not ${p.type}`);
        continue;
      }
      const n = p.type === "float" ? Number(x) : Math.trunc(Number(x));
      if (p.minimum !== undefined && n < Number(p.minimum)) warnings.push(`${x} < minimum ${p.minimum}`);
      if (p.maximum !== undefined && n > Number(p.maximum)) warnings.push(`${x} > maximum ${p.maximum}`);
    } else if (p.type === "boolean" && !/^(0|1|true|false|yes|no)$/i.test(x)) errors.push(`'${x}' is not boolean`);
    else if (p.type === "rect" && !/^-?[\d.]+%?([ ,/:x]+-?[\d.]+%?){3,4}$/.test(x)) errors.push(`'${x}' is not a rect`);
    else if (p.type === "color" && !/^(#[\da-fA-F]{6}([\da-fA-F]{2})?|0x[\da-fA-F]{8}|[a-z]+)$/.test(x)) errors.push(`'${x}' is not a color`);
    if (p.values && p.type === "string" && !p.values.map(String).includes(x)) errors.push(`'${x}' is not one of ${p.values.join(", ")}`);
  }
  return { errors, warnings };
}

export interface Dtd {
  content: Map<string, { model: RegExp; text: boolean } | "any">;
  attributes: Map<string, { name: string; type: string; required: boolean }[]>;
}

/** Reads the parts of a DTD that MLT's uses: elements with sequences, choices and repeats, and attribute lists. */
export function parseDtd(text: string): Dtd {
  const content: Dtd["content"] = new Map(), attributes: Dtd["attributes"] = new Map();
  // What MLT reads and writes, but its file doesn't say: a track that is a cut, and properties in properties, such as Shotcut's markers.
  const added = '<!ELEMENT properties (property | properties)* ><!ATTLIST track in CDATA #IMPLIED out CDATA #IMPLIED >';
  for (const [, kind, name, rest] of `${text}${added}`.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<!(ELEMENT|ATTLIST)\s+(\S+)\s+([^>]*)>/g)) {
    const body = rest!.trim();
    if (kind === "ATTLIST") {
      const list = [...body.matchAll(/([\w:.-]+)\s+(\([^)]*\)|\w+)\s+(#REQUIRED|#IMPLIED|(?:#FIXED\s+)?(?:"[^"]*"|'[^']*'))/g)].map((a) => ({ name: a[1]!, type: a[2]!, required: a[3] === "#REQUIRED" }));
      attributes.set(name!, [...(attributes.get(name!) ?? []), ...list]);
    } else if (body === "ANY") content.set(name!, "any");
    else {
      // The children become a string like "track;track;filter;", and the model a regular expression for it.
      const model = body === "EMPTY" ? "" : body.startsWith("(") ? body : `(${body})*`;
      content.set(name!, { text: model.includes("#PCDATA"), model: new RegExp(`^${model.replace(/#PCDATA\s*\|?/g, "").replace(/\s+|,/g, "").replace(/[\w:.-]+/g, "(?:$&;)")}$`) });
    }
  }
  return { content, attributes };
}

export function checkDtd(root: Element, { content, attributes }: Dtd): string[] {
  const errors: string[] = [], ids = new Map<string, Element>(), refs: [id: string, where: string, from: Element, attribute: string, seen: boolean][] = [];
  for (const e of walk(root)) {
    const where = `${e.tag}${e.attrs["id"] ? ` ${e.attrs["id"]}` : ""}`, model = content.get(e.tag), known = attributes.get(e.tag) ?? [];
    if (!model) { errors.push(`structure: <${e.tag}> is not an MLT element`); continue; }
    const kids = elements(e).map((c) => c.tag);
    if (model !== "any") {
      if (!model.model.test(kids.map((k) => `${k};`).join(""))) errors.push(`structure: ${where}: ${kids.length ? `${[...new Set(kids)].map((k) => `<${k}>`).join(", ")} in the wrong place, order or number` : "it can't be empty"}`);
      if (!model.text && e.children.some((c) => typeof c === "string" && c.trim())) errors.push(`structure: ${where}: it can't hold text`);
    }
    for (const a of known) if (a.required && e.attrs[a.name] === undefined) errors.push(`structure: ${where}: the attribute "${a.name}" is missing`);
    for (const [name, value] of Object.entries(e.attrs)) {
      const a = known.find((x) => x.name === name);
      if (!a) errors.push(`structure: ${where}: unknown attribute "${name}"`);
      else if (a.type === "ID") { if (ids.has(value)) errors.push(`structure: the id "${value}" is used twice`); ids.set(value, e); }
      else if (a.type === "IDREF") refs.push([value, where, e, name, ids.has(value)]);
      else if (a.type.startsWith("(") && !a.type.slice(1, -1).split("|").map((s) => s.trim()).includes(value)) errors.push(`structure: ${where}: ${name}="${value}" is not one of ${a.type}`);
    }
  }
  for (const [id, where, from, attribute, seen] of refs) {
    const to = ids.get(id);
    if (!to) errors.push(`structure: ${where} refers to "${id}", which does not exist`);
    else if (attribute !== "producer" || from === root) continue;
    else if ([...walk(to)].includes(from)) errors.push(`structure: ${where} in ${to.tag} ${id} refers to that ${to.tag}: a project can't contain itself`);
    else if (!seen) errors.push(`structure: ${where} refers to "${id}", which is further down. melt reads from top to bottom and would leave it out`);
  }
  return [...new Set(errors)].slice(0, 20);
}
