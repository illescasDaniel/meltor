/**
 * Finds mistakes in an MLT project before it is rendered: its structure against MLT's own DTD, and every service and
 * property against the metadata MLT ships. It can't see mistakes in meaning; verify.ts checks the finished file.
 */
import { LUT } from "./lut.ts";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import type { Engine } from "./engine.ts";
import { DELAY } from "./project.ts";
import { type Element, elements, parseXml, properties, walk } from "./xml.ts";

export interface Report { errors: string[]; warnings: string[] }

/** Properties every service takes: MLT's basics, and Shotcut's own keys. */
const GENERIC = new Set(["mlt_service", "in", "out", "length", "eof", "resource", "id", "disable", "always_active", "a_track", "b_track", "_loader",
  "_fezzik", "mlt_image_format", "xml_retain", "set.test_audio", "ttl", "seekable", "audio_index", "video_index", "aspect_ratio"]);
const GENERIC_PREFIX = /^(shotcut:|kdenlive:|meta\.|_|set\.)/;
/** Minimums in the metadata that are only for sliders: negative lift renders fine. */
const NO_MINIMUM = /^movit\.lift_gamma_gain lift_[rgb]$/;
const KIND: Record<string, string> = { producer: "producer", chain: "producer", filter: "filter", transition: "transition" };

interface Parameter { identifier: string; type?: string; minimum?: number | string; maximum?: number | string; values?: unknown[] }
type Parameters = Map<string, Parameter>;

export async function validate(file: string, engine: Engine): Promise<Report> {
  const root = parseXml(await readFile(file, "utf8"), file);
  const errors = checkDtd(root, parseDtd(await readFile(join(engine.share, "xml/mlt-xml.dtd"), "utf8"))), warnings: string[] = [];
  const used = new Map<string, Element[]>();
  for (const e of walk(root)) {
    const service = properties(e)["mlt_service"], kind = KIND[e.tag];
    if (!kind || service === undefined || service === "color" || service === "colour") continue;
    used.set(`${kind} ${service}`, [...(used.get(`${kind} ${service}`) ?? []), e]);
  }
  const metadata = await readMetadata(engine, new Set(used.keys()));
  for (const [key, all] of used) {
    const [kind, service] = key.split(" ") as [string, string], known = metadata.get(key);
    for (const e of all) {
      const where = `${e.tag} ${e.attrs["id"] ?? ""} (${service})`;
      if (!known) {
        if (service === LUT && Object.keys(properties(e)).every((k) => /^(av\.(file|interp)|mlt_service|in|out|_.*|shotcut:.*)$/.test(k))) continue; // the one Meltor writes, and looks into
        if (service === DELAY && Object.keys(properties(e)).every((k) => /^(av\.(m|cm|mm)|mlt_service|in|out|_.*|shotcut:.*)$/.test(k))) continue; // the one a voice gets
        if (service.startsWith("avfilter.")) warnings.push(`${where}: avfilter service, parameters not checked`);
        else errors.push(`${where}: unknown ${kind} service`);
        continue;
      }
      for (const [name, value] of Object.entries(properties(e))) {
        if (GENERIC.has(name) || GENERIC_PREFIX.test(name)) continue;
        const p = known.get(name);
        if (!p) { (kind === "producer" ? warnings : errors).push(`${where}: unknown property '${name}'`); continue; }
        const found = checkValue(NO_MINIMUM.test(`${service} ${name}`) ? { ...p, minimum: -Infinity } : p, value);
        errors.push(...found.errors.map((x) => `${where}: ${name}: ${x}`));
        warnings.push(...found.warnings.map((x) => `${where}: ${name}: ${x}`));
      }
    }
  }
  return { errors: [...new Set(errors)].sort(), warnings: [...new Set(warnings)].sort() };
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
  for (const [, kind, name, rest] of text.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<!(ELEMENT|ATTLIST)\s+(\S+)\s+([^>]*)>/g)) {
    const body = rest!.trim();
    if (kind === "ATTLIST") {
      const list = [...body.matchAll(/([\w:.-]+)\s+(\([^)]*\)|\w+)\s+(#REQUIRED|#IMPLIED|(?:#FIXED\s+)?(?:"[^"]*"|'[^']*'))/g)].map((a) => ({ name: a[1]!, type: a[2]!, required: a[3] === "#REQUIRED" }));
      attributes.set(name!, [...(attributes.get(name!) ?? []), ...list]);
    } else if (body === "ANY") content.set(name!, "any");
    else {
      // The children become a string like "track;track;filter;", and the model a regular expression for it.
      // MLT's file says `<!ELEMENT properties property >`, which is not valid: any number of them is meant.
      const model = body === "EMPTY" ? "" : body.startsWith("(") ? body : `(${body})*`;
      content.set(name!, { text: model.includes("#PCDATA"), model: new RegExp(`^${model.replace(/#PCDATA\s*\|?/g, "").replace(/\s+|,/g, "").replace(/[\w:.-]+/g, "(?:$&;)")}$`) });
    }
  }
  return { content, attributes };
}

export function checkDtd(root: Element, { content, attributes }: Dtd): string[] {
  const errors: string[] = [], ids = new Set<string>(), refs: [id: string, where: string][] = [];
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
      else if (a.type === "ID") { if (ids.has(value)) errors.push(`structure: the id "${value}" is used twice`); ids.add(value); }
      else if (a.type === "IDREF") refs.push([value, where]);
      else if (a.type.startsWith("(") && !a.type.slice(1, -1).split("|").map((s) => s.trim()).includes(value)) errors.push(`structure: ${where}: ${name}="${value}" is not one of ${a.type}`);
    }
  }
  for (const [id, where] of refs) if (!ids.has(id)) errors.push(`structure: ${where} refers to "${id}", which does not exist`);
  return [...new Set(errors)].slice(0, 20);
}
