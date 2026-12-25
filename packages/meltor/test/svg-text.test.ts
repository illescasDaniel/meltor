/** Text in SVG files: the fonts melt gets, the copies that name them, and the picture the engine's Qt makes of it. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { findEngine } from "../src/engine.ts";
import { startMelt } from "../src/melt.ts";
import { exec, which } from "../src/process.ts";
import { changeFamilies, svgFonts, svgTextWarning } from "../src/svg-text.ts";
import { type Element, element, elements, properties, property } from "../src/xml.ts";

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
