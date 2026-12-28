/**
 * Text in SVG files. The engine's Qt draws them and is built without fontconfig: it knows no font of the system, no
 * generic family such as sans-serif, no list of families and no `font:` shorthand, and draws a box for every letter. So for a render, Meltor
 * asks the system's fontconfig: Qt gets a folder with just the fonts these files use (QT_QPA_FONTDIR), and a copy of each
 * file that names them, also for single letters that Qt doesn't find a font for. The project itself keeps the original files.
 *
 * In an HLG video an SVG file becomes a one-frame clip, like every other image: drawSvg makes a PNG of it first.
 */
import { existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { linksIn } from "./links.ts";
import { input } from "./media.ts";
import { startMelt } from "./melt.ts";
import { exec, lastLines, must, which } from "./process.ts";
import { type Element, element, escapeXml, properties, property, setProperty, unescapeXml, walk } from "./xml.ts";

interface SvgText { producers: Element[]; path: string; text: string }
/** `has`: whether it can draw a letter, given by its code. */
interface Font { family: string; file: string; color: boolean; has: (code: number) => boolean }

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
  const [family, file, color, letters = ""] = (await exec("fc-match", ["-f", "%{family[0]}\\n%{file}\\n%{color}\\n%{charset}", pattern])).stdout.toString().split("\n");
  const ranges = letters.split(" ").filter(Boolean).map((r) => r.split("-").map((x) => parseInt(x, 16)));
  return family && file ? { family, file, color: color === "True", has: (code) => ranges.some(([from, to = from]) => code >= from! && code <= to!) } : undefined;
};

async function noFonts(files: readonly SvgText[]): Promise<string | undefined> {
  const why = !which("fc-match") || !which("fc-list") ? "fc-match and fc-list (fontconfig) were not found" : await fcMatch("sans-serif:scalable=true") ? undefined : "the system has no fonts";
  return why && `warning: ${why}, so the text in ${files.map((f) => basename(f.path)).join(", ")} becomes empty boxes. Install fontconfig and a font, or turn the text into paths`;
}

/** What to say about text in a project's SVG files that can't be drawn. */
export async function svgTextWarnings(root: Element, folder: string): Promise<string[]> {
  const files = await svgTexts(root, folder), warning = files.length ? await noFonts(files) : undefined;
  return warning ? [warning] : files.length ? (await findFonts(files)).warnings : [];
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
/** Qt takes it for a part of the value in a style attribute, though not in a style sheet. */
const IMPORTANT = new RegExp(`((?:^|[;\\s])font[\\w-]*\\s*:${VALUE})!\\s*important`, "gi");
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
    return `${space}${name}${is}"${escapeXml(name === "style" ? css(value, "'").replace(IMPORTANT, "$1") : one(value))}"`;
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

/** Every piece of text in the <text> elements, changed by `change`, which also gets the tag of the <tspan> around it. Not what is in other elements. */
function changeText(svg: string, change: (text: string, tspan: string | undefined) => string): string {
  const open: { name: string; tag: string }[] = [];
  return svg.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/g, (all) => {
    const [, close, name] = /^<(\/?)(?:[\w-]+:)?([A-Za-z][\w-]*)/.exec(all) ?? [];
    if (!name) {
      const in_ = open.map((e) => e.name).join(" ");
      const text = all.startsWith("<![CDATA[") ? escapeXml(all.slice(9, -3)) : all;
      return text.startsWith("<") || !/^(text|textArea)( tspan)?$/.test(in_) ? all : change(text, open[1]?.tag);
    }
    if (close) open.pop();
    else if (!all.endsWith("/>") && (open.length || name === "text" || name === "textArea")) open.push({ name, tag: all });
    return all;
  });
}

/** Letters outside of ASCII that need a font: no spaces, marks for emoji, or joiners. */
const letters = (text: string): string[] => [...text].filter((c) => c > "\x7f" && !/[\p{Z}\p{Cc}\p{Cn}\p{Me}\p{Default_Ignorable_Code_Point}]/u.test(c));
/** Emoji that are drawn in colour, as in a browser. */
const EMOJI = /\p{Regional_Indicator}|\p{Emoji_Presentation}|\p{Emoji}(?=\uFE0F)/gu;
const code = (letter: string): number => letter.codePointAt(0)!;

interface Fonts {
  /** The font for each list of families. */
  families: Map<string, Font>;
  /** The font for each letter outside of ASCII that has one. */
  letters: Map<string, Font>;
  emoji: Set<string>;
  warnings: string[];
}

/** Ask fontconfig for the fonts of these files. */
async function findFonts(files: readonly SvgText[]): Promise<Fonts> {
  const families = new Map<string, Font>(), lists = new Set<string>(), found = new Map<string, Font>(), warnings: string[] = [];
  for (const { text } of files) changeFamilies(text, (list) => { lists.add(list); return list; });
  for (const list of lists) {
    const font = await fcMatch(`${pattern(list)}:scalable=true`);
    if (font) families.set(list, font);
  }

  const wanted = files.map(({ path, text }) => {
    let all = "";
    changeText(text, (t) => { all += `${unescapeXml(t)}\n`; return t; });
    // Letters of a font that is drawn in the SVG itself are not looked up.
    return { path, own: /<(?:[\w-]+:)?font-face\s/.test(text), letters: new Set(letters(all)), emoji: all.match(EMOJI) ?? [], turned: /\b(rotate|skew[XY]|matrix)\s*\(/.test(text) };
  });
  const charset = (some: readonly string[]) => some.map((c) => code(c).toString(16)).join(" ");
  // Without a font in colour they are letters like others.
  const inColor = [...new Set(wanted.flatMap((w) => w.emoji))], color = inColor.length ? await fcMatch(`emoji:color=true:charset=${charset(inColor)}`) : undefined;
  const emoji = new Set(color?.color ? inColor.filter((c) => color.has(code(c))) : []);
  for (const c of emoji) found.set(c, color!);

  // One font for each block of 256 letters, and more for those that it doesn't have.
  const blocks = new Map<number, string[]>();
  for (const c of new Set(wanted.flatMap((w) => [...w.letters]))) if (!emoji.has(c)) blocks.set(code(c) >> 8, [...(blocks.get(code(c) >> 8) ?? []), c]);
  for (let left of blocks.values()) while (left.length) {
    const font = await fcMatch(`sans-serif:scalable=true:color=false:charset=${charset(left)}`), rest = left.filter((c) => !font?.has(code(c)));
    // The best font for all of them may have none: ask for the first one alone.
    const alone = rest.length === left.length ? await fcMatch(`sans-serif:scalable=true:color=false:charset=${charset([left[0]!])}`) : undefined;
    for (const c of left) if (!rest.includes(c)) found.set(c, font!);
    if (alone?.has(code(left[0]!))) found.set(left[0]!, alone);
    left = alone ? rest.slice(1) : rest;
  }

  for (const { path, own, letters: all, turned, emoji: some } of wanted) {
    const none = own ? [] : [...all].filter((c) => !found.has(c) && ![...families.values()].some((f) => f.has(code(c))));
    if (none.length) warnings.push(`warning: no font on this system has ${none.slice(0, 10).map((c) => `"${c}" (U+${code(c).toString(16).toUpperCase().padStart(4, "0")})`).join(", ")}${none.length > 10 ? ` and ${none.length - 10} more` : ""}, so ${basename(path)} shows empty boxes for ${none.length > 1 ? "them" : "it"}. Install a font that does`);
    if (turned && some.some((c) => emoji.has(c))) warnings.push(`warning: ${basename(path)} has emoji and rotates or skews something. The engine leaves out emoji in rotated or skewed text`);
  }
  return { families, letters: found, emoji, warnings };
}

/** A Latin letter that can't be seen: Qt counts a symbol to the script of the letter before it, and for Devanagari and others it takes no font without that script, even a named one. */
const LATIN = '<tspan style="font-size: .1px; fill: none; stroke: none">l</tspan>';
/**
 * Name the font of symbols that Qt draws as boxes: next to letters of another script than the font's, it looks only at
 * fonts for that script. Qt knows no <tspan> in a <tspan>, so one is split there; it would trim the parts.
 */
function nameLetters(svg: string, { families, letters: found, emoji }: Fonts): string {
  const named = [...families.values()];
  return changeText(svg, (text, tspan) => {
    /** The font of the last letter that belongs to a script; undefined for one of the fonts the file names. */
    let last: Font | undefined, letter = "", any = false;
    const parts: { raw: string; family?: string; before?: string }[] = (text.match(/&[^;\s]*;|[^&]|&/gu) ?? []).map((raw) => {
      const c = unescapeXml(raw), font = found.get(c), has = named.filter((f) => f.has(code(c))).length;
      if (/[\p{L}\p{M}]/u.test(c) && !/\p{Script=Common}|\p{Script=Inherited}/u.test(c)) [last, letter] = [has === named.length ? undefined : font, c];
      else if (font && !emoji.has(c) && has < named.length && !(last ? last.has(code(c)) : has)) {
        const before = last && !font.has(code(letter)) ? LATIN : "";
        any = true;
        if (before) last = undefined;
        return { raw, family: font.family, before };
      }
      return { raw };
    });
    if (!any) return text;
    const span = (family: string, inside: string) => `<tspan font-family="${escapeXml(family)}">${inside}</tspan>`;
    if (tspan === undefined) return parts.map(({ raw, family, before }) => (family ? before + span(family, raw) : raw)).join("");
    const keep = /\sxml:space\s*=\s*["']preserve/.test(tspan), start = keep ? tspan : tspan.replace(/\sxml:space\s*=\s*("[^"]*"|'[^']*')/, "").replace(/>$/, ' xml:space="preserve">'), end = `</${/^<([^\s>]+)/.exec(tspan)![1]}>`;
    // A style wins over the attribute and over style sheets.
    const other = (family: string) => {
      const tag = start.replace(/\sfont-family\s*=\s*("[^"]*"|'[^']*')/, ""), css = `font-family: '${escapeXml(family)}'`;
      return /\sstyle\s*=\s*"/.test(tag) ? tag.replace(/(\sstyle\s*=\s*")([^"]*)"/, (_, before: string, rules: string) => `${before}${rules.replace(new RegExp(`(^|[;\\s])font-family\\s*:${VALUE}(!\\s*important)?`, "gi"), "$1")};${css}"`) : tag.replace(/>$/, () => ` style="${css}">`);
    };
    // The tag before this text is there already; an empty one draws nothing.
    let inside = "";
    for (let i = 0; i < parts.length;) {
      const { family, before = "" } = parts[i]!;
      let some = "";
      for (const from = i; i < parts.length && parts[i]!.family === family && (i === from || !parts[i]!.before); i++) some += parts[i]!.raw;
      inside += before + (family ? other(family) : start) + some + end;
    }
    if (!keep) inside = trim(inside);
    return `${end}${inside}${tspan}`;
  });
}
/** Spaces as Qt has them in a <tspan>: single ones, none at both ends. `spans` are tags without spaces between them. */
function trim(spans: string): string {
  let space = true;
  const pieces = (spans.match(/<[^>]*>|[^<]+/g) ?? []).map((p) => (p.startsWith("<") ? p : [...p].filter((c) => { const is = /\s/.test(c), keep = !is || !space; space = is; return keep; }).map((c) => (/\s/.test(c) ? " " : c)).join("")));
  for (let i = pieces.length - 1; i >= 0; i--) if (!pieces[i]!.startsWith("<") && pieces[i]) { pieces[i] = pieces[i]!.trimEnd(); if (pieces[i]) break; }
  return pieces.join("");
}

/**
 * Give the text in the SVG files of `copy`, the project that melt renders, its fonts. `dir` holds what it makes. Returns
 * the folder for QT_QPA_FONTDIR; undefined without such text, or without fonts, after a warning.
 */
export async function svgFonts(copy: Element, folder: string, dir: string, log: (line: string) => void): Promise<string | undefined> {
  const files = await svgTexts(copy, folder);
  if (!files.length) return undefined;
  const warning = await noFonts(files);
  if (warning) { log(warning); return undefined; }

  const found = await findFonts(files), fonts = new Set<string>();
  found.warnings.forEach(log);
  // The files of all weights and styles of a family. Qt finds fonts for other scripts by itself in this folder.
  for (const { family, file, color } of new Map([...found.families.values(), ...found.letters.values()].map((f) => [f.family, f])).values()) {
    const all = (await exec("fc-list", ["-f", "%{file}\\n", `:family=${quoted(family)}${color ? "" : ":scalable=true"}`])).stdout.toString().split("\n").filter(Boolean);
    for (const f of [file, ...all.sort()]) fonts.add(f);
  }

  await rm(dir, { recursive: true, force: true });
  const fontDir = join(dir, "fonts");
  await mkdir(fontDir, { recursive: true });
  // Qt looks only for some endings (not .ttc), but goes by what is in a file.
  await Promise.all([...fonts].map((f, i) => symlink(f, join(fontDir, `${String(i).padStart(4, "0")}.ttf`))));
  await Promise.all(files.map(async ({ path, text, producers }, i) => {
    const to = join(dir, `${i}-${basename(path)}`);
    await writeFile(to, absoluteLinks(nameLetters(changeFamilies(text, (list) => found.families.get(list)?.family ?? list), found), dirname(path)));
    for (const p of producers) setProperty(p, "resource", to);
  }));
  return fontDir;
}

/** Draw an SVG file as the engine does in a render, at its own size, on the processor. `dir` holds the files for it. */
export async function drawSvg(engine: Engine, path: string, dir: string, log: (line: string) => void): Promise<{ png: string; width: number; height: number; opaque: boolean }> {
  const root = element("mlt", {}, [element("producer", {}, [property("resource", path)])]), png = join(dir, `${basename(path)}.png`);
  const fonts = await svgFonts(root, dir, join(dir, "text"), log), file = properties(root.children[0] as Element)["resource"]!, drawn = join(dir, "drawn.png"), given = await (await linksIn(dir, "links"))(file);
  const melt = async (name: string, ...args: string[]) => {
    const to = join(dir, `${name}.log`), fd = await open(to, "w");
    try {
      const p = startMelt(engine, args, { log: fd.fd, cwd: dir, decoderThreads: 1, fonts, offscreen: true });
      await new Promise((done, fail) => { p.on("close", done); p.on("error", fail); });
    } finally { await fd.close(); }
    return (await readFile(to, "latin1")).replaceAll("\r", "\n");
  };
  const about = await melt("size", `qimage:${given}`, "out=0", "-consumer", "xml"), [width = 0, height = 0] = ["width", "height"].map((x) => Number(new RegExp(`"meta\\.media\\.${x}">(\\d+)<`).exec(about)?.[1] ?? 0));
  if (!width || !height) throw new MeltorError(`${path} can't be read as an SVG image:\n${lastLines(about, 3)}`);
  const profile = join(dir, "profile");
  await writeFile(profile, Object.entries({ description: "svg", frame_rate_num: 25, frame_rate_den: 1, width, height, progressive: 1, sample_aspect_num: 1, sample_aspect_den: 1, display_aspect_num: width, display_aspect_den: height, colorspace: 709 }).map(([k, v]) => `${k}=${v}\n`).join(""));
  const said = await melt("draw", "-profile", profile, `qimage:${given}`, "out=0", "-consumer", `avformat:${drawn}`, "f=image2", "update=1", "vcodec=png", "pix_fmt=rgba", "mlt_image_format=rgba", "an=1", "real_time=-1");
  if (!existsSync(drawn)) throw new MeltorError(`${path} could not be drawn:\n${lastLines(said, 5)}`);
  await rename(drawn, png);
  const alpha = (await must(`reading ${path}`, engine.ffmpeg, ["-v", "error", ...input(png), "-vf", "alphaextract,format=gray", "-f", "rawvideo", "-"])).stdout;
  return { png, width, height, opaque: alpha.every((a) => a === 255) };
}
