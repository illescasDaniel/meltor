/**
 * Keeps wrong pictures out when the graphics memory is full. Chrome then leaves out parts of a page, such as a blur or a layer,
 * and says nothing: no error, no lost context, no message. So the free memory is read from nvidia-smi before and while a scene
 * is drawn, and what was drawn with too little of it is thrown away.
 */
import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { MeltorError } from "../errors.ts";
import { start } from "../process.ts";

/**
 * Milliseconds between two readings. Memory can be short for a few milliseconds only, and the picture is wrong all the same: with a
 * reading every 20 ms that went unseen now and then. Every 2 ms costs nvidia-smi 9 % of one processor core.
 */
const EVERY = 2;
const MEGAPIXEL = 1e6;

/**
 * With less than this free (MiB), pictures can be wrong. The driver refuses a large piece while it says that more is left. Measured on an
 * RTX 4070 laptop with a page full of effects: wrong pictures with up to 620 MiB left in 4K and 441 in 1080p. The rest is a reserve.
 */
export const leastFree = (width: number, height: number): number => Math.round(400 + (100 * width * height) / MEGAPIXEL);
/** What a page without large effects takes (MiB), with the browser around it. Pages with them take more: that is seen while they are drawn. */
export const pagesNeed = (pages: number, width: number, height: number): number => Math.round(180 + (90 * width * height) / MEGAPIXEL + 120 * pages);

/** nvidia-smi, which prints the free memory again and again. */
class Readings {
  free = NaN;
  least = Infinity;
  onRead = (): void => {};
  ended = false;
  readonly #child: ChildProcess;
  readonly #waiting = new Set<{ left: number; done(): void }>();

  private constructor() {
    this.#child = start("nvidia-smi", ["-i", "0", "--query-gpu=memory.free", "--format=csv,noheader,nounits", `--loop-ms=${EVERY}`], { stdio: ["ignore", "pipe", "ignore"] });
    createInterface({ input: this.#child.stdout! }).on("line", (line) => {
      const free = parseInt(line, 10);
      if (Number.isNaN(free)) return;
      [this.free, this.least] = [free, Math.min(this.least, free)];
      for (const w of this.#waiting) if (!--w.left) { this.#waiting.delete(w); w.done(); }
      this.onRead();
    });
    const end = (): void => { this.ended = true; for (const w of this.#waiting) w.done(); this.#waiting.clear(); };
    this.#child.on("error", end);
    this.#child.on("close", end);
  }

  /** undefined without nvidia-smi, or if it doesn't answer: then nothing is checked. */
  static async open(): Promise<Readings | undefined> {
    const r = new Readings();
    await r.next(1);
    if (!Number.isNaN(r.free)) return r;
    r.close();
    return undefined;
  }
  /** The second line from now is one that was read after now. */
  async next(lines = 2): Promise<number> {
    if (!this.ended) await new Promise<void>((done) => {
      const w = { left: lines, done: () => { clearTimeout(late); done(); } }, late = setTimeout(() => { this.#waiting.delete(w); done(); }, 5000);
      this.#waiting.add(w);
    });
    return this.free;
  }
  close(): void { this.#child.kill(); }
}

/** Thrown by check(). A plugin may put it into an error of its own, so it is known by its text. */
const STOP = "stopped: too little graphics memory";

/** What a scene that is being drawn asks. */
export interface GraphicsMemory {
  /** Stops the drawing if there was too little memory at any time since it started. Costs nothing: call it often. */
  check(): void;
  /** The same, with a reading that is newer than this call. Before the browser closes, when all is drawn. */
  settle(): Promise<void>;
  /** Called at once when there is too little, for a drawing that can't call check(). */
  onLow(stop: () => void): void;
}
const UNKNOWN: GraphicsMemory = { check() {}, async settle() {}, onLow() {} };

export interface GraphicsMemoryOptions {
  width: number;
  height: number;
  /** Browser pages that draw at the same time, at most. Fewer are used when memory is short. Default: 1. */
  pages?: number;
  /** One picture to look at: it is made in any case, with a warning when parts may be missing. */
  still?: boolean;
  /** Seconds to wait for other programs to give memory back. Default: 30. */
  patience?: number;
  log(line: string): void;
}

/**
 * Draws a scene, and answers only with pictures that were drawn with enough graphics memory. `draw` gets how many pages to use, and must
 * be able to start over: if memory ran short, it is called once more, with one page. After that it is an error.
 */
export async function withGraphicsMemory<T>({ width, height, pages = 1, still = false, patience = 30, log }: GraphicsMemoryOptions, draw: (pages: number, memory: GraphicsMemory) => Promise<T>): Promise<T> {
  const readings = await Readings.open();
  if (!readings) return draw(pages, UNKNOWN);
  const least = leastFree(width, height), need = (n: number): number => pagesNeed(n, width, height) + least;
  const advice = "Close other programs that use the graphics card, or make the picture smaller";
  try {
    for (let most = pages, again = false; ; most = 1, again = true) {
      let free = await readings.next();
      if (!still && free < need(1)) {
        log(`waiting for graphics memory: ${free} MiB are free, ${need(1)} are needed`);
        for (const end = Date.now() + patience * 1000; free < need(1) && !readings.ended && Date.now() < end;) free = await readings.next();
        if (free < need(1) && !readings.ended) throw new MeltorError(`too little graphics memory: ${free} MiB are free, and drawing ${width}x${height} needs at least ${need(1)}. Parts of the picture would be missing. ${advice}`);
      }
      let n = most;
      while (n > 1 && free < need(n)) n--;
      if (n < most) log(`${free} MiB of graphics memory free: drawing with ${n} page${n > 1 ? "s" : ""} instead of ${most}`);

      let stop = (): void => {};
      const low = (): boolean => readings.least < least;
      readings.least = Infinity;
      readings.onRead = () => { if (low() && !still) stop(); };
      const check = (): void => { if (low() && !still) throw new MeltorError(STOP); };
      try {
        const result = await draw(n, { check, settle: async () => { await readings.next(); check(); }, onLow: (f) => { stop = f; } });
        check();
        if (readings.ended) log("warning: nvidia-smi ended, so the graphics memory was not watched to the end");
        if (low()) log(`warning: only ${readings.least} MiB of graphics memory were free, so parts of this picture may be missing`);
        return result;
      } catch (e) {
        await readings.next(); // a failure can come before the reading that explains it
        // Whatever went wrong with so little memory most likely went wrong because of it.
        if (!low() || still) throw e;
        const text = e instanceof Error ? e.message : String(e), said = text.includes(STOP) ? "" : ` (${text.split("\n")[0]})`;
        const what = `only ${readings.least} MiB of graphics memory were free while it was drawn, and ${least} have to be left or parts of the picture are missing${said}`;
        if (again) throw new MeltorError(`${what}. It was drawn twice. There were ${free} MiB before: this scene needs more than ${Math.max(need(1), free - readings.least + least)}. ${advice}`);
        log(`${what}. Drawing it once more, with one page`);
      } finally { readings.onRead = () => {}; }
    }
  } finally { readings.close(); }
}
