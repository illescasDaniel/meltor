/** Reads a page before it is drawn: which files it uses, and its module scripts, bundled. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MeltorError, type PlanContext } from "@danielxir96/meltor";
import { bundleScene, type SceneFile, type SceneMeta } from "@danielxir96/meltor/browser";

/** Where the server has the page's own files. Their real place comes after it, so that `../fonts/x.woff2` works. */
export const FILES = "/@files";

export interface PageFiles {
  /** Every local file the page can load, node packages included. */
  files: Set<string>;
  /** The .html files as the browser gets them: with the clock, and with bundled modules. */
  html: Map<string, string>;
  /** Addresses of the pictures in them, to load before the start: the browser doesn't tell when one of a style sheet is there. */
  pictures: Set<string>;
}

/** The address of a file for the page. */
export const address = (file: string): string => FILES + file.split("/").map(encodeURIComponent).join("/");

const PAGE = /\.html?$/i, STYLE = /\.css$/i, SCRIPT = /\.[cm]?[jt]sx?$/i;
const text = (file: string): string => readFileSync(file, "utf8");

/** Everything in a text that may be the path of a file: attributes, url(...) and quoted strings. What is no file is left out later. */
export function references(code: string): Set<string> {
  const found = new Set<string>();
  const add = (s: string): void => {
    if (!s || s.length > 2000) return;
    for (const one of [s, ...(/[\s,]/.test(s) ? s.split(/[\s,]+/) : [])]) // srcset has several
      if (one.length < 500 && !/^([a-z][\w+.-]*:|\/\/|#|\?)/i.test(one)) found.add(one.replace(/[?#].*$/s, ""));
  };
  for (const m of code.matchAll(/\b(?:src|href|poster|srcset|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) add((m[1] ?? m[2] ?? m[3])!.trim());
  for (const m of code.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]*))\s*\)/gi)) add((m[1] ?? m[2] ?? m[3])!.trim());
  // One kind of quote at a time: the apostrophe of a word must not hide the next string.
  for (const strings of [/"((?:[^"\\\n]|\\.)*)"/g, /'((?:[^'\\\n]|\\.)*)'/g, /`((?:[^`\\]|\\.)*)`/g]) for (const m of code.matchAll(strings)) add(m[1]!);
  found.delete("");
  return found;
}

/** Runs `change` on the scripts of a page, not on those in comments. */
const scripts = (code: string, change: (all: string, attributes: string, body: string, at: number) => string): string =>
  code.replace(/<!--[\s\S]*?-->|<script\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)<\/script\s*>/gi, (all: string, attributes: string | undefined, body: string, at: number) => attributes === undefined ? all : change(all, attributes, body, at));
const attribute = (attributes: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attributes);
  return m ? m[1] ?? m[2] ?? m[3] : undefined;
};

/** With `out`, the bundled modules are written there, and the pages load them from `/.meltor/`. */
export async function readPage(scene: SceneFile, ctx: PlanContext, out?: string): Promise<PageFiles> {
  const start = scene.file(ctx), assets = new Map(scene.assets(ctx)), alias = scene.alias(ctx), modules = scene.modules(ctx, fileURLToPath(import.meta.url));
  if (!existsSync(start)) throw new MeltorError(`the page ${start} does not exist`);
  if (!PAGE.test(start)) throw new MeltorError(`${start} is not an .html file`);
  const files = new Set<string>(), html = new Map<string, string>(), pictures = new Set<string>(), todo: { file: string; page: string }[] = [];
  let bundles = 0;
  /** `base`: the folder relative paths start from. `page`: the page the code runs in. */
  const look = (code: string, base: string, page: string): void => {
    for (const r of references(code)) {
      let path = r;
      try { path = decodeURIComponent(r); } catch { /* not a URL */ }
      const file = path.startsWith("/") ? assets.get(path.slice(1)) : resolve(base, path);
      if (!file || !isFile(file)) continue;
      add(file, page);
      if (typeOf(file).startsWith("image/") && !isAnimated(file, readFileSync(file))) pictures.add(path.startsWith("/") ? path.split("/").map(encodeURIComponent).join("/") : address(file));
    }
  };
  const add = (file: string, page: string): void => { if (!files.has(file)) { files.add(file); todo.push({ file, page }); } };
  add(start, start);
  for (let next; (next = todo.shift());) {
    const { file, page } = next, dir = dirname(file);
    if (STYLE.test(file)) { const css = text(file); noRandom(css, file); look(css, dir, page); }
    else if (/\.svg$/i.test(file)) look(text(file), dir, page);
    else if (SCRIPT.test(file)) { if (!file.includes("/node_modules/")) look(text(file), dirname(page), page); }
    else if (PAGE.test(file)) {
      const code = text(file), found: { entry: string; name: string }[] = [];
      for (const [, css] of code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style/gi)) noRandom(css!, file);
      const changed = scripts(code, (all, attributes, body, at) => {
        if (attribute(attributes, "type")?.toLowerCase() !== "module") return all;
        const src = attribute(attributes, "src"), name = String(bundles++);
        if (src !== undefined && /^([a-z][\w+.-]*:|\/\/)/i.test(src)) return all; // the browser refuses it, with a message
        const local = src?.startsWith("/") ? assets.get(src.slice(1)) ?? src : src && (/^\.{1,2}\//.test(src) ? src : `./${src}`);
        // As many lines before it as in the page: messages then have the right line.
        const above = code.slice(0, at + all.indexOf(">") + 1).split("\n").length - 1;
        found.push({ name, entry: "\n".repeat(above) + (local === undefined ? body : `import ${JSON.stringify(local)};`) });
        return `<script type="module" src="/.meltor/${name}/scene.js"></script>${"\n".repeat(all.split("\n").length - 1)}`;
      });
      // Before everything else of the page, and in the first line, so that the numbers of the lines stay.
      html.set(file, changed.replace(/^(\s*(?:<!doctype[^>]*>)?)/i, '$1<script src="/.meltor/clock.js"></script>'));
      look(scripts(code, (all, attributes) => attribute(attributes, "type")?.toLowerCase() === "module" ? "" : all), dir, file);
      for (const { entry, name } of found) {
        const bundle = await bundleScene({ scene: file, entry, alias, modules, ...(out ? { out: join(out, name) } : {}) })
          .catch((e: unknown) => { throw e instanceof Error ? new MeltorError(e.message.replaceAll(join(dir, "meltor-entry.ts"), file)) : e; });
        look(entry, dir, file);
        for (const f of bundle.files) add(f, file);
        // Style sheets that a script imports.
        if (out && existsSync(join(out, name, "scene.css"))) html.set(file, `${html.get(file)}<link rel="stylesheet" href="/.meltor/${name}/scene.css">`);
      }
    }
  }
  return { files, html, pictures };
}

const isFile = (f: string): boolean => { try { return statSync(f).isFile(); } catch { return false; } };

function noRandom(css: string, file: string): void {
  if (/[\s:,(*/+-]random(-item)?\(/.test(css.replace(/\/\*[\s\S]*?\*\//g, ""))) throw new MeltorError(`${file} uses random() of CSS, which is different in each tab and render. Set a custom property from a script instead: Math.random() always gives the same numbers`);
}

/** `<meta name="meltor" content="duration=4, width=1920, height=1080, alpha">` */
export function readMeta(file: string): SceneMeta {
  const meta: Record<string, number | boolean> = {};
  if (!existsSync(file)) throw new MeltorError(`the page ${file} does not exist`);
  for (const [tag] of text(file).replace(/<!--[\s\S]*?-->/g, "").matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^"'>])*>/gi)) {
    if (attribute(tag, "name")?.toLowerCase() !== "meltor") continue;
    for (const part of (attribute(tag, "content") ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
      const [key = "", value] = part.split("=").map((p) => p.trim()), number = Number(value);
      if (key === "alpha" && (value === undefined || /^(true|false)$/.test(value))) meta[key] = value !== "false";
      else if (["duration", "width", "height"].includes(key) && value && number > 0) meta[key] = number;
      else throw new MeltorError(`${file}: <meta name="meltor"> has "${part}". It can have duration=4, width=1920, height=1080 and alpha`);
    }
  }
  return meta;
}

const TYPES: Record<string, string> = {
  ".html": "text/html", ".htm": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".txt": "text/plain", ".csv": "text/csv", ".vtt": "text/vtt",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav",
};
export const typeOf = (file: string): string => TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";

/** The browser plays the pictures of <img> and CSS on a clock of its own, which nothing can hold. */
export function isAnimated(file: string, data: Buffer): boolean {
  switch (extname(file).toLowerCase()) {
    case ".gif": { const control = Buffer.from([0x21, 0xf9, 0x04]); return data.indexOf(control, data.indexOf(control) + 1) > 0; }
    case ".png": { const at = data.indexOf("acTL"); return at > 0 && at < data.indexOf("IDAT"); }
    case ".webp": return data.subarray(0, 64).includes("ANIM");
    case ".avif": return data.subarray(4, 12).toString("latin1") === "ftypavis";
    case ".svg": return /<(animate\w*|set)\b|@keyframes/.test(data.toString());
    default: return false;
  }
}

/** Why a file was not served, in words. */
export function whyMissing(url: string, scene: SceneFile): string {
  if (!url.startsWith(`${FILES}/`)) return `"${url}" is not in the \`public\` folder${scene.options.assets ? ", or not listed in `assets`" : ""}`;
  const file = url.slice(FILES.length);
  return isFile(file) ? `${file} exists, but Meltor can't see in the page's code that it is used, so it wouldn't notice a change. Put it in \`public\` and load it as "/${basename(file)}"` : `${file} does not exist`;
}
