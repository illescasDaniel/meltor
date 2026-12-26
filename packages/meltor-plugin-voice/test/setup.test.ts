/** The setup without its large downloads. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { exec } from "@danielxir96/meltor";
import { download, dropLeftovers, installed, LISTENER, remove, SPEAKER } from "../src/setup.ts";

let dir = "";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-voice-")); process.env["MELTOR_HOME"] = dir; process.env["HF_HUB_CACHE"] = join(dir, "hub"); delete process.env["MELTOR_VOICE_PYTHON"]; });
after(() => rm(dir, { recursive: true, force: true }));
const cli = (...args: string[]) => exec(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args]);

test("a download goes on after an interruption, and only the right file is kept", async () => {
  const data = Buffer.from("0123456789".repeat(20_000)), file = { size: data.length, sha256: createHash("sha256").update(data).digest("hex") }, asked: (string | undefined)[] = [];
  let left = 2, ranges = true;
  const server = createServer((q, r) => {
    const from = ranges ? Number(/bytes=(\d+)-/.exec(q.headers.range ?? "")?.[1] ?? 0) : 0;
    asked.push(q.headers.range);
    r.writeHead(from ? 206 : 200, { "content-length": data.length - from });
    if (left-- > 0) r.write(data.subarray(from, from + 50_000), () => setTimeout(() => r.destroy(), 50)); else r.end(data.subarray(from));
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`, to = join(dir, "a/file"), get = (f = file) => download(url, to, f, () => {}, 1);
  try {
    await get();
    assert.ok(data.equals(await readFile(to)));
    assert.deepEqual(asked, [undefined, "bytes=50000-", "bytes=100000-"]);
    await get();
    assert.equal(asked.length, 3); // it is there
    // A server that can't go on in the middle: from the start.
    await rm(to); await writeFile(`${to}.part`, data.subarray(0, 10)); ranges = false;
    await get();
    assert.ok(data.equals(await readFile(to)));
    await rm(to);
    await assert.rejects(get({ ...file, sha256: "0" }), /not the expected one.*deleted/);
    assert.ok(!existsSync(to) && !existsSync(`${to}.part`));
  } finally { server.close(); }
  await assert.rejects(download(url, to, file, () => {}, 1), /could not download.*run the setup again to go on/);
});

test("without the model there is a command to run, which shows sizes and asks first", async () => {
  assert.throws(() => installed(), /npx meltor-plugin-voice setup/);
  const r = await cli("setup"), out = r.stdout.toString();
  assert.equal(r.code, 1);
  assert.match(out, /PyTorch: 4\.4 GB to download, 7\.5 GB on disk\n.*VoxCPM2.*: 5\.0 GB\n.*Whisper.*: 0\.5 GB\nIn all 9\.8 GB to download and 12\.9 GB on disk; .* are free/);
  assert.match(out, /only your own voice, or one you have permission for/);
  assert.match(r.stderr, /run it again with --yes/);
  assert.ok(!existsSync(join(dir, "voice"))); // nothing was agreed to
  assert.match((await cli("install")).stderr, /expected setup or remove/);
});

test("what uv left when it was stopped is deleted, finished packages stay", async () => {
  const cache = join(dir, "cache");
  await dropLeftovers(cache); // there is none yet
  for (const f of [".tmpA1b2/torch", "archive-v0/x"]) await mkdir(join(cache, f), { recursive: true });
  await writeFile(join(cache, ".lock"), "");
  await dropLeftovers(cache);
  assert.deepEqual((await readdir(cache)).sort(), [".lock", "archive-v0"]);
  await rm(cache, { recursive: true });
});

test("models in Hugging Face's cache are used, but only whole ones, and remove leaves them", async () => {
  const at = (m: typeof SPEAKER) => join(dir, "hub", `models--${m.repo.replace("/", "--")}`, "snapshots", m.revision);
  for (const m of [SPEAKER, LISTENER]) { await mkdir(at(m), { recursive: true }); for (const f of m.files) { await writeFile(join(at(m), f.name), ""); await truncate(join(at(m), f.name), f.size); } } // empty blocks
  process.env["MELTOR_VOICE_PYTHON"] = process.execPath;
  assert.deepEqual(installed(), { python: process.execPath, model: at(SPEAKER), listener: at(LISTENER) });
  await truncate(join(at(SPEAKER), "model.safetensors"), 5);
  assert.throws(() => installed(), /only in part/);
  delete process.env["MELTOR_VOICE_PYTHON"];
  await mkdir(join(dir, "voice"));
  await writeFile(join(dir, "voice/x"), "x");
  const lines: string[] = [];
  await remove({ yes: true, log: (l) => lines.push(l) });
  assert.ok(!existsSync(join(dir, "voice")) && existsSync(at(LISTENER)));
  assert.match(lines.join("\n"), /deleted .*voice\nnot deleted.*hub/);
});
