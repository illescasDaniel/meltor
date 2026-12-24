/** What the page draws and sends, without Three.js and FFmpeg: it needs the browser of `meltor setup`. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { findBrowser } from "@danielxir96/meltor";
import { Browser } from "@danielxir96/meltor/browser";
import { RUNTIME } from "../src/runtime.ts";

let executable: string | undefined;
try { executable = findBrowser(); } catch { /* the tests are skipped */ }
const skip = executable ? false : "needs the browser of meltor setup";
const width = 64, height = 36, frames = 40;

/** Frame f is red 5 f, with a green bottom row. */
const SCENES = {
  webgl: `export default ({ canvas }) => { const gl = canvas.getContext("webgl2"); return (t, f) => {
    gl.disable(gl.SCISSOR_TEST); gl.clearColor(f * 5 / 255, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, ${width}, 1); gl.clearColor(0, 1, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }; }`,
  "2d": `export default ({ canvas }) => { const c = canvas.getContext("2d"); return (t, f) => {
    c.fillStyle = "rgb(" + f * 5 + ",0,0)"; c.fillRect(0, 0, ${width}, ${height}); c.fillStyle = "#0F0"; c.fillRect(0, ${height - 1}, ${width}, 1); }; }`,
};

/** The frames as they arrive, or nothing if this machine has no WebGL. */
async function draw(kind: keyof typeof SCENES, status = 204): Promise<{ got: Map<string, Buffer>; workers: { alive: number; all: number } } | undefined> {
  const got = new Map<string, Buffer>(), scene = SCENES[kind];
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(200, { "content-type": req.url === "/scene.js" ? "text/javascript" : "text/html" }).end(req.url === "/scene.js" ? scene : "<!doctype html><body>"); return; }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    got.set(req.url!, Buffer.concat(chunks));
    res.writeHead(status).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const browser = await Browser.launch(executable!);
  try {
    const page = await browser.page({ width, height, log() {} });
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    if (kind === "webgl" && !(await page.evaluate<boolean>(`!!document.createElement("canvas").getContext("webgl2")`))) return undefined;
    await page.evaluate(`{ const count = window.workers = { alive: 0, all: 0 }, Real = Worker;
      window.Worker = class extends Real {
        constructor(...a) { super(...a); count.all++; count.alive++; }
        terminate() { super.terminate(); count.alive--; }
      }; }`);
    await page.evaluate(RUNTIME);
    await page.evaluate(`meltor.start(${JSON.stringify({ width, height, fps: 30, frames, duration: frames / 30, props: {} })})`);
    await page.evaluate(`meltor.draw(0, 5)`);
    await page.evaluate(`meltor.draw(5, ${frames - 5})`);
    return { got, workers: await page.evaluate("workers") };
  } finally { await browser.close(); server.close(); }
}

for (const kind of ["webgl", "2d"] as const) test(`${kind}: every frame arrives once, under its own number`, { skip }, async (t) => {
  const drawn = await draw(kind);
  if (!drawn) return t.skip("no WebGL here");
  const { got, workers } = drawn;
  assert.deepEqual(workers, { alive: 1, all: 3 }, "Chrome keeps what a worker sent until it ends");
  assert.deepEqual([...got.keys()].sort(), Array.from({ length: frames }, (_, f) => `/frame/${f}`).sort());
  for (let f = 0; f < frames; f++) {
    const p: Buffer = got.get(`/frame/${f}`)!;
    assert.equal(p.length, width * height * 4);
    assert.deepEqual([...p.subarray(0, 4)], [0, 255, 0, 255], "the bottom row comes first");
    assert.deepEqual([...p.subarray(-4)], [f * 5, 0, 0, 255]);
  }
});

test("a frame that can't be stored stops the drawing", { skip }, async () => {
  await assert.rejects(draw("2d", 500), /could not store the frame/);
});
