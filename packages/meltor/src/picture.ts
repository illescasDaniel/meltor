/**
 * What the picture of a project is made from, as a short hash. A render writes it into its file, so that `--replace-sound`
 * notices when the picture would be another one now, also when it has the same number of frames.
 */
import { createHash } from "node:crypto";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import type { Engine } from "./engine.ts";
import { type Element, elements, properties, walk } from "./xml.ts";

/** Raise it when the same project gives another hash. Files with an older one then count as rendered before there was one. */
const VERSION = 1;
const TAG = "MELTOR_PICTURE", COMMENT = "meltor picture ";
/** Decided by the sound, or about the project and not its picture. */
const LEFT_OUT = /^(shotcut:|_|set\.test_audio$|audio_index$|astream$|xml_retain$|mlt_service$|length$|a_track$|b_track$)/;
/** The name of a file that Meltor made says what is in it (clips.ts); it can be gone. The number at the end is a length, which the timeline has too. */
const MADE = /^(.+-[0-9a-f]{16})(-\d+)?\.(mp4|mov)$/;

/** `folder`: where relative paths start. `frames`: the part that is rendered. */
export async function pictureId(engine: Engine, root: Element, folder: string, frames?: readonly [number, number]): Promise<string> {
  const all = [...walk(root)], byId = new Map(all.filter((e) => e.attrs["id"]).map((e) => [e.attrs["id"], e])), sound = await soundServices(engine), base = resolve(folder, root.attrs["root"] || ".");
  const files = new Map<string, Promise<string | undefined>>(), file = (p: string) => { let f = files.get(p); if (!f) files.set(p, f = content(resolve(base, p))); return f; };
  /** A path counts as what is in the file. Some services write something before it, such as the speed: "2:clip.mp4". */
  const value = async (v: string): Promise<string> => {
    const made = MADE.exec(basename(v));
    if (made) return made[1]!;
    for (const path of [v, v.slice(v.indexOf(":") + 1)]) if (path && path.length < 4096 && !path.includes("\0")) { const c = await file(path); if (c) return v.slice(0, v.length - path.length) + c; }
    return v;
  };
  const service = async (e: Element): Promise<unknown> => {
    const p = properties(e), props: [string, string][] = [];
    for (const k of Object.keys(p).filter((k) => !LEFT_OUT.test(k)).sort()) props.push([k, await value(p[k]!)]);
    return [e.tag === "chain" ? "producer" : e.tag, p["mlt_service"] ?? "", props];
  };
  const isSound = (e: Element) => sound.has(`${e.tag} ${properties(e)["mlt_service"]}`);
  const filters = async (e: Element): Promise<unknown[]> => { const out = []; for (const f of elements(e, "filter")) if (!isSound(f)) out.push([await service(f), f.attrs["in"], f.attrs["out"]]); return out; };
  const describe = async (e: Element | undefined): Promise<unknown> => {
    if (!e) return null;
    if (e.tag === "playlist") {
      const list: unknown[] = [];
      let at = 0;
      for (const c of elements(e)) {
        if (c.tag === "blank") at += Number(c.attrs["length"]);
        if (c.tag !== "entry") continue;
        const { in: a = "0", out: b = "0" } = c.attrs;
        list.push([at, a, b, await describe(byId.get(c.attrs["producer"]))]);
        at += Number(b) - Number(a) + 1;
      }
      return [list, await filters(e)];
    }
    if (e.tag !== "tractor") return [await service(e), await filters(e)];
    // Tracks that are only heard are left out, and the others are counted again.
    const seen = elements(e, "track").map((t, i) => ({ t, i })).filter(({ t }) => t.attrs["hide"] !== "video" && t.attrs["hide"] !== "both"), number = new Map(seen.map(({ i }, n) => [String(i), n])), tracks: unknown[] = [], joins: unknown[] = [];
    for (const { t } of seen) tracks.push(await describe(byId.get(t.attrs["producer"])));
    for (const t of elements(e, "transition")) {
      const p = properties(t), [a, b] = [number.get(p["a_track"] ?? ""), number.get(p["b_track"] ?? "")];
      if (!isSound(t) && a !== undefined && b !== undefined) joins.push([await service(t), a, b, t.attrs["in"], t.attrs["out"]]);
    }
    return [tracks, joins, await filters(e)];
  };
  // The bottom layer is black for as long as anything lasts, also sound, so its length says nothing.
  const black = byId.get("black"), background = byId.get("background");
  if (black && background) byId.set("background", { ...background, children: [] });
  const text = JSON.stringify([elements(root, "profile")[0]?.attrs, frames ?? null, await describe(all.findLast((e) => e.tag === "tractor"))]);
  return `${VERSION}-${createHash("sha256").update(text).digest("hex").slice(0, 24)}`;
}

/** Filters and transitions that only change sound ("filter volume"), as MLT describes them. */
async function soundServices(engine: Engine): Promise<Set<string>> {
  const files = (await readdir(engine.share, { recursive: true }).catch(() => [] as string[])).filter((f) => /^[^/]+\/(filter|transition)_[^/]+\.yml$/.test(f)), found = new Set<string>();
  await Promise.all(files.map(async (f) => {
    const text = await readFile(join(engine.share, f), "utf8"), tags = /^tags:\s*\n((?:\s*-.*\n)+)/m.exec(text)?.[1] ?? "", name = /^identifier:\s*["']?([^"'\s#]+)/m.exec(text)?.[1];
    if (/Audio/.test(tags) && !/Video/.test(tags)) found.add(`${/^type:\s*(\w+)/m.exec(text)?.[1]} ${name}`);
  }));
  return found;
}

/** The size and up to 3 MB of a file: enough to notice another one, also in footage of many GB. */
async function content(path: string): Promise<string | undefined> {
  const s = await stat(path).catch(() => undefined), part = 1 << 20;
  if (!s?.isFile()) return undefined;
  const h = createHash("sha256").update(String(s.size)), f = await open(path);
  try {
    for (const at of s.size <= 3 * part ? [0, part, 2 * part] : [0, Math.floor(s.size / 2), s.size - part]) {
      const b = Buffer.alloc(part), { bytesRead } = await f.read(b, 0, part, at);
      h.update(b.subarray(0, bytesRead));
    }
  } finally { await f.close(); }
  return `file ${h.digest("hex").slice(0, 32)}`;
}

/** FFmpeg's arguments that write the hash into a file. An MP4 has no tags of one's own, so it goes into the comment. */
export const pictureTag = (out: string, id: string): string[] => ["-metadata", extname(out).toLowerCase() === ".mkv" ? `${TAG}=${id}` : `comment=${COMMENT}${id}`];

/** The hash in the tags of a file, if it has one that can be compared. */
export function pictureOf(tags: Record<string, string> = {}): string | undefined {
  const t = Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toUpperCase(), v])), id = t[TAG] ?? (t["COMMENT"]?.startsWith(COMMENT) ? t["COMMENT"].slice(COMMENT.length) : undefined);
  return id?.startsWith(`${VERSION}-`) ? id : undefined;
}
