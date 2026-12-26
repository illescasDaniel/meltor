/** The setup without its large downloads. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { exec } from "@danielxir96/meltor";
import { installed, SPEAKER, tools } from "../src/setup.ts";

let dir = "";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-voice-")); process.env["MELTOR_HOME"] = dir; process.env["HF_HUB_CACHE"] = join(dir, "hub"); delete process.env["MELTOR_VOICE_PYTHON"]; });
after(() => rm(dir, { recursive: true, force: true }));
const cli = (...args: string[]) => exec(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args]);

test("without the model there is a command to run, which shows sizes and asks first", async () => {
  assert.throws(() => installed(), /npx meltor-plugin-voice setup/);
  const r = await cli("setup"), out = r.stdout.toString();
  assert.equal(r.code, 1);
  assert.match(out, /PyTorch: 4\.3 GB to download, 7\.2 GB on disk\n.*VoxCPM2.*: 5\.0 GB\n.*Cohere Transcribe 2, small.*: 0\.5 GB\nIn all 9\.8 GB to download and 12\.7 GB on disk; .* are free/);
  assert.match(out, /only your own voice, or one you have permission for/);
  assert.match(r.stderr, /run it again with --yes/);
  assert.ok(!existsSync(join(dir, "voice"))); // nothing was agreed to
  assert.match((await cli("install")).stderr, /expected setup or remove/);
});

test("an environment from before the first release stays valid, another one doesn't", async () => {
  const env = join(dir, "voice/env"), said = async () => (await cli("setup")).stdout.toString();
  await mkdir(join(env, "bin"), { recursive: true });
  await writeFile(join(env, "bin/python"), "");
  for (const hash of ["9cabcff5c238097ebf0efe24938009563335f1b7fe174e5036b3c91ffc9687d9", "019aeaa1b337fe0808620e16694a05ad1f82f720e5f2630d337bf242940f3711"]) {
    await writeFile(join(env, "meltor-plugin-voice.txt"), hash);
    assert.match(await said(), /Python with PyTorch: already in .*voice\/env\n[^]*In all 5\.5 GB to download/);
  }
  await writeFile(join(env, "meltor-plugin-voice.txt"), "0");
  assert.match(await said(), /PyTorch: 4\.3 GB to download/);
  await rm(join(dir, "voice"), { recursive: true });
});

test("the model in Hugging Face's cache is used, but only a whole one, the best ears are chosen, and remove leaves both", async () => {
  const at = (m: typeof SPEAKER) => join(dir, "hub", `models--${m.repo!.replace("/", "--")}`, "snapshots", m.revision);
  await mkdir(at(SPEAKER), { recursive: true });
  for (const f of SPEAKER.files) { await writeFile(join(at(SPEAKER), f.name), ""); await truncate(join(at(SPEAKER), f.name), f.size); } // empty blocks
  process.env["MELTOR_VOICE_PYTHON"] = process.execPath;
  assert.throws(() => installed(), /only in part/);
  await mkdir(join(dir, "speech"));
  for (const [file, ears] of [["nano-Q8_0", "small"], ["Q8_0", "large"]]) {
    await writeFile(join(dir, `speech/cohere-transcribe-2.0-${file}.gguf`), "");
    assert.deepEqual(installed(), { python: process.execPath, model: at(SPEAKER), ears });
  }
  await truncate(join(at(SPEAKER), "model.safetensors"), 5);
  assert.throws(() => installed(), /only in part/);
  delete process.env["MELTOR_VOICE_PYTHON"];
  await truncate(join(at(SPEAKER), "model.safetensors"), SPEAKER.files.at(-1)!.size);
  await mkdir(join(dir, "voice"));
  await writeFile(join(dir, "voice/x"), "x");
  const lines: string[] = [];
  await tools.remove({ yes: true, log: (l) => lines.push(l) });
  assert.ok(!existsSync(join(dir, "voice")) && existsSync(at(SPEAKER)));
  assert.match(lines.join("\n"), /deleted .*voice\nnot deleted.*hub.*\n.*npx meltor-plugin-speech remove/);
});
