/** The setup without its large download, and captions of a voice that needs none. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { exec, type PlanContext } from "@danielxir96/meltor";
import { captions } from "../src/index.ts";
import { listen } from "../src/listen.ts";
import { download, installed } from "../src/setup.ts";

let dir = "";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-captions-")); process.env["MELTOR_HOME"] = dir; });
after(() => rm(dir, { recursive: true, force: true }));
const cli = (...args: string[]) => exec(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args]);

test("without the model there is a command to run, which shows the size and asks first", async () => {
  assert.throws(() => installed("large"), /not installed. Run: npx meltor-plugin-captions setup \(/);
  assert.throws(() => installed("small"), /setup --small \(/);
  await assert.rejects(listen(["x.wav"]), /not installed/);
  const r = await cli("setup");
  assert.equal(r.code, 1);
  assert.match(r.stdout.toString(), /2\.4 GB to download/);
  assert.match(r.stderr.toString(), /--yes/);
  assert.match((await cli("setup", "--small")).stdout.toString(), /0\.5 GB to download/);
  assert.deepEqual(await readdir(join(dir, "speech")), []);
});

test("remove deletes only after a yes, and only the models", async () => {
  assert.match((await cli("remove", "--yes")).stdout.toString(), /nothing to remove/);
  await mkdir(join(dir, "speech"), { recursive: true });
  const model = join(dir, "speech/cohere-transcribe-2.0-nano-Q8_0.gguf"), other = join(dir, "speech/mine.gguf");
  await writeFile(model, "x"); await writeFile(other, "x");
  assert.equal((await cli("remove")).code, 1);
  assert.ok(existsSync(model));
  assert.equal((await cli("remove", "--yes")).code, 0);
  assert.ok(!existsSync(model) && existsSync(other));
});

test("only the right file is kept", async () => {
  const data = Buffer.from("0123456789".repeat(1000)), sha256 = createHash("sha256").update(data).digest("hex");
  const server = createServer((_, r) => { r.end(data); }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`, to = join(dir, "file");
  try {
    await assert.rejects(download({ url, bytes: data.length, sha256: "0" }, to, () => {}), /not the expected one/);
    assert.deepEqual((await readdir(dir)).filter((f) => f.startsWith("file")), []);
    await download({ url, bytes: data.length, sha256 }, to, () => {});
    assert.ok(data.equals(await readFile(to)));
  } finally { server.close(); }
});

test("a voice that a plugin made brings its words: no word file, no model, and its own length", async () => {
  const words = [{ text: "Hello", start: 0.1, end: 0.4 }, { text: "Melder.", start: 0.5, end: 0.9 }], folder = join(dir, "words");
  const ctx = { dir, resolve: (p: string) => join(dir, p), video: { width: 1920, height: 1080, fps: [60, 1], color: "sdr" }, log: () => {}, browser: () => "browser" } as unknown as PlanContext;
  const clip = captions({ words, duration: 1.5 }, { folder, names: { melder: "Meltor" }, srt: "a.srt" });
  await clip.prepare!(ctx, () => assert.fail("no graphics card is needed"));
  assert.ok(!existsSync(folder));
  assert.match(await readFile(join(dir, "a.srt"), "utf8"), /Hello Meltor\./);
  assert.equal((await (clip.output as (c: PlanContext) => { frames?: number })(ctx)).frames, 90);
  // Another take of the same sentence has other times: the captions are drawn again.
  assert.notDeepEqual(clip.options, captions({ words: [words[0]!, { ...words[1]!, end: 1 }], duration: 1.5 }, { folder }).options);
  assert.throws(() => captions({ words: [], duration: 1 }), /no times/);
});
