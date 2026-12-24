/** Which browser draws, with the real Remotion and stand-ins for its browser: nothing is drawn. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { findBrowser, type PlanContext } from "@danielxir96/meltor";
import { remotion } from "../src/index.ts";

const modules = join(import.meta.dirname, "../../../node_modules"), start = process.cwd();
let dir = "", meltors: string | undefined;
try { meltors = findBrowser(); } catch { /* the test below is skipped */ }
const skip = meltors && !process.env["MELTOR_BROWSER"] ? false : "needs the browser of meltor setup";

before(async () => { dir = await realpath(await mkdtemp(join(tmpdir(), "meltor-test-"))); });
after(async () => { process.chdir(start); await rm(dir, { recursive: true, force: true }); });

const inputs = (at: string, browser = meltors!) => remotion("scene.jsx").inputs({ dir: at, resolve: (p) => join(at, p), browser: () => browser, log() {} } as Partial<PlanContext> as PlanContext);

test("Remotion's own browser draws if it is there, unless the user chose one", { skip }, async () => {
  const has = join(dir, "has"), without = join(dir, "without");
  for (const at of [has, without]) {
    await mkdir(join(at, "node_modules"), { recursive: true });
    await writeFile(join(at, "scene.jsx"), "export default () => null;");
    await writeFile(join(at, "package.json"), "{}");
  }
  for (const p of ["remotion", "@remotion"]) await symlink(join(modules, p), join(has, "node_modules", p));
  for (const p of ["remotion", "@remotion/renderer", "@remotion/bundler"]) { // one that keeps its browser somewhere else
    await mkdir(join(without, "node_modules", p), { recursive: true });
    await writeFile(join(without, "node_modules", p, "package.json"), JSON.stringify({ name: p, main: "index.js" }));
    await writeFile(join(without, "node_modules", p, "index.js"), "");
  }
  process.chdir(has); // Remotion installs its browser where the command runs
  const { getRevisionInfo } = createRequire(import.meta.url)(join(modules, "@remotion/renderer/dist/browser/BrowserFetcher.js"));
  const own = getRevisionInfo({ chromeMode: "headless-shell", version: null }) as { executablePath: string; folderPath: string };
  assert.match(own.executablePath, /-remotion-v\d/, "this system gets Google's build from Remotion");
  await mkdir(dirname(own.executablePath), { recursive: true });
  await writeFile(own.executablePath, "");
  await writeFile(join(own.folderPath, "../VERSION"), "");

  const files = await inputs(has);
  assert.ok(files.includes(own.executablePath) && !files.includes(meltors!));
  assert.ok((await inputs(has, "/chosen")).includes("/chosen"));
  assert.ok((await inputs(without)).includes(meltors!));
});
