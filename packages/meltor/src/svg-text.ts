/**
 * Text in SVG files. The engine's Qt draws them and is built without fontconfig: it knows no font of the system, no
 * generic family such as sans-serif, no list of families and no `font:` shorthand, and draws a box for every letter. So for a render, Meltor
 * asks the system's fontconfig: Qt gets a folder with just the fonts these files use (QT_QPA_FONTDIR), and a copy of each
 * file that names them. The project itself keeps the original files.
 *
 * In an HLG video an SVG file becomes a one-frame clip, like every other image: drawSvg makes a PNG of it first.
 */
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { startMelt } from "./melt.ts";
import { exec, lastLines, must, which } from "./process.ts";
import { type Element, element, escapeXml, properties, property, setProperty, unescapeXml, walk } from "./xml.ts";

interface SvgText { producers: Element[]; path: string; text: string }
interface Font { family: string; file: string }

/** The SVG files of a project that have text in them. */
async function svgTexts(root: Element, folder: string): Promise<SvgText[]> {
  const found = new Map<string, Element[]>();
  for (const e of walk(root)) {
    if (e.tag !== "producer" && e.tag !== "chain") continue;
    const { resource } = properties(e);
    if (!resource || extname(resource).toLowerCase() !== ".svg") continue;
    const path = resolve(root.attrs["root"] || folder, resource);
    if (existsSync(path)) found.set(path, [...(found.get(path) ?? []), e]);
  }
  const all = await Promise.all([...found].map(async ([path, producers]) => ({ path, producers, text: await readFile(path, "utf8") })));
  return all.filter(({ text }) => /<(?:[\w-]+:)?(?:text|textArea)[\s>]/.test(text.replace(/<!--[\s\S]*?-->/g, "")));
}

const fcMatch = async (pattern: string): Promise<Font | undefined> => {
  const [family, file] = (await exec("fc-match", ["-f", "%{family[0]}\\n%{file}", `${pattern}:scalable=true`])).stdout.toString().split("\n");
  return family && file ? { family, file } : undefined;
};

async function noFonts(files: readonly SvgText[]): Promise<string | undefined> {
  const why = !which("fc-match") || !which("fc-list") ? "fc-match and fc-list (fontconfig) were not found" : await fcMatch("sans-serif") ? undefined : "the system has no fonts";
  return why && `warning: ${why}, so the text in ${files.map((f) => basename(f.path)).join(", ")} becomes empty boxes. Install fontconfig and a font, or turn the text into paths`;
}

/** What to say when there are no fonts for the text in a project's SVG files; undefined if all is well. */
export async function svgTextWarning(root: Element, folder: string): Promise<string | undefined> {
  const files = await svgTexts(root, folder);
  return files.length ? noFonts(files) : undefined;
}

/** `font: italic bold 60px/1.2 serif` in its parts; Qt knows only those. What isn't given goes back to normal, as in CSS. */
function expandFont(value: string): string | undefined {
  const m = /^((?:[\w.-]+\s+)*?)([+]?(?:\d+\.?\d*|\.\d+)(?:%|(?!deg|grad|rad|turn)[a-z]+)|0|(?:xx?-)?(?:small|large)|xxx-large|medium|smaller|larger)(?:\s*\/\s*[\w.%+-]+)?\s*((?<=\s)[^\s\d].*|["'].*)$/is.exec(value.trim());
  if (!m) return undefined; // caption, inherit, var(...), or a mistake
  const is = { style: "normal", variant: "normal", weight: "normal" };
  for (const word of m[1]!.toLowerCase().split(/\s+/).filter(Boolean)) {
    if (/^(italic|oblique)$/.test(word)) is.style = word;
    else if (word === "small-caps") is.variant = word;
    else if (/^(bold|bolder|lighter|[1-9]\d{0,2}|1000)$/.test(word)) is.weight = word;
    else if (!/^(normal|(ultra-|extra-|semi-)?(condensed|expanded)|-?[\d.]+(deg|grad|rad|turn))$/.test(word)) return undefined;
  }
  return `font-style: ${is.style}; font-variant: ${is.variant}; font-weight: ${is.weight}; font-size: ${m[2]}; font-family: ${m[3]!.trim()}`;
}
/** The value of a property in CSS, up to its end or `!important`. */
const VALUE = /((?:"[^"]*"|'[^']*'|[^;}!"'])*)/.source;
const expandFonts = (rules: string): string => rules.replace(new RegExp(`((?:^|[;{\\s/]))font\\s*:${VALUE}(!\\s*important)?`, "gi"), (all, before: string, value: string, important = "") => {
  const parts = expandFont(value);
  return parts === undefined ? all : before + (important ? parts.replaceAll(";", ` ${important};`) + ` ${important}` : parts);
});

/** The file with every `font:` written out, every font-family changed by `change`, and one on the root element, for text that has none. */
export function changeFamilies(svg: string, change: (list: string) => string): string {
  // Fonts drawn in the SVG itself (<font-face>) are found by their name.
  const own = new Set([...svg.matchAll(/<(?:[\w-]+:)?font-face\s[^>]*?font-family\s*=\s*(["'])(.*?)\1/g)].map((m) => unescapeXml(m[2]!)));
  const restore = (list: string, to: string) => (to === list.trim() ? list : to);
  const one = (list: string) => (!list.trim() || /^(inherit|initial|unset)$/i.test(list.trim()) || own.has(list.trim().replace(/^(["'])(.*)\1$/, "$2")) ? list : restore(list, change(list.trim())));
  const css = (rules: string, quote: string) => expandFonts(rules).replace(new RegExp(`((?:^|[;{\\s/])font-family\\s*:)${VALUE}`, "gi"), (all, key: string, list: string) => {
    const to = one(list);
    return to === list ? all : `${key} ${quote}${to}${quote}`;
  });
  const sheet = (rules: string) => (rules.includes("&") && !rules.includes("<") ? escapeXml(css(unescapeXml(rules), '"')) : css(rules, '"'));
  const attributes = (tag: string) => tag.replace(/(\s)(font-family|style)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (_, space: string, name: string, is: string, a?: string, b?: string) => {
    const value = unescapeXml(a ?? b ?? "");
    return `${space}${name}${is}"${escapeXml(name === "style" ? css(value, "'") : one(value))}"`;
  });
  // Comments, style sheets, then tags with attributes.
  return svg.replace(/<!--[\s\S]*?-->|(<(?:[\w-]+:)?style\b[^>]*>)([\s\S]*?)(<\/(?:[\w-]+:)?style\s*>)|<[A-Za-z_][^\s/>]*(?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))+/g,
    (all, open?: string, rules?: string, close?: string) => (open !== undefined ? open + sheet(rules!) + close : all.startsWith("<!--") ? all : attributes(all)))
    .replace(/<(?:[\w-]+:)?svg\b(?:[^>"'/]|"[^"]*"|'[^']*')*/, (tag) => (/\sfont-family\s*=/.test(tag) ? tag : `${tag.trimEnd()} font-family="${escapeXml(change("sans-serif"))}"`));
}

/** Pictures next to the SVG file, seen from its copy. */
const absoluteLinks = (svg: string, folder: string): string =>
  svg.replace(/(<(?:[\w-]+:)?image\s(?:[^>"']|"[^"]*"|'[^']*')*?\bhref\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (all, before: string, a?: string, b?: string) => {
    const link = unescapeXml(a ?? b ?? "").trim();
    return !link || /^(#|\/|[a-z][\w+.-]*:)/i.test(link) ? all : `${before}"${escapeXml(resolve(folder, link))}"`;
  });

/** A family in a fontconfig pattern. */
const quoted = (family: string): string => family.replace(/[\\\-:,]/g, "\\$&");
const pattern = (list: string): string => list.split(",").map((s) => quoted(s.trim().replace(/^(["'])(.*)\1$/, "$2"))).filter(Boolean).join(",");

/**
 * Give the text in the SVG files of `copy`, the project that melt renders, its fonts. `dir` holds what it makes. Returns
 * the folder for QT_QPA_FONTDIR; undefined without such text, or without fonts, after a warning.
 */
export async function svgFonts(copy: Element, folder: string, dir: string, log: (line: string) => void): Promise<string | undefined> {
  const files = await svgTexts(copy, folder);
  if (!files.length) return undefined;
  const warning = await noFonts(files);
  if (warning) { log(warning); return undefined; }

  const fonts = new Set<string>();
  /** The files of all weights and styles of a family. */
  const add = async ({ family, file }: Font) => {
    const all = (await exec("fc-list", ["-f", "%{file}\\n", `:family=${quoted(family)}:scalable=true`])).stdout.toString().split("\n").filter(Boolean);
    for (const f of [file, ...all.sort()]) fonts.add(f);
  };
  const families = new Map<string, string>(), lists = new Set<string>();
  for (const { text } of files) changeFamilies(text, (list) => { lists.add(list); return list; });
  for (const list of lists) {
    const found = await fcMatch(pattern(list));
    if (!found) continue;
    families.set(list, found.family);
    await add(found);
  }
  // Letters outside of ASCII may need other fonts, which Qt then finds by itself: one for each block of 256.
  const blocks = new Map<number, Set<string>>();
  for (const { text } of files) for (const c of unescapeXml(text)) if (c > "\x7f") {
    const code = c.codePointAt(0)!;
    blocks.set(code >> 8, (blocks.get(code >> 8) ?? new Set()).add(code.toString(16)));
  }
  for (const letters of blocks.values()) {
    const found = await fcMatch(`sans-serif:charset=${[...letters].join(" ")}`);
    if (found) await add(found);
  }

  await rm(dir, { recursive: true, force: true });
  const fontDir = join(dir, "fonts");
  await mkdir(fontDir, { recursive: true });
  // Qt looks only for some endings (not .ttc), but goes by what is in a file.
  await Promise.all([...fonts].map((f, i) => symlink(f, join(fontDir, `${String(i).padStart(4, "0")}.ttf`))));
  await Promise.all(files.map(async ({ path, text, producers }, i) => {
    const to = join(dir, `${i}-${basename(path)}`);
    await writeFile(to, absoluteLinks(changeFamilies(text, (list) => families.get(list) ?? list), dirname(path)));
    for (const p of producers) setProperty(p, "resource", to);
  }));
  return fontDir;
}

/** Draw an SVG file as the engine does in a render, at its own size, on the processor. `dir` holds the files for it. */
export async function drawSvg(engine: Engine, path: string, dir: string, log: (line: string) => void): Promise<{ png: string; width: number; height: number; opaque: boolean }> {
  const root = element("mlt", {}, [element("producer", {}, [property("resource", path)])]), png = join(dir, `${basename(path)}.png`);
  const fonts = await svgFonts(root, dir, join(dir, "text"), log), file = properties(root.children[0] as Element)["resource"]!;
  const melt = async (name: string, ...args: string[]) => {
    const to = join(dir, `${name}.log`), fd = await open(to, "w");
    try {
      const p = startMelt(engine, args, { log: fd.fd, decoderThreads: 1, fonts, offscreen: true });
      await new Promise((done, fail) => { p.on("close", done); p.on("error", fail); });
    } finally { await fd.close(); }
    return (await readFile(to, "latin1")).replaceAll("\r", "\n");
  };
  const about = await melt("size", `qimage:${file}`, "out=0", "-consumer", "xml"), [width = 0, height = 0] = ["width", "height"].map((x) => Number(new RegExp(`"meta\\.media\\.${x}">(\\d+)<`).exec(about)?.[1] ?? 0));
  if (!width || !height) throw new MeltorError(`${path} can't be read as an SVG image:\n${lastLines(about, 3)}`);
  const profile = join(dir, "profile");
  await writeFile(profile, Object.entries({ description: "svg", frame_rate_num: 25, frame_rate_den: 1, width, height, progressive: 1, sample_aspect_num: 1, sample_aspect_den: 1, display_aspect_num: width, display_aspect_den: height, colorspace: 709 }).map(([k, v]) => `${k}=${v}\n`).join(""));
  const said = await melt("draw", "-profile", profile, `qimage:${file}`, "out=0", "-consumer", `avformat:${png}`, "f=image2", "update=1", "vcodec=png", "pix_fmt=rgba", "mlt_image_format=rgba", "an=1", "real_time=-1");
  if (!existsSync(png)) throw new MeltorError(`${path} could not be drawn:\n${lastLines(said, 5)}`);
  const alpha = (await must(`reading ${path}`, engine.ffmpeg, ["-v", "error", "-i", png, "-vf", "alphaextract,format=gray", "-f", "rawvideo", "-"])).stdout;
  return { png, width, height, opaque: alpha.every((a) => a === 255) };
}
