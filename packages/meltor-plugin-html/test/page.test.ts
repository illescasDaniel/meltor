/** Which files a page uses, what its picture looks like, and what is said when something is wrong. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { type Clip, type Engine, findEngine, type RenderContext } from "@danielxir96/meltor";
import { SceneFile } from "@danielxir96/meltor/browser";
import { codec } from "../src/capture.ts";
import { html } from "../src/index.ts";
import { isAnimated, readMeta, readPage, references } from "../src/page.ts";
import { at, draw, type Files, folder, height, skip, width } from "./draw.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("references: attributes, url() and strings, whatever the apostrophes around them", () => {
  assert.deepEqual([...references(`<p>Don't <img src="a.png" srcset='b.png 1x, c%20d.png 2x'> it's <use href=e.svg#x> <a href="https://x.org/n.png">
    <style>@import "f.css"; i { background: url(g.png?v=2), url('h.png') }</style><script>fetch(\`j.json\`)</script>`)].filter((f) => /\.\w+$/.test(f)).sort(),
  ["a.png", "b.png", "c%20d.png", "e.svg", "f.css", "g.png", "h.png", "j.json"]);
});

test("the files of a page: through style sheets, scripts, modules and other pages, and nothing else", async (t) => {
  const { dir, ctx, remove } = folder({
    "scenes/page.html": `<!doctype html><link rel=stylesheet href="../css/a.css"><!-- <script type=module>import "gone"</script> --><img src="/logo.png"><iframe src=inner.html></iframe>
      <script src="plain.js"></script><script type="module">import { b } from "./b.ts"; import "tool"; b("x.json");</script>`,
    "scenes/inner.html": "<img src='inner.png'>", "scenes/inner.png": PNG, "scenes/plain.js": "fetch('data.csv')", "scenes/data.csv": "1", "scenes/x.json": "{}", "scenes/unused.png": PNG,
    "scenes/b.ts": "import c from './c.json'; export const b = (x: string): void => { fetch(x); fetch('deep.txt'); c; };", "scenes/c.json": "{}", "scenes/deep.txt": "",
    "css/a.css": "@import 'b.css'; @font-face { font-family: F; src: url(../fonts/f.woff2) }", "css/b.css": "", "fonts/f.woff2": "", "public/logo.png": PNG, "public/other.png": PNG,
    "node_modules/tool/package.json": '{ "name": "tool", "main": "tool.js" }', "node_modules/tool/tool.js": "console.log('unused.png')",
  });
  t.after(remove);
  const { files } = await readPage(new SceneFile("scenes/page.html", {}), ctx), names = [...files].map((f) => relative(dir, f)).filter((f) => !f.endsWith("package.json")).sort();
  assert.deepEqual(names, ["css/a.css", "css/b.css", "fonts/f.woff2", "node_modules/tool/tool.js", "public/logo.png", "scenes/b.ts", "scenes/c.json", "scenes/data.csv", "scenes/deep.txt",
    "scenes/inner.html", "scenes/inner.png", "scenes/page.html", "scenes/plain.js", "scenes/x.json"]);
});

test("length, size and transparency from the page or the options", async (t) => {
  const { dir, ctx, remove } = folder({ "a.html": "<!-- <meta name=meltor content='duration=9'> --><meta name=\"meltor\" content=\"duration=2.5, width=640, height=360, alpha\">", "b.html": "<p>", "c.html": "<meta name=meltor content='length=3'>" });
  t.after(remove);
  assert.deepEqual(readMeta(join(dir, "a.html")), { duration: 2.5, width: 640, height: 360, alpha: true });
  const output = async (...a: Parameters<typeof html>) => { const { output: o } = html(...a); return typeof o === "function" ? o(ctx) : o; };
  assert.deepEqual(await output("a.html"), { width: 640, height: 360, frames: 75, color: "sdr", alpha: true });
  assert.deepEqual(await output("a.html", { alpha: false, duration: 1 }), { width: 640, height: 360, frames: 30, color: "sdr" });
  await assert.rejects(output("b.html"), /has no length/);
  await assert.rejects(output("c.html"), /has "length=3"/);
  await assert.rejects(output("d.html"), /does not exist/);
  assert.throws(() => html("a.html", { scale: 0 }), /scale is 0/);
  assert.deepEqual(html("a.html", { tabs: 2, scale: 1 }).options, { scale: 1 }, "the number of tabs doesn't change the picture");
});

test("pictures that move by themselves are recognised", () => {
  const frame = Buffer.from([0x21, 0xf9, 0x04, 0, 0, 0, 0, 0]);
  assert.equal(isAnimated("a.gif", Buffer.concat([Buffer.from("GIF89a"), frame])), false);
  assert.equal(isAnimated("a.gif", Buffer.concat([Buffer.from("GIF89a"), frame, frame])), true);
  assert.equal(isAnimated("a.png", PNG), false);
  assert.equal(isAnimated("a.svg", Buffer.from("<svg><animate /></svg>")), true);
});

test("transparency: straight colours; without it, white behind the page", { skip }, async () => {
  const page = { "page.html": "<style>:root{color-scheme:dark}body{margin:0}div{height:45px;background:rgb(255 0 0/.5)}</style><div></div>" };
  const clear = (await draw(page, { tabs: [[0]], options: { alpha: true } })).frames.get(0);
  assert.deepEqual(at(clear, 5, 60), [0, 0, 0, 0]);
  const [r, g, b, a] = at(clear, 5, 5);
  assert.ok(r! >= 254 && !g && !b && Math.abs(a! - 128) <= 1, `${[r, g, b, a]}`);
  const light = (await draw({ "page.html": page["page.html"].replace("dark", "light") }, { tabs: [[0]] })).frames.get(0);
  assert.deepEqual(at(light, 5, 60), [255, 255, 255, 255]);
});

test("YUV from the graphics card is Rec.709", { skip }, async (t) => {
  const colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0], [200, 120, 40], [16, 32, 64], [128, 128, 128]];
  const page = { "page.html": `<style>body{margin:0;display:flex}i{width:20px;height:90px}</style>${colours.map((c) => `<i style="background:rgb(${c})"></i>`).join("")}` };
  for (const format of ["yuv420p", "yuv444p"]) {
    const { frames, format: got } = await draw(page, { tabs: [[0]], format });
    if (got === "rgba") return t.skip("no WebGL here");
    const f = frames.get(0)!, all = width * height, half = format === "yuv420p" ? 2 : 1, plane = all / half ** 2;
    assert.equal(f.length, all + 2 * plane);
    for (const [i, c] of colours.entries()) {
      const [r, g, b] = c.map((v) => v / 255) as [number, number, number], y = 0.2126 * r + 0.7152 * g + 0.0722 * b, x = i * 20 + 10, at = Math.floor(40 / half) * (width / half) + Math.floor(x / half);
      const wanted = [16 + 219 * y, 128 + (224 * (b - y)) / 1.8556, 128 + (224 * (r - y)) / 1.5748], real = [f[40 * width + x]!, f[all + at]!, f[all + plane + at]!];
      assert.ok(wanted.every((v, k) => Math.abs(v - real[k]!) <= 0.51), `${format} rgb(${c}): ${real}, not ${wanted}`);
    }
  }
});

test("the page fills the picture to its last column and row, whatever the scale", { skip }, async () => {
  const page = { "page.html": "<style>body{margin:0;background:#000}div{position:fixed;inset:0;background:#fff}</style><div></div>" };
  for (const size of [[642, 362], [362, 642], [640, 360]] as [number, number][]) {
    const f = (await draw(page, { tabs: [[0]], size, scale: Math.min(...size) / 1080 })).frames.get(0)!, [w, h] = size;
    const dark = (x: number, y: number): boolean => f[(y * w + x) * 4]! < 255;
    const edge = [...Array.from({ length: w }, (_, x) => [[x, 0], [x, h - 1]]), ...Array.from({ length: h }, (_, y) => [[0, y], [w - 1, y]])].flat() as [number, number][];
    assert.deepEqual(edge.filter(([x, y]) => dark(x, y)), [], `${size}`);
  }
});

let engine: Engine | undefined;
try { engine = findEngine(); } catch { /* the test is skipped */ }
test("FFmpeg leaves the YUV as it is", { skip: engine ? false : "needs the engine of meltor setup" }, () => {
  for (const [color, format, size] of [["sdr", "yuv420p", 96], ["hlg", "yuv444p", 192]] as const) {
    const video = { width: 8, height: 8, fps: [30, 1] as const, color }, args = codec({ video, output: { ...video, color: "sdr" } } as unknown as Parameters<typeof codec>[0], false, format);
    const input = Buffer.from(Array.from({ length: size }, (_, i) => 20 + i)), nvenc = args.indexOf("-c:v"), tags = args.indexOf("-colorspace");
    const run = (a: string[], stdin: Buffer) => spawnSync(engine!.ffmpeg, ["-v", "error", ...a, "-"], { input: stdin });
    // The encoder of the graphics card, replaced by one without loss.
    const file = run(["-f", "rawvideo", "-pix_fmt", format, "-s", "8x8", "-i", "-", ...args.slice(0, nvenc), "-c:v", "ffv1", ...args.slice(tags), "-f", "nut"], input);
    assert.equal(String(file.stderr), "");
    assert.deepEqual(run(["-f", "nut", "-i", "-", "-f", "rawvideo"], file.stdout).stdout, input, format);
  }
});

test("modules: npm packages, TypeScript, and the pictures and styles they import", { skip }, async () => {
  const { frames } = await draw({
    "page.html": `<!doctype html><style>body{margin:0}</style><div id=d></div><script type="module" src="./main.ts"></script>`,
    "main.ts": `import { colour } from "tool"; import url from "./dot.png"; import "./main.css"; const d = document.getElementById("d") as HTMLElement; d.style.background = colour; const i = new Image(); i.src = url; i.id = "i"; document.body.append(i);`,
    "main.css": "#d{height:45px}#i{display:block;width:160px;height:45px}", "dot.png": PNG, "node_modules/tool/package.json": '{ "name": "tool", "main": "t.js" }', "node_modules/tool/t.js": "export const colour = 'rgb(0,0,255)';",
  }, { tabs: [[0]] });
  assert.deepEqual(at(frames.get(0), 5, 5), [0, 0, 255, 255]);
  assert.deepEqual(at(frames.get(0), 5, 80), [255, 128, 128, 255], "half transparent red on white");
});

test("another plugin can fill in props while it renders, and its files count", { skip: skip || (engine ? false : "needs the engine of meltor setup") }, async (t) => {
  const { dir, ctx, remove } = folder({ "page.html": "<body style='margin:0'><script>document.body.style.background = meltor.props.words?.[0] ?? 'white'</script>", "voice.txt": "red" });
  t.after(remove);
  const page = (words?: string[]): Clip => html("page.html", { duration: 1, assets: [], props: { size: 1, ...(words ? { words } : {}) } }), base = page();
  const captions: Clip = { ...base, options: { size: 1 }, inputs: async (c) => [...await base.inputs(c), c.resolve("voice.txt")],
    still: (s, out, c) => page([readFileSync(c.resolve("voice.txt"), "utf8")]).still!(s, out, c) };
  assert.deepEqual((await captions.inputs(ctx)).slice(0, -2).concat((await captions.inputs(ctx)).at(-1)!).map((f) => relative(dir, f)), ["page.html", "voice.txt"]);
  const output = { width, height, frames: 30, color: "sdr" as const, fps: 30 }, still = async (clip: Clip, name: string): Promise<Buffer> => {
    await clip.still!(0, join(dir, name), Object.assign(ctx, { output, engine: engine! }) as RenderContext);
    return readFileSync(join(dir, name));
  };
  const late = await still(captions, "a.png");
  assert.ok(late.equals(await still(page(["red"]), "b.png")));
  assert.ok(!late.equals(await still(base, "c.png")));
});

const LEFT = /the page went to another address or loaded itself again/;
/** What is wrong with a page → what the message has to say. */
const WRONG: Record<string, [Files, RegExp]> = {
  "a missing picture": [{ "page.html": "<img src=gone.png>" }, /file not found: .*gone\.png does not exist/],
  "a missing file in public": [{ "page.html": "<img src=/gone.png>" }, /"\/gone\.png" is not in the `public` folder/],
  "a file that nothing in the code names": [{ "page.html": "<script>fetch('da' + 'ta.json')</script>", "data.json": "{}" }, /data\.json exists, but Meltor can't see/],
  "a file from the internet": [{ "page.html": "<link rel=stylesheet href='https://example.com/a.css'>" }, /loads https:\/\/example\.com\/a\.css.*save it next to the page/],
  "a script with an error": [{ "page.html": "<p>\n<script>\n  nothing.here = 1;\n</script>" }, /nothing is not defined\n\s+at page\.html:3:/],
  "a script that can't be read": [{ "page.html": "<p>\n<script>\n  let a = ;\n</script>" }, /Unexpected token.*\n\s+at page\.html:3:/],
  "a module with an error": [{ "page.html": "<p>\n\n<script type=module>\n  const a: number = 1;\n  nothing.here = a;\n</script>" }, /nothing is not defined\n\s+at page\.html:5:/],
  "an imported module with an error": [{ "page.html": "<script type=module>import './b.ts'</script>", "b.ts": "type A = 1;\nthrow new Error('no ' + (2 as A));" }, /no 2\n\s+at b\.ts:2:/],
  "a package that is not installed": [{ "page.html": "<p>\n<script type=module>\nimport 'gone-tool'</script>" }, /page\.html:3:8: Could not resolve "gone-tool" \(not installed\? npm install gone-tool\)/],
  "a promise nobody catches": [{ "page.html": "<script>setTimeout(async () => { throw new Error('late') }, 50)</script>" }, /at second 0\.067 \(frame 2\): .*late/],
  "a picture that moves by itself": [{ "page.html": "<img src=a.svg>", "a.svg": '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"><animate attributeName="x" to="9" dur="1s"/></rect></svg>' }, /a\.svg moves by itself.*Paste the <svg>/],
  "random() in CSS": [{ "page.html": "<style>p { width: random(1px, 9px) }</style>" }, /random\(\) of CSS/],
  "a view transition": [{ "page.html": "<script>document.startViewTransition(() => {})</script>" }, /startViewTransition\(\) is not supported/],
  "a dialog": [{ "page.html": "<script>meltor.onFrame(() => alert('hi'))</script>" }, /opened a dialog with alert\(\)/],
  "a page that goes to another one": [{ "page.html": "<script>setTimeout(() => { location.href = 'about:blank' }, 50)</script>" }, LEFT],
  "a page that loads itself again": [{ "page.html": "<script>setTimeout(() => location.reload(), 50)</script>" }, LEFT],
  "a page that loads itself again at once": [{ "page.html": "<script>location.reload()</script>" }, LEFT],
  "a page that follows a link": [{ "page.html": "<a href=b.html>b</a><script>meltor.onFrame(() => document.querySelector('a').click())</script>", "b.html": "<p>" }, LEFT],
  "a page inside without a file": [{ "page.html": "<iframe srcdoc='<p>'></iframe>" }, /<iframe> in a page can only show another \.html file/],
};
for (const [name, [files, message]] of Object.entries(WRONG)) test(`wrong: ${name}`, { skip }, async () => {
  await assert.rejects(draw(files, { tabs: [[0, 3]] }), message);
});

test("a page can write itself anew and jump inside itself: it is still the same page", { skip }, async () => {
  const box = "<body style='margin:0;background:rgb(255,0,0)'>";
  for (const script of [`document.open(); document.write(\`${box}\`); document.close()`, `location.hash = "x"; history.pushState(null, "", "#y"); document.body.style.background = "rgb(255,0,0)"`]) {
    const { frames } = await draw({ "page.html": `<body><script>setTimeout(() => { ${script} }, 50)</script>` }, { tabs: [[0, 6]] });
    assert.deepEqual(at(frames.get(6), 80, 80), [255, 0, 0, 255], script);
  }
});

test("a late still shows its own moment, and a page that hangs ends it", { skip: skip || (engine ? false : "needs the engine of meltor setup") }, async (t) => {
  const { dir, ctx, remove } = folder({ "page.html": "<body style='margin:0'><script>let n = 0; meltor.onFrame((t) => { document.body.style.background = `rgb(${Math.round(t * 30)},0,0)` })</script>", "hang.html": "<script>meltor.onFrame(() => { for (;;); })</script>" });
  t.after(remove);
  const output = { width, height, frames: 90, color: "sdr" as const, fps: 30 }, out = join(dir, "a.png");
  const still = (page: string, s: number) => html(page, { duration: 3, assets: [] }).still!(s, out, Object.assign(ctx, { output, engine: engine!, stallSeconds: 2 }) as RenderContext);
  await still("page.html", 2.5);
  const { stdout } = spawnSync(engine!.ffmpeg, ["-v", "error", "-i", out, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  assert.deepEqual([...stdout.subarray(0, 3)], [75, 0, 0]);
  await assert.rejects(still("hang.html", 0), /no frame and no answer for 2 s\. .*--stall-seconds/);
});
