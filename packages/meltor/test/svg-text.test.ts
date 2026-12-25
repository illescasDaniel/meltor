/** Text in SVG files: the fonts melt gets, the copies that name them, and the picture the engine's Qt makes of it. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { findEngine } from "../src/engine.ts";
import { startMelt } from "../src/melt.ts";
import { exec, which } from "../src/process.ts";
import { changeFamilies, drawSvg, svgFonts, svgTextWarning } from "../src/svg-text.ts";
import { type Element, element, elements, escapeXml, properties, property, unescapeXml } from "../src/xml.ts";

const svg = (inside: string, attributes = "") => `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"${attributes}>${inside}</svg>`;
const project = (...files: string[]): Element => element("mlt", {}, files.map((f) => element("producer", {}, [property("resource", f), property("mlt_service", "qimage")])));
const resources = (root: Element) => elements(root, "producer").map((p) => properties(p)["resource"]!);

async function folder(t: TestContext, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "meltor-svg-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return dir;
}

test("font families in an SVG file: attributes, style attributes, style sheets, and none", () => {
  const seen: string[] = [], change = (list: string) => { seen.push(list); return `F${seen.length}`; };
  const out = changeFamilies(svg(`<!-- <text font-family="no"> --><style>.a { font-family: "My Font", serif; fill: red } .b{font-family:mono!important}</style>`
    + `<text font-family='"A B", sans-serif'>font-family="text"</text><text style="fill:red;font-family:&quot;C&quot;;x:y">a</text><text font-family="inherit">b</text>`), change);
  assert.deepEqual(seen, [`"My Font", serif`, "mono", `"A B", sans-serif`, `"C"`, "sans-serif"]);
  assert.equal(out, svg(`<!-- <text font-family="no"> --><style>.a { font-family: "F1"; fill: red } .b{font-family: "F2"!important}</style>`
    + `<text font-family="F3">font-family="text"</text><text style="fill:red;font-family: 'F4';x:y">a</text><text font-family="inherit">b</text>`, ` font-family="F5"`));
  const drawn = svg(`<font><font-face font-family="Mine"/></font><text font-family="Mine">a</text>`, ` font-family="serif"`);
  assert.equal(changeFamilies(drawn, () => "X"), drawn.replace(`"serif"`, `"X"`));
});

test("the shorthand font: is written out, and what comes after it still wins", () => {
  const style = (css: string) => /<g style="(.*?)"/.exec(changeFamilies(svg(`<g style="${escapeXml(css)}"/>`), (list) => `<${list}>`))![1]!;
  const parts = (s: string, v: string, w: string, size: string, family: string) => `font-style: ${s}; font-variant: ${v}; font-weight: ${w}; font-size: ${size}; font-family: '${family}'`;
  for (const [css, expected] of [
    ["font:60px serif", parts("normal", "normal", "normal", "60px", "<serif>")],
    ["fill:red;font: italic small-caps 700 condensed 1.5em/1.2 'A B', \"C;D\", serif ;x:y", `fill:red;${parts("italic", "normal", "700", "1.5em", "<'A B', \"C;D\", serif>").replace("font-variant: normal", "font-variant: small-caps")};x:y`],
    ["FONT: bold 12pt / 14pt'A'", parts("normal", "normal", "bold", "12pt", "<'A'>")],
    ["font: oblique 10deg x-large Noto Sans", parts("oblique", "normal", "normal", "x-large", "<Noto Sans>")],
    ["font: 80% serif; font-weight: 900; font-family: mono", `${parts("normal", "normal", "normal", "80%", "<serif>")}; font-weight: 900; font-family: '<mono>'`],
    ["font: 9px a !important; x: y", "font-style: normal !important; font-variant: normal !important; font-weight: normal !important; font-size: 9px !important; font-family: '<a>'!important; x: y"],
    ...["font: caption", "font: inherit", "font:60px", "font: bold serif", "font: 60 serif", "font: 700 serif", "font: wrong 60px serif", "font: var(--f)", "my-font: 60px serif"].map((s) => [s, s] as const),
  ] as const) assert.equal(unescapeXml(style(css)), expected, css);
  const sheet = (css: string) => changeFamilies(svg(`<style>${css}</style>`, " font-family='x'"), (list) => list);
  assert.match(sheet(".a{font:bold 9px serif}.b{fill:red}"), /<style>\.a\{font-style: normal; .*font-weight: bold; font-size: 9px; font-family: ?serif\}\.b\{fill:red\}</);
  assert.match(sheet("<![CDATA[.a > .b { font: 9px/2 \"A\", b }]]>"), /<!\[CDATA\[\.a > \.b \{ font-style.*font-size: 9px; font-family: "A", b ?\}\]\]>/);
  assert.match(sheet(".a &gt; .b{font: 9px &quot;A&quot;, b}"), /\.a &gt; \.b\{font-style.*font-family: &quot;A&quot;, b\}/);
});

test("without fontconfig there is a warning, only for SVG files with text", async (t) => {
  const dir = await folder(t, { "text.svg": svg("<text>a</text>"), "shape.svg": svg("<!-- <text>a</text> --><rect/>") }), path = process.env["PATH"], lines: string[] = [];
  const both = project("text.svg", "shape.svg");
  process.env["PATH"] = dir;
  try {
    assert.match((await svgTextWarning(both, dir))!, /^warning: fc-match .*text in text\.svg becomes empty boxes/);
    assert.equal(await svgTextWarning(project("shape.svg"), dir), undefined);
    assert.equal(await svgFonts(both, dir, join(dir, "work"), (l) => lines.push(l)), undefined);
  } finally { process.env["PATH"] = path; }
  assert.equal(lines.length, 1);
  assert.deepEqual(resources(both), ["text.svg", "shape.svg"]);
});

const noFonts = !which("fc-match") || !which("fc-list") || !(await exec("fc-match", ["-f", "%{file}", "sans-serif:scalable=true"])).stdout.length ? "needs fontconfig and a font" : false;

test("a render gets copies of the SVG files with text, and their fonts", { skip: noFonts }, async (t) => {
  const dir = await folder(t, { "text.svg": svg(`<image href="a.png"/><image href="data:x"/><text font-family="No Such Font, sans-serif">a</text>`), "shape.svg": svg("<rect/>") });
  const root = project("text.svg", "shape.svg", join(dir, "text.svg")), fonts = await svgFonts(root, dir, join(dir, "work"), assert.fail);
  assert.ok(fonts && (await readdir(fonts)).length);
  const [text, shape, again] = resources(root), copy = await readFile(text!, "utf8"), family = (await exec("fc-match", ["-f", "%{family[0]}", "sans-serif:scalable=true"])).stdout.toString();
  assert.deepEqual([shape, again], ["shape.svg", text]);
  assert.ok(copy.includes(`<text font-family="${family}">`) && copy.includes(`href="${join(dir, "a.png")}"`) && copy.includes(`href="data:x"`), copy);
});

test("the engine draws letters, not boxes", { skip: noFonts }, async (t) => {
  // In a font, i is much narrower than W; the box for a letter without a font always has the same width.
  const line = (letter: string) => svg(`<rect width="640" height="360"/><text x="10" y="200" font-size="60" font-family="sans-serif" fill="#fff">${letter.repeat(8)}</text>`);
  const dir = await folder(t, { "i.svg": line("i"), "W.svg": line("W") }), engine = findEngine(), root = project("i.svg", "W.svg");
  const fonts = await svgFonts(root, dir, join(dir, "work"), assert.fail), platform = process.env["QT_QPA_PLATFORM"];
  await mkdir(join(dir, "out"));
  /** The last column with something white in it. */
  const width = async (file: string, name: string, use: string | undefined): Promise<number> => {
    const png = join(dir, "out", `${name}.png`), log = await open(join(dir, "out", `${name}.log`), "w");
    try {
      const melt = startMelt(engine, ["-profile", "atsc_720p_25", `qimage:${file}`, "out=0", "-consumer", `avformat:${png}`, "f=image2", "vcodec=png", "update=1", "an=1", "real_time=-1"], { log: log.fd, decoderThreads: 1, fonts: use });
      await new Promise((done, fail) => { melt.on("close", done); melt.on("error", fail); });
    } finally { await log.close(); }
    const { stdout } = await exec(engine.ffmpeg, ["-v", "error", "-i", png, "-vf", "format=gray", "-f", "rawvideo", "-"]);
    assert.equal(stdout.length, 1280 * 720, await readFile(join(dir, "out", `${name}.log`), "latin1"));
    let last = 0;
    stdout.forEach((v, i) => { if (v > 128) last = Math.max(last, i % 1280); });
    return last;
  };
  process.env["QT_QPA_PLATFORM"] = "offscreen"; // no display needed
  try {
    const [i, W] = resources(root) as [string, string];
    const [narrow, wide] = await Promise.all([width(i, "i", fonts), width(W, "W", fonts)]);
    assert.ok(narrow > 0 && narrow < wide * 0.6, `i: ${narrow}, W: ${wide}`);
  } finally { if (platform === undefined) delete process.env["QT_QPA_PLATFORM"]; else process.env["QT_QPA_PLATFORM"] = platform; }
});

test("an SVG file as a PNG of its own size, with its transparency", async (t) => {
  const dir = await folder(t, { "a.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="22"><rect width="20" height="22" fill="#c86432"/></svg>`, "b.svg": svg(`<rect width="640" height="360" fill="#204060"/>`), "c.svg": "<svg" }), engine = findEngine();
  const draw = async (name: string) => { const to = join(dir, `${name}-made`); await mkdir(to); return drawSvg(engine, join(dir, name), to, assert.fail); };
  const [a, b] = await Promise.all([draw("a.svg"), draw("b.svg")]);
  assert.deepEqual([a.width, a.height, a.opaque, b.width, b.height, b.opaque], [40, 22, false, 640, 360, true]);
  const pixels = (await exec(engine.ffmpeg, ["-v", "error", "-i", a.png, "-vf", "format=rgba", "-f", "rawvideo", "-"])).stdout;
  assert.deepEqual([[...pixels.subarray(0, 4)], pixels[39 * 4 + 3], pixels.length], [[200, 100, 50, 255], 0, 40 * 22 * 4]);
  await assert.rejects(draw("c.svg"), /c\.svg can't be read as an SVG image/);
});
