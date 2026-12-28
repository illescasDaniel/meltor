/**
 * Plain names for melt. MLT reads a ? or a % in the name of a project as part of a web address, = as a property, and % in
 * the name of a picture as a number to fill in. So in the copy of a project that melt gets, a file with such a name, or in a
 * folder with one, is a link in the work folder. melt runs in that folder, so not even its own path matters.
 */
import { existsSync } from "node:fs";
import { mkdir, rm, symlink } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { type Element, elements, properties, setProperty, walk } from "./xml.ts";

const SPECIAL = /[%?=#]/;
/** Properties with the name of a file. */
const FILES = ["resource", "warp_resource", "av.file"];

/** A file name that means nothing else to melt. */
export const plain = (name: string): string => name.replace(/[%?=#:]/g, "-");

/** Gives plain paths, which work for a melt that runs in `cwd`. The links go into its folder `name`, which is emptied first. */
export async function linksIn(cwd: string, name: string): Promise<(path: string) => Promise<string>> {
  const dir = join(cwd, name), known = new Map<string, string>();
  await rm(dir, { recursive: true, force: true });
  const link = async (to: string, ending: string): Promise<string> => {
    let made = known.get(to);
    if (!made) {
      known.set(to, made = `${known.size}${SPECIAL.test(ending) ? "" : ending}`);
      await mkdir(dir, { recursive: true });
      await symlink(to, join(dir, made));
    }
    return `/proc/self/cwd/${name}/${made}`;
  };
  // Mostly a link to the folder: an SVG file finds the pictures next to it then.
  return async (path) => (!SPECIAL.test(path) ? path : SPECIAL.test(basename(path)) && existsSync(path) ? link(path, extname(path)) : SPECIAL.test(dirname(path)) ? `${await link(dirname(path), "")}/${basename(path)}` : path);
}

/** The copy that melt gets: `copy` with links where a path needs one. `folder`: where relative paths start. */
export async function withLinks(copy: Element, folder: string, cwd: string, name: string): Promise<Element> {
  const linked = structuredClone(copy), root = resolve(folder, copy.attrs["root"] ?? ""), link = await linksIn(cwd, name);
  for (const e of walk(linked)) {
    if (!elements(e, "property").length) continue;
    const props = properties(e);
    for (const k of FILES) {
      const v = props[k];
      if (!v) continue;
      // "2:clip.mp4": a speed before the name.
      const speed = props["mlt_service"] === "timewarp" && k === "resource" ? /^[\d.-]+:/.exec(v)?.[0] ?? "" : "", path = resolve(root, v.slice(speed.length)), image = /^(qimage|pixbuf)$/.test(props["mlt_service"] ?? "");
      if (SPECIAL.test(path) && (existsSync(path) || (image && existsSync(dirname(path))))) setProperty(e, k, speed + await link(path));
    }
  }
  return linked;
}
