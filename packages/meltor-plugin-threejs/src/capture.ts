import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { SourceMap } from "node:module";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MeltorError, rate, type RenderContext } from "@danielxir96/meltor";
import { Browser, bundleScene, type GraphicsMemory, isSoftware, requireGpu, sceneCache, type SceneFile, withGraphicsMemory } from "@danielxir96/meltor/browser";
import { RUNTIME } from "./runtime.ts";

const TYPES: Record<string, string> = { ".js": "text/javascript", ".html": "text/html", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4" };

/** Draw the scene and write it: all of it as a video, or the frame at `second` as a PNG. */
export async function capture(scene: SceneFile, ctx: RenderContext, options: { out: string; second?: number }): Promise<void> {
  const { width, height } = ctx.output;
  await withGraphicsMemory({ width, height, still: options.second !== undefined, log: ctx.log }, (_, memory) => draw(scene, ctx, options, memory));
}

async function draw(scene: SceneFile, ctx: RenderContext, { out, second }: { out: string; second?: number }, memory: GraphicsMemory): Promise<void> {
  const { output, engine } = ctx, { width, height, alpha } = output, [n, d] = rate(output.fps), executable = ctx.browser(), still = second !== undefined;
  const frames = output.frames!, first = still ? Math.min(frames - 1, Math.max(0, Math.round((second * n) / d))) : 0, count = still ? 1 : frames;
  if (!still) await requireGpu(executable);
  const file = scene.file(ctx), dir = sceneCache(ctx, file, `threejs-${process.pid}`);
  await bundleScene({ scene: file, out: dir, alias: scene.alias(ctx), modules: scene.modules(ctx, fileURLToPath(import.meta.url)) });
  const assets = new Map(scene.assets(ctx)), missing: string[] = [];

  const encoder = spawn(engine.ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", `${n}/${d}`, "-i", "-", ...codec(ctx, still), out], { stdio: ["pipe", "ignore", "pipe"] });
  let encoderError = "";
  encoder.stderr.on("data", (x) => { encoderError += x; });
  encoder.stdin.on("error", () => {});
  const flushed = () => new Promise<void>((done) => {
    const next = () => { encoder.stdin.off("drain", next); encoder.off("close", next); done(); };
    encoder.stdin.once("drain", next);
    encoder.once("close", next);
  });
  const encoded = new Promise<number>((done) => encoder.on("close", (c) => done(c ?? 1)));

  let received = 0, browser: Browser | undefined;
  /** Frames can arrive next to each other and in any order: each waits here until it is the next one. */
  const waiting = new Map<string, Buffer[]>();
  let writing: Promise<void> = Promise.resolve();
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    if (req.method === "POST" && path.startsWith("/frame/")) {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req as AsyncIterable<Buffer>) { chunks.push(chunk); size += chunk.length; }
      if (size !== width * height * 4) throw new MeltorError(`${path} has ${size} bytes`);
      browser?.progress?.(); // Meltor 0.2.7 has no such thing, and waits for ever
      waiting.set(path, chunks);
      await (writing = writing.then(async () => {
        for (let next; (next = waiting.get(`/frame/${first + received}`)); received++) {
          waiting.delete(`/frame/${first + received}`);
          for (const chunk of next) if (!encoder.stdin.write(chunk) && encoder.exitCode === null) await flushed();
        }
      }));
      res.writeHead(encoder.exitCode === null ? 204 : 500).end();
      return;
    }
    if (path === "/") { res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:transparent}</style><body>"); return; }
    if (path === "/favicon.ico") { res.writeHead(204).end(); return; }
    const inPublic = path.startsWith("/public/") ? path.slice(8) : undefined;
    const f = inPublic === undefined ? resolve(join(dir, path)) : assets.get(inPublic);
    if (!f || (inPublic === undefined && relative(dir, f).startsWith(".."))) { missing.push(inPublic ?? path); res.writeHead(404).end(); return; }
    const body = createReadStream(f);
    body.on("error", () => { missing.push(path); if (!res.headersSent) res.writeHead(404); res.end(); });
    body.once("open", () => { res.writeHead(200, { "content-type": TYPES[extname(f).toLowerCase()] ?? "application/octet-stream" }); body.pipe(res); });
  };
  const server = createServer((req, res) => { answer(req, res).catch((e: unknown) => { ctx.log(String(e)); res.writeHead(500).end(); }); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, errors: string[] = [];
  let lost = false;
  browser = await Browser.launch(executable, { stallSeconds: ctx.stallSeconds });
  try {
    const page = await browser.page({ width, height, log: (l, bad) => { if (l.includes("THREE.WebGLRenderer: Context Restored")) lost = true; if (bad) errors.push(l); else if (!/THREE.Clock|deprecated/.test(l)) ctx.log(`[scene] ${l}`); } });
    await page.goto(url);
    const stage = { width, height, fps: n / d, frames, duration: (frames * d) / n, props: scene.options.props ?? {}, alpha: !!alpha };
    await page.evaluate(RUNTIME);
    const renderer = await page.evaluate<string>(`meltor.start(${JSON.stringify(stage)})`);
    if (!still && isSoftware(renderer)) throw new MeltorError(`the scene was drawn without the graphics card (${renderer})`);
    const step = Math.max(1, Math.round(n / d));
    for (let f = first; f < first + count; f += step) {
      await page.evaluate(`meltor.draw(${f}, ${Math.min(step, first + count - f)})`);
      memory.check();
      if (lost) throw new MeltorError("the graphics card ran out of memory and the picture was lost. Close other programs that use it");
      if (!still && Math.floor(((f + step) / frames) * 4) > Math.floor((f / frames) * 4) && f + step < frames) ctx.log(`${Math.round(((f + step) / frames) * 100)} %`);
    }
    if (missing.length) throw new MeltorError(`files not found: ${[...new Set(missing)].join(", ")}${scene.options.assets ? " (listed in `assets`?)" : ""}`);
    await memory.settle();
    encoder.stdin.end();
    if (await encoded) throw new MeltorError(`encoding failed: ${encoderError.trim()}`);
    if (received !== count) throw new MeltorError(`${received} of ${count} frames arrived`);
    if (errors.length) ctx.log(`the scene printed errors: ${await original(errors[0]!, url, dir)}`);
  } catch (e) {
    encoder.kill("SIGKILL"); // SIGTERM would let it wait for the rest of the frame, for ever, with its place in the graphics card's encoder
    await encoded;
    const text = e instanceof Error ? e.message : String(e);
    throw new MeltorError([await original(text, url, dir), ...(missing.length ? [`files not found: ${[...new Set(missing)].join(", ")}`] : []),
      ...(encoderError ? [encoderError.trim()] : []), ...(errors.length && !text.includes(errors[0]!) ? [`the page also said: ${await original(errors[0]!, url, dir)}`] : [])].join("\n"));
  } finally {
    await browser.close();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function codec({ output, video }: RenderContext, still: boolean): string[] {
  if (still) return ["-vf", `vflip${output.alpha ? ",unpremultiply=inplace=1" : ",format=rgb24"}`, "-frames:v", "1", "-f", "image2", "-c:v", "png"];
  const tags = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];
  if (output.alpha) return ["-vf", "vflip,unpremultiply=inplace=1,scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le", "-c:v", "prores_ks", "-profile:v", "4444", ...tags];
  // For an HLG video this file is only a step on the way, so it keeps all the colour detail; for an SDR one it is used as it is.
  const [pixels, qp] = video.color === "hlg" ? ["yuv444p", "8"] : ["yuv420p", "14"];
  return ["-vf", `vflip,scale=out_color_matrix=bt709:out_range=tv,format=${pixels}`, "-c:v", "hevc_nvenc", "-preset", "p4", "-rc", "constqp", "-qp", qp, "-g", "60", "-tag:v", "hvc1", ...tags];
}

/** Turn places in the bundle into places in the user's files. */
async function original(text: string, url: string, dir: string): Promise<string> {
  const at = new RegExp(`${url}scene\\.js(?:\\?[^:]*)?:(\\d+):(\\d+)`, "g");
  if (!at.test(text)) return text;
  try {
    const code = await readFile(join(dir, "scene.js"), "utf8"), map = new SourceMap(JSON.parse(Buffer.from(code.slice(code.lastIndexOf("base64,") + 7), "base64").toString()));
    return text.replace(at, (all, line: string, column: string) => {
      const e = map.findEntry(Number(line) - 1, Number(column) - 1);
      return "originalSource" in e && e.originalSource ? `${resolve(dirname(join(dir, "scene.js")), e.originalSource)}:${e.originalLine + 1}:${e.originalColumn + 1}` : all;
    }).split("\n").slice(0, 8).join("\n");
  } catch { return text; }
}
