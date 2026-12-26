/** The setup without its large download, and what the command says without a model. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { exec } from "@danielxir96/meltor";
import { installed, listen, setup } from "../src/index.ts";

let dir = "";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-speech-")); process.env["MELTOR_HOME"] = dir; });
after(() => rm(dir, { recursive: true, force: true }));
const cli = (...args: string[]) => exec(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args]);

test("without the model there is a command to run, which shows the size and asks first", async () => {
  assert.throws(() => installed("large"), /not installed. Run: npx meltor-plugin-speech setup \(/);
  assert.throws(() => installed("small"), /setup --small \(/);
  await assert.rejects(listen(["x.wav"]), /not installed/);
  const r = await cli("setup");
  assert.equal(r.code, 1);
  assert.match(r.stdout.toString(), /2\.4 GB to download/);
  assert.match(r.stderr.toString(), /--yes/);
  assert.match((await cli("setup", "--small")).stdout.toString(), /0\.5 GB to download/);
  assert.ok(!existsSync(join(dir, "speech"))); // nothing was agreed to
});

test("after a stopped download the setup says how much is left", async () => {
  const file = join(dir, "speech/cohere-transcribe-2.0-Q8_0.gguf"), lines: string[] = [];
  await mkdir(join(dir, "speech"), { recursive: true });
  await writeFile(`${file}.part`, "");
  await truncate(`${file}.part`, 1_000_000_000);
  await assert.rejects(setup({ log: (l) => lines.push(l), command: "other-plugin" }), /--yes/);
  assert.match(lines.join("\n"), /2\.4 GB to download.*1\.4 GB of it still[^]*npx other-plugin remove/);
  assert.throws(() => installed("large", "other-plugin"), /npx other-plugin setup \(/);
  assert.equal((await cli("remove", "--yes")).code, 0);
  assert.ok(!existsSync(`${file}.part`));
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

test("listen: mistakes show before the model is needed", async () => {
  const says = async (...args: string[]) => { const r = await cli("listen", ...args); assert.equal(r.code, 1); assert.equal(r.stdout.toString(), ""); return r.stderr.toString(); };
  assert.match(await says(), /listen to what/);
  assert.match(await says("a.mov", "--format", "vtt"), /use json, srt, text/);
  assert.match(await says("a.mov", "b.mov", "--format", "srt"), /needs --out/);
  assert.match(await says("a/x.mov", "b/x.wav", "--out", dir), /a\/x\.mov and b\/x\.wav would both be written/);
  assert.match(await says("a.mov", "-"), /- stands alone/);
  assert.match(await says("a.mov#t=5,3"), /ends at 3 s, before it starts/);
  assert.match(await says("a.mov", "--yes"), /--yes is only for setup and remove/);
  assert.match(await says("a.mov"), /not installed\. Run: npx meltor-plugin-speech setup \(/);
});
