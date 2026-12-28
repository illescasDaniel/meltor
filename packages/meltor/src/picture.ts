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
/** The name of a file that Meltor made says what is in it (clips.ts); it can be gone. The number at the end is a length, which the timeline has too. Other files can have such a name as well: `made`. */
const MADE = /^(.+-[0-9a-f]{16})(-\d+)?\.(mp4|mov)$/;

/** Pictures that can change without a change here: they depend on fonts, on other files, or on a whole folder. */
const OPEN_FILE = /\.(svgz?|mlt|xml|kdenlive|html?|json|txt|ass|srt)$/i, OPEN_SERVICE = /text|title|pango|subtitle|\.ass$|^timer$|webvfx|glaxnimate|typewriter|xml|consumer|count$/;
const IN_FILE = / ?file [0-9a-f]{32}( [\d.]+)?$/;

type Span = readonly [first: number, last: number];
interface Reader {
  /** The picture, or what is visible of it in `span`. `open`: something in it can change without a change here. */
  read(span?: Span): Promise<{ picture: unknown; open: boolean }>;
}

/**
 * `exact`: for finished pieces, which are used again without another look at them. Files of clips then count by what is in
 * them, not by their name, and large ones also by their time.
 */
async function reader(engine: Engine, root: Element, folder: string, exact: boolean): Promise<Reader> {
  const all = [...walk(root)], byId = new Map(all.filter((e) => e.attrs["id"]).map((e) => [e.attrs["id"], e])), sound = await soundServices(engine), base = root.attrs["root"] ? resolve(root.attrs["root"]) : resolve(folder);
  const files = new Map<string, Promise<string | undefined>>(), file = (p: string) => { let f = files.get(p); if (!f) files.set(p, f = content(resolve(base, p), exact)); return f; };
  /** A path counts as what is in the file. Some services write something before it, such as the speed: "2:clip.mp4". */
  const value = async (v: string): Promise<string> => {
    const name = exact ? null : MADE.exec(basename(v));
    if (name && await made(resolve(base, v))) return name[1]!;
    for (const path of [v, v.slice(v.indexOf(":") + 1)]) if (path && path.length < 4096 && !path.includes("\0")) { const c = await file(path); if (c) return v.slice(0, v.length - path.length) + c; }
    return v;
  };
  const service = async (e: Element, seen: { open: boolean }): Promise<unknown> => {
    const p = properties(e), props: [string, string][] = [], name = p["mlt_service"] ?? "", source = e.tag === "producer" || e.tag === "chain";
    for (const k of Object.keys(p).filter((k) => !LEFT_OUT.test(k)).sort()) props.push([k, await value(p[k]!)]);
    const from = p["resource"] ?? "";
    if (exact && (OPEN_SERVICE.test(name) || OPEN_FILE.test(from) || (source && name !== "color" && name !== "colour" && !IN_FILE.test(props.find(([k]) => k === "resource")?.[1] ?? "")))) seen.open = true;
    return [source ? "producer" : e.tag, name, props, ...(exact ? [e.attrs["in"], e.attrs["out"]] : [])];
  };
  const isSound = (e: Element) => sound.has(`${e.tag} ${properties(e)["mlt_service"]}`);
  /** What a project can also have, but no one here knows how to describe. */
  const unknown = (e: Element, seen: { open: boolean }, ...known: string[]) => { if (elements(e).some((c) => c.tag !== "property" && c.tag !== "filter" && !known.includes(c.tag) && !(c.tag === "properties" && LEFT_OUT.test(c.attrs["name"] ?? "")))) seen.open = true; };
  const filters = async (e: Element, seen: { open: boolean }): Promise<unknown[]> => { const out = []; for (const f of elements(e, "filter")) if (!isSound(f)) out.push([await service(f, seen), f.attrs["in"], f.attrs["out"]]); return out; };
  /** `span`: the part of the timeline that counts, only for the timeline itself and its tracks. Undefined: nothing of this track is in it. */
  const describe = async (e: Element | undefined, seen: { open: boolean }, span?: Span): Promise<unknown> => {
    if (!e) { seen.open = true; return null; }
    if (e.tag === "playlist") {
      const list: unknown[] = [];
      let at = 0;
      for (const c of elements(e)) {
        if (c.tag === "blank") at += Number(c.attrs["length"]);
        if (c.tag !== "entry") continue;
        unknown(c, seen);
        const { in: a = "0", out: b = "0" } = c.attrs, end = at + Number(b) - Number(a);
        if (!Number.isFinite(end) || c.attrs["out"] === undefined) seen.open = true; // times that aren't frames
        if (!span || !(at > span[1] || end < span[0])) { const own = await filters(c, seen); list.push([at, a, b, await describe(byId.get(c.attrs["producer"]), seen), ...(own.length ? [own] : [])]); }
        at = end + 1;
      }
      unknown(e, seen, "entry", "blank");
      return span && !list.length ? undefined : [list, await filters(e, seen)];
    }
    if (e.tag !== "tractor") {
      unknown(e, seen, "link");
      const links = [];
      for (const l of elements(e, "link")) links.push([await service(l, seen), l.attrs["in"], l.attrs["out"]]);
      return [await service(e, seen), await filters(e, seen), ...(links.length ? [links] : [])];
    }
    unknown(e, seen, "track", "transition");
    // Tracks that are only heard, or have nothing in the span, are left out, and the others are counted again.
    const shown: { i: number; track: unknown }[] = [];
    for (const [i, t] of elements(e, "track").entries()) {
      const { hide, in: a, out: b } = t.attrs, from = Number(a ?? 0); // a dissolve has cuts as tracks
      const track = hide === "video" || hide === "both" ? undefined : await describe(byId.get(t.attrs["producer"]), seen, span && [span[0] + from, span[1] + from]);
      if (track !== undefined) shown.push({ i, track: a === undefined && b === undefined ? track : [track, a, b] });
    }
    const number = new Map(shown.map(({ i }, n) => [String(i), n])), joins: unknown[] = [];
    for (const t of elements(e, "transition")) {
      const p = properties(t), [a, b] = [number.get(p["a_track"] ?? ""), number.get(p["b_track"] ?? "")];
      // Something put on a track that is empty in the span still goes through the transition.
      if (!isSound(t) && b !== undefined && (a !== undefined || span)) joins.push([await service(t, seen), a ?? "empty", b, t.attrs["in"], t.attrs["out"]]);
    }
    return [shown.map((s) => s.track), joins, await filters(e, seen)];
  };
  // The bottom layer is black for as long as anything lasts, also sound, so its length says nothing. Unless a project from elsewhere has another one.
  const black = byId.get("black"), background = byId.get("background");
  if (black && background && /^(0|black|#(ff)?000000)$/i.test(properties(black)["resource"] ?? "") && ![black, background].some((e) => elements(e, "filter").length)) byId.set("background", { ...background, children: [] });
  return {
    async read(span) {
      const seen = { open: false }, picture = [elements(root, "profile")[0]?.attrs, await describe(all.findLast((e) => e.tag === "tractor"), seen, span)];
      return { picture, open: seen.open };
    },
  };
}

const hash = (x: unknown): string => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 24);

/** `folder`: where relative paths start. `frames`: the part that is rendered. */
export async function pictureId(engine: Engine, root: Element, folder: string, frames?: Span): Promise<string> {
  const { picture: [profile, timeline] } = await (await reader(engine, root, folder, false)).read() as { picture: [unknown, unknown] };
  return `${VERSION}-${hash([profile, frames ?? null, timeline])}`;
}

/**
 * The same for pieces of the copy that melt gets: what is visible from one frame to another. Undefined where that can change
 * without a change in the project or its files, such as text in a font of the system.
 */
export async function pieceIds(engine: Engine, copy: Element, folder: string): Promise<(span: Span) => Promise<string | undefined>> {
  const r = await reader(engine, copy, folder, true);
  return async (span) => { const { picture, open } = await r.read(span); return open ? undefined : hash([span, picture]); };
}

const heardOnly = new Map<string, Promise<Set<string>>>();
/** Filters and transitions that only change sound ("filter volume"), as MLT describes them. */
function soundServices(engine: Engine): Promise<Set<string>> {
  let found = heardOnly.get(engine.share);
  if (!found) heardOnly.set(engine.share, found = readServices(engine));
  return found;
}
async function readServices(engine: Engine): Promise<Set<string>> {
  const files = (await readdir(engine.share, { recursive: true }).catch(() => [] as string[])).filter((f) => /^[^/]+\/(filter|transition)_[^/]+\.yml$/.test(f)), found = new Set<string>();
  await Promise.all(files.map(async (f) => {
    const text = await readFile(join(engine.share, f), "utf8"), tags = /^tags:\s*\n((?:\s*-.*\n)+)/m.exec(text)?.[1] ?? "", name = /^identifier:\s*["']?([^"'\s#]+)/m.exec(text)?.[1];
    if (/Audio/.test(tags) && !/Video/.test(tags)) found.add(`${/^type:\s*(\w+)/m.exec(text)?.[1]} ${name}`);
  }));
  return found;
}

/** Did Meltor make this file with such a name? Then its record is next to it, or it is gone: a project isn't rendered without its other files. */
const made = async (path: string): Promise<boolean> =>
  await readFile(path.replace(/\.\w+$/, ".json"), "utf8").then((t) => t.includes('"inputs"'), () => false) || !await stat(path).then(() => true, () => false);

/** The size and up to 3 MB of a file: enough to notice another one, also in footage of many GB. `exact`: of larger ones also the time. */
async function content(path: string, exact: boolean): Promise<string | undefined> {
  const s = await stat(path).catch(() => undefined), part = 1 << 20;
  if (!s?.isFile()) return undefined;
  const h = createHash("sha256").update(String(s.size)), f = await open(path);
  try {
    for (const at of s.size <= 3 * part ? [0, part, 2 * part] : [0, Math.floor(s.size / 2), s.size - part]) {
      const b = Buffer.alloc(part), { bytesRead } = await f.read(b, 0, part, at);
      h.update(b.subarray(0, bytesRead));
    }
  } finally { await f.close(); }
  return `file ${h.digest("hex").slice(0, 32)}${exact && s.size > 3 * part ? ` ${s.mtimeMs}` : ""}`;
}

/** FFmpeg's arguments that write the hash into a file. An MP4 has no tags of one's own, so it goes into the comment. */
export const pictureTag = (out: string, id: string): string[] => ["-metadata", extname(out).toLowerCase() === ".mkv" ? `${TAG}=${id}` : `comment=${COMMENT}${id}`];

/** The hash in the tags of a file, if it has one that can be compared. */
export function pictureOf(tags: Record<string, string> = {}): string | undefined {
  const t = Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toUpperCase(), v])), id = t[TAG] ?? (t["COMMENT"]?.startsWith(COMMENT) ? t["COMMENT"].slice(COMMENT.length) : undefined);
  return id?.startsWith(`${VERSION}-`) ? id : undefined;
}
