/** Which browser draws, with the real Remotion and stand-ins for its browser: nothing is drawn or downloaded. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { findBrowser, type PlanContext } from "@danielxir96/meltor";
import { browserDir } from "../../meltor/src/engine.ts";
import { remotion } from "../src/index.ts";

const modules = join(import.meta.dirname, "../../../node_modules"), start = process.cwd();
let dir = "", meltors = "";
const said: string[] = [];

before(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "meltor-test-")));
  process.env["MELTOR_HOME"] = join(dir, "home");
  delete process.env["MELTOR_BROWSER"];
  const shell = join(browserDir(), "chrome-headless-shell-linux64");
  await mkdir(shell, { recursive: true });
  await writeFile(join(shell, "chrome-headless-shell"), "");
  meltors = findBrowser();
});
after(async () => { process.chdir(start); await rm(dir, { recursive: true, force: true }); });

const inputs = (at: string, browser = meltors) => remotion("scene.jsx").inputs({ dir: at, resolve: (p) => join(at, p), browser: () => browser, log: (l) => { said.push(l); } } as Partial<PlanContext> as PlanContext);

/** A folder with a scene, and a Remotion that is these files. */
async function project(name: string, renderer?: Record<string, string>): Promise<string> {
  const at = join(dir, name);
  await mkdir(join(at, "node_modules"), { recursive: true });
  await writeFile(join(at, "scene.jsx"), "export default () => null;");
  await writeFile(join(at, "package.json"), "{}");
  if (!renderer) for (const p of ["remotion", "@remotion"]) await symlink(join(modules, p), join(at, "node_modules", p));
  else for (const p of ["remotion", "@remotion/renderer", "@remotion/bundler"]) {
    for (const [file, text] of Object.entries({ "package.json": JSON.stringify({ name: p, main: "index.js" }), "index.js": "", ...renderer })) {
      await mkdir(dirname(join(at, "node_modules", p, file)), { recursive: true });
      await writeFile(join(at, "node_modules", p, file), text);
    }
  }
  return at;
}

/** Remotion's functions, with an install that takes no download. */
const stub = (build: string, install: string) => ({
  "browser/BrowserFetcher.js": `const { join } = require("node:path"), { existsSync } = require("node:fs"); exports.getRevisionInfo = () => { const executablePath = join(process.cwd(), "${build}", "shell"); return { executablePath, local: existsSync(executablePath) }; };`,
  "index.js": `exports.ensureBrowser = async () => { ${install} };`,
});
const INSTALL = `const { appendFileSync, mkdirSync } = require("node:fs"); mkdirSync("1.2-remotion-v3", { recursive: true }); appendFileSync("1.2-remotion-v3/shell", "x");`;

test("Remotion's own browser draws if the project has it, unless the user chose one", async () => {
  const has = await project("has");
  process.chdir(has); // Remotion installs its browser where the command runs
  const { getRevisionInfo } = createRequire(import.meta.url)(join(modules, "@remotion/renderer/dist/browser/BrowserFetcher.js"));
  const own = getRevisionInfo({ chromeMode: "headless-shell", version: null }) as { executablePath: string; folderPath: string };
  assert.match(own.executablePath, /-remotion-v\d/, "this system gets Google's build from Remotion");
  await mkdir(dirname(own.executablePath), { recursive: true });
  await writeFile(own.executablePath, "");
  await writeFile(join(own.folderPath, "../VERSION"), "");

  const files = await inputs(has);
  assert.ok(files.includes(own.executablePath) && !files.includes(meltors));
  assert.ok((await inputs(has, "/chosen")).includes("/chosen"));
});

test("if not, Remotion installs it once for all projects", async () => {
  const own = join(dir, "home/browser/remotion/1.2-remotion-v3/shell");
  for (const name of ["one", "two"]) {
    const at = await project(name, stub("1.2-remotion-v3", INSTALL));
    process.chdir(at);
    const [a, b] = await Promise.all([inputs(at), inputs(at)]);
    assert.ok(a.includes(own) && b.includes(own));
  }
  assert.equal(await readFile(own, "utf8"), "x", "installed once");
  assert.equal(said.filter((l) => l.startsWith("downloading")).length, 1);
});

test("Meltor's browser draws if that fails, or if Remotion has no build of its own", async () => {
  said.length = 0;
  const offline = await project("offline", stub("3.4-remotion-v3", `try { return Promise.reject(new Error("no connection: \\nmore")); } finally { await new Promise((r) => setTimeout(r, 20)); }`));
  assert.ok((await inputs(offline)).includes(meltors));
  assert.match(said.join("\n"), /could not be installed \(no connection\)/);
  said.length = 0;
  for (const at of [await project("google", stub("1.2", INSTALL)), await project("moved", {})]) assert.ok((await inputs(at)).includes(meltors));
  assert.deepEqual(said, []);
});
