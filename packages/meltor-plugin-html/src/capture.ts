import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { MeltorError, rate, type RenderContext } from "@danielxir96/meltor";
import { Browser, type GraphicsMemory, isSoftware, type Page, requireGpu, sceneCache, type SceneFile, withGraphicsMemory } from "@danielxir96/meltor/browser";
import { address } from "./page.ts";
import { type PageServer, serve } from "./server.ts";

export interface CaptureOptions { out: string; second?: number; tabs: number; scale?: number | undefined }
/** What the page in the browser says about itself. */
interface Started { renderer: string; format: string }

/** Draw the page and write it: all of it as a video, or the frame at `second` as a PNG. */
export async function capture(scene: SceneFile, ctx: RenderContext, options: CaptureOptions): Promise<void> {
  const { width, height } = ctx.output, still = options.second !== undefined;
  await withGraphicsMemory({ width, height, pages: options.tabs, still, log: ctx.log }, (tabs, memory) => draw(scene, ctx, { ...options, tabs }, memory));
}

async function draw(scene: SceneFile, ctx: RenderContext, { out, second, tabs, scale = Math.min(ctx.video.width, ctx.video.height) / 1080 }: CaptureOptions, memory: GraphicsMemory): Promise<void> {
  const { output, engine } = ctx, { width, height, alpha } = output, [n, d] = rate(output.fps), executable = ctx.browser(), still = second !== undefined;
  const frames = output.frames!, first = still ? Math.min(frames - 1, Math.max(0, Math.round((second * n) / d))) : 0, count = still ? 1 : frames;
  if (!still) await requireGpu(executable);
  const file = scene.file(ctx), dir = sceneCache(ctx, file, `html-${process.pid}${still ? "-still" : ""}`), errors: string[] = [];
  let encoder: Encoder | undefined, server: PageServer | undefined, browser: Browser | undefined;
  try {
    const arrived = (f: number, pixels: Buffer[]): Promise<boolean> => { browser?.progress?.(); return encoder!.frame(f - first, pixels); }; // Meltor 0.2.7 has no progress(), and waits for ever
    const from = server = await serve(scene, ctx, dir, Math.min(tabs, count), arrived), chrome = browser = await Browser.launch(executable, { stallSeconds: ctx.stallSeconds });
    const stage = { width, height, fps: n / d, frames, duration: (frames * d) / n, props: scene.options.props ?? {}, alpha: !!alpha };
    const wanted = still || alpha ? "rgba" : ctx.video.color === "hlg" ? "yuv444p" : "yuv420p", url = address(file);
    const open = async (at: string): Promise<Started & { page: Page }> => {
      const page = await chrome.page({ width, height, log: (line, bad) => { if (!bad) ctx.log(`[page] ${line}`); else if (!errors.includes(line)) errors.push(line); } });
      await page.goto(at);
      const started = await page.evaluate<Started>(`meltor.start(${[stage, url, scale, wanted].map((x) => JSON.stringify(x)).join(", ")})`);
      from.check();
      return { ...started, page };
    };
    const opened = await Promise.all(from.urls.map(open)), { renderer, format } = opened[0]!;
    if (!still && isSoftware(renderer)) throw new MeltorError(`the page was drawn without the graphics card (${renderer})`);
    const to = encoder = new Encoder(engine.ffmpeg, ["-f", "rawvideo", "-pix_fmt", format, "-s", `${width}x${height}`, "-r", `${n}/${d}`, "-i", "-", ...codec(ctx, still, format), out]);
    const step = Math.max(opened.length, Math.round(n / d));
    // The way to a late still can take minutes. Each answer in between shows that the page is alive.
    for (let f = 0; f < first; f += 10) await opened[0]!.page.evaluate(`meltor.go(${f})`);
    let done = 0;
    // Each tab goes through all frames, so all are at the same point of the animation, and draws every third or so.
    await Promise.all(opened.map(async ({ page }, tab) => {
      for (let f = first; f < first + count; f += step) {
        const mine = Array.from({ length: Math.min(step, first + count - f) }, (_, i) => f + i).filter((x) => (x - first) % opened.length === tab);
        await page.evaluate(`meltor.draw(${JSON.stringify(mine)})`);
        from.check();
        memory.check();
        const before = Math.floor((done / count) * 4), now = Math.floor(((done += mine.length) / count) * 4);
        if (now > before && now < 4) ctx.log(`${now * 25} %`);
      }
    }));
    await memory.settle();
    await to.end(count);
    if (errors.length) ctx.log(`the page printed errors: ${await server.original(errors[0]!)}`);
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e), why = await server?.original(text) ?? text, said = errors.find((x) => !text.includes(x.split("\n")[0]!));
    throw new MeltorError([why, ...(server?.missing() ?? []).filter((m) => !why.includes(m)), ...(encoder?.said ? [`FFmpeg: ${encoder.said}`] : []), ...(said ? [`the page also said: ${await server!.original(said)}`] : [])].join("\n"));
  } finally {
    await encoder?.kill();
    await browser?.close();
    server?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

export function codec({ output, video }: Pick<RenderContext, "output" | "video">, still: boolean, format: string): string[] {
  if (still) return [...(output.alpha ? [] : ["-vf", "format=rgb24"]), "-frames:v", "1", "-f", "image2", "-c:v", "png"];
  // Without loss, and six times as fast as ProRes: Meltor makes the small file from it.
  if (output.alpha) return ["-c:v", "png", "-compression_level", "1", "-pred", "sub", "-threads", "16", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "rgb", "-color_range", "pc"];
  // For an HLG video this file is only a step on the way, so it keeps all the colour detail; for an SDR one it is used as it is.
  const [pixels, qp] = video.color === "hlg" ? ["yuv444p", "8"] : ["yuv420p", "14"];
  // YUV from the page is Rec.709 already. FFmpeg has to be told, or it takes it for Rec.601 and converts it.
  const filter = format === "rgba" ? `scale=out_color_matrix=bt709:out_range=tv,format=${pixels}` : "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";
  return ["-vf", filter, "-c:v", "hevc_nvenc", "-preset", "p4", "-rc", "constqp", "-qp", qp, "-g", "60", "-tag:v", "hvc1",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];
}

/** FFmpeg, and the frames for it: they come from several tabs, and each waits for its turn. */
export class Encoder {
  readonly #child;
  readonly #closed: Promise<number>;
  readonly #waiting = new Map<number, { pixels: Buffer[]; done(): void }>();
  #next = 0;
  #writing: Promise<void> = Promise.resolve();
  #gone = false;
  said = "";

  constructor(ffmpeg: string, args: string[]) {
    const p = this.#child = spawn(ffmpeg, ["-v", "error", "-y", ...args], { stdio: ["pipe", "ignore", "pipe"] });
    p.stderr.on("data", (x) => { this.said = (this.said + x).trim().slice(-2000); });
    p.stdin.on("error", () => {});
    this.#closed = new Promise((done) => {
      const end = (code: number): void => { this.#gone = true; for (const w of this.#waiting.values()) w.done(); done(code); };
      p.on("error", (e) => { this.said ||= e.message; end(1); });
      p.on("close", (code) => end(code ?? 1));
    });
  }

  /** Answers when FFmpeg has taken the frame, so that a tab that is ahead of the others waits. false: FFmpeg has stopped. */
  async frame(f: number, pixels: Buffer[]): Promise<boolean> {
    if (this.#gone) return false;
    const written = new Promise<void>((done) => { this.#waiting.set(f, { pixels, done }); });
    this.#writing = this.#writing.then(async () => {
      for (let w; !this.#gone && (w = this.#waiting.get(this.#next)); this.#next++) {
        for (const chunk of w.pixels) if (!this.#gone && !this.#child.stdin.write(chunk)) await this.#drained();
        this.#waiting.delete(this.#next);
        w.done();
      }
    });
    await written;
    return !this.#gone;
  }
  #drained(): Promise<void> {
    return new Promise((done) => {
      const next = (): void => { this.#child.stdin.off("drain", next); this.#child.off("close", next); done(); };
      this.#child.stdin.once("drain", next);
      this.#child.once("close", next);
    });
  }

  async end(count: number): Promise<void> {
    this.#child.stdin.end();
    if (await this.#closed) throw new MeltorError("encoding failed");
    if (this.#next !== count) throw new MeltorError(`${this.#next} of ${count} frames arrived`);
  }
  /** Not with SIGTERM: FFmpeg would wait for the rest of the frame first, for ever, and keep its place in the graphics card's encoder. */
  async kill(): Promise<void> { if (!this.#gone) this.#child.kill("SIGKILL"); await this.#closed; }
}
