/** Gives the browser the page and its files, and nothing else. The frames come back the same way. */
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { SourceMap } from "node:module";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { MeltorError, type PlanContext } from "@danielxir96/meltor";
import type { SceneFile } from "@danielxir96/meltor/browser";
import { CLOCK } from "./clock.ts";
import { FILES, isAnimated, readPage, typeOf, whyMissing } from "./page.ts";
import { STAGE } from "./stage.ts";

/** Nothing from the network: what is there today may look different tomorrow. */
const POLICY = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:";

export interface PageServer {
  /** One address for each tab. Chrome opens six connections to an address, and frames that wait for their turn keep theirs: with one address, the frame that all wait for could not get through. */
  urls: string[];
  /** Throws if the page asked for a file it can't have. */
  check(): void;
  /** What check() would say. */
  missing(): string[];
  /** Turns places in what the browser got into places in the user's files. */
  original(text: string): Promise<string>;
  close(): void;
}

/** `tabs`: how many will draw. `dir`: an empty folder for the bundled scripts. `frame` stores a frame; false stops the drawing. */
export async function serve(scene: SceneFile, ctx: PlanContext, dir: string, tabs: number, frame: (f: number, pixels: Buffer[]) => Promise<boolean>): Promise<PageServer> {
  const page = await readPage(scene, ctx, dir), assets = new Map(scene.assets(ctx)), missing = new Map<string, string>();
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    const send = (type: string, body: string): void => { res.writeHead(200, { "content-type": `${type}; charset=utf-8`, "content-security-policy": POLICY }).end(body); };
    if (req.method === "POST" && path.startsWith("/.meltor/frame/")) {
      const [f, before, after] = path.slice(15).split("/").map(Number) as [number, number, number], chunks: Buffer[] = [Buffer.alloc(before)];
      for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
      chunks.push(Buffer.alloc(after));
      res.writeHead(await frame(f, chunks) ? 204 : 500).end();
      return;
    }
    if (path === "/") return send("text/html", STAGE.replace("/*pictures*/", () => JSON.stringify([...page.pictures]).slice(1, -1).replaceAll("<", "\\u003c")));
    if (path === "/.meltor/clock.js") return send("text/javascript", CLOCK);
    if (path === "/favicon.ico") { res.writeHead(204).end(); return; }
    let file: string | undefined;
    if (path.startsWith(`${FILES}/`)) { file = resolve(path.slice(FILES.length)); if (!page.files.has(file)) file = undefined; }
    else if (/^\/\.meltor\/\d+\/scene\.(js|css)$/.test(path)) file = join(dir, path.slice(9));
    // Files that a bundled script imports are under /assets/ too, with a hash in their names.
    else file = assets.get(path.slice(1)) ?? (/^\/assets\/[^/]+$/.test(path) ? imported(dir, path) : undefined);
    if (!file || !existsSync(file)) { missing.set(path, `file not found: ${whyMissing(path, scene)}`); res.writeHead(404).end(); return; }
    const html = page.html.get(file);
    if (html !== undefined) return send("text/html", html);
    if (req.headers["sec-fetch-dest"] === "image" && isAnimated(file, readFileSync(file)))
      missing.set(path, `${file} moves by itself, on a clock that Meltor can't hold. ${file.endsWith(".svg") ? "Paste the <svg> into the page" : "Turn it into a video (WebM or MP4) and use <video autoplay loop muted>"}`);
    const { size } = await stat(file), range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ""), from = Number(range?.[1] ?? 0), to = Math.min(size - 1, range?.[2] ? Number(range[2]) : size - 1);
    if (range && from > to) { res.writeHead(416, { "content-range": `bytes */${size}` }).end(); return; }
    const headers = { "content-type": typeOf(file), "content-length": Math.max(0, to - from + 1), "accept-ranges": "bytes", "cache-control": "max-age=3600" };
    res.writeHead(range ? 206 : 200, range ? { ...headers, "content-range": `bytes ${from}-${to}/${size}` } : headers);
    if (!size) { res.end(); return; }
    createReadStream(file, { start: from, end: to }).on("error", () => res.destroy()).pipe(res);
  };
  const servers = Array.from({ length: tabs }, () => createServer((req, res) => { answer(req, res).catch((e: unknown) => { ctx.log(String(e)); if (!res.headersSent) res.writeHead(500); res.end(); }); }));
  const urls = await Promise.all(servers.map(async (server) => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  }));
  /** A script in a page is bundled under this name, in the page's folder. */
  const inPage = (place: string): string => (place.endsWith("/meltor-entry.ts") ? [...page.html.keys()].find((f) => dirname(f) === dirname(place)) ?? place : place);
  return {
    urls,
    missing: () => [...missing.values()],
    check: () => { if (missing.size) throw new MeltorError([...missing.values()].join("\n")); },
    original: async (text) => {
      const maps = new Map<string, SourceMap | undefined>();
      for (const [, n] of text.matchAll(/\/\.meltor\/(\d+)\/scene\.js/g)) if (!maps.has(n!)) maps.set(n!, await sourceMap(join(dir, n!, "scene.js")));
      return text.split("\n").filter((l) => !/^\s+at .*(\/\.meltor\/clock\.js|127\.0\.0\.1:\d+\/:)/.test(l)).slice(0, 8).join("\n").replace(/http:\/\/127\.0\.0\.1:\d+\//g, "/")
        .replace(/\/\.meltor\/(\d+)\/scene\.js:(\d+):(\d+)/g, (all, n: string, line: string, column: string) => {
          const e = maps.get(n)?.findEntry(Number(line) - 1, Number(column) - 1);
          return e && "originalSource" in e && e.originalSource ? `${inPage(resolve(join(dir, n), e.originalSource))}:${e.originalLine + 1}:${e.originalColumn + 1}` : all;
        })
        .replace(/\/@files(\/[^\s:)]*)/g, (_, p: string) => { try { return decodeURIComponent(p); } catch { return p; } });
    },
    close: () => { for (const s of servers) { s.close(); s.closeAllConnections(); } },
  };
}

function imported(dir: string, path: string): string | undefined {
  for (let i = 0; existsSync(join(dir, String(i))); i++) if (existsSync(join(dir, String(i), path))) return join(dir, String(i), path);
  return undefined;
}

async function sourceMap(file: string): Promise<SourceMap | undefined> {
  try { const code = await readFile(file, "utf8"); return new SourceMap(JSON.parse(Buffer.from(code.slice(code.lastIndexOf("base64,") + 7), "base64").toString())); } catch { return undefined; }
}
