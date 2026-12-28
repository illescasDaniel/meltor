/**
 * Finished pieces of the picture stay in the work folder, so that a render after a small change, or after one that was
 * stopped, only makes the pieces whose picture is another one now. The name of a piece says all about it: its frames, how it
 * was encoded, and what is visible in it (picture.ts). It gets that name when it is whole.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Engine } from "./engine.ts";
import { pieceIds } from "./picture.ts";
import { VERSION } from "./version.ts";
import type { Element } from "./xml.ts";

export type Span = readonly [first: number, last: number];
interface Kept { span: Span; encode: string; id: string; path: string }
/** The folder in the work folder of a render. */
export const PIECES = "pieces";
/** What a render writes there before a piece is whole. */
const HALF_DONE = /^(\d{4,}(\.attempt\d+)?\.(mp4|log)|list\.txt)$/;
const NAME = /^(\d+)-(\d+)-([0-9a-f]{16})-([0-9a-f]{24})\.mp4$/;

/** What else decides the picture in a piece: the programs that make it and how it is encoded. */
export async function encodeKey(engine: Engine, args: readonly string[]): Promise<string> {
  const version = await readFile(join(engine.dir, "VERSION"), "utf8").catch(() => ""), melt = await stat(engine.melt).then((s) => [s.size, s.mtimeMs], () => []);
  return createHash("sha256").update(JSON.stringify([VERSION, version || engine.dir, melt, args])).digest("hex").slice(0, 16);
}

/**
 * Which of the kept pieces are used and which frames are missing. They have to fit the key frames of a new render, which are
 * `gop` apart from the first frame on, and the ones that are used don't overlap: the longest go first.
 */
export function choosePieces<T extends { span: Span }>(kept: readonly T[], [first, last]: Span, gop: number): { used: T[]; missing: Span[] } {
  const fits = ({ span: [a, b] }: T) => a >= first && b <= last && (a - first) % gop === 0 && (b === last || (b + 1 - first) % gop === 0), used: T[] = [], missing: Span[] = [];
  for (const k of kept.filter(fits).sort((x, y) => (y.span[1] - y.span[0]) - (x.span[1] - x.span[0]) || x.span[0] - y.span[0]))
    if (used.every((u) => k.span[1] < u.span[0] || k.span[0] > u.span[1])) used.push(k);
  used.sort((x, y) => x.span[0] - y.span[0]);
  let at = first;
  for (const { span: [a, b] } of used) { if (a > at) missing.push([at, a - 1]); at = b + 1; }
  if (at <= last) missing.push([at, last]);
  return { used, missing };
}

/** The pieces in one work folder that a render of `copy` with these settings can use, and where it puts new ones. */
export class PieceStore {
  readonly dir: string;
  readonly #work: string;
  readonly #ids: () => ReturnType<typeof pieceIds>;
  readonly #encode: string;
  #known: Awaited<ReturnType<typeof pieceIds>> | undefined;

  constructor(work: string, encode: string, engine: Engine, copy: Element, folder: string) {
    this.dir = join(work, PIECES);
    this.#work = work;
    this.#encode = encode;
    this.#ids = () => pieceIds(engine, copy, folder);
  }

  /**
   * Makes the folder, without the logs of the last render and what it left half done. The work folder lies beside the project,
   * and a project can come from someone else: so a link in place of the folder goes, and only files named like Meltor's own.
   */
  async open(): Promise<void> {
    if (await lstat(this.dir).then((s) => s.isSymbolicLink(), () => false)) await rm(this.dir);
    await mkdir(this.dir, { recursive: true });
    this.#known = await this.#ids();
    for (const f of await readdir(this.dir)) if (HALF_DONE.test(f)) await rm(join(this.dir, f), { force: true });
    for (const f of await readdir(this.#work)) if (f.startsWith("pieces-")) await rm(join(this.#work, f), { recursive: true, force: true }); // what a stopped render of Meltor 0.2.7 or older left
  }

  async #list(): Promise<Kept[]> {
    return (await readdir(this.dir)).flatMap((f) => { const m = NAME.exec(f); return m ? [{ span: [Number(m[1]), Number(m[2])] as const, encode: m[3]!, id: m[4]!, path: join(this.dir, f) }] : []; });
  }

  /** The pieces that show what the project shows now. */
  async current(): Promise<Kept[]> {
    const out: Kept[] = [];
    for (const k of await this.#list()) if (k.encode === this.#encode && k.id === await this.#known!(k.span)) out.push(k);
    return out;
  }

  /** Look at the files of these pieces, before melt reads them. */
  async see(spans: readonly Span[]): Promise<void> { for (const s of spans) await this.#known!(s); }

  /** Keep a finished piece. Returns its new path, or the old one if its files changed while it was made or can change unseen. */
  async keep(span: Span, file: string): Promise<string> {
    const id = await this.#known!(span);
    if (id === undefined || id !== await (await this.#ids())(span)) return file;
    const path = join(this.dir, `${span[0]}-${span[1]}-${this.#encode}-${id}.mp4`);
    await rename(file, path);
    return path;
  }

  /**
   * After a render of `spans`: delete the pieces that can't be used again, because their picture is another one now, those
   * whose frames are all in this render's pieces, and after two weeks those of other settings.
   */
  async tidy(spans: readonly Span[]): Promise<void> {
    const old = Date.now() - 14 * 864e5, mine = new Set(spans.map(String)), covered = ([a, b]: Span) => spans.reduce((at, [x, y]) => (x <= at && y >= at ? y + 1 : at), a) > b; // `spans` in their order
    for (const k of await this.#list()) if (k.encode === this.#encode && !mine.has(String(k.span)) && covered(k.span)) await rm(k.path, { force: true });
    for (const k of await this.#list()) if (k.id !== await this.#known!(k.span) || (k.encode !== this.#encode && await stat(k.path).then((s) => s.mtimeMs < old, () => false))) await rm(k.path, { force: true });
    for (const f of await readdir(this.dir)) if (f.endsWith(".mp4") && HALF_DONE.test(f)) await rm(join(this.dir, f), { force: true });
  }
}

/** All kept pieces in the work folders of the renders below `dir`, whatever they show. */
export async function keptPieces(dir: string): Promise<{ path: string; bytes: number }[]> {
  const out: { path: string; bytes: number }[] = [];
  for (const render of await readdir(dir).catch(() => [] as string[])) for (const f of await readdir(join(dir, render, PIECES)).catch(() => [] as string[])) {
    const path = join(dir, render, PIECES, f);
    if (NAME.test(f)) out.push({ path, bytes: await stat(path).then((s) => s.size, () => 0) });
  }
  return out;
}
