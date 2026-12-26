/** The setup that plugins with a model in Python share. A script stands in for uv, and a server for the models. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { dropLeftovers, type Model, PythonSetup } from "../src/python.ts";

const kept = { ...process.env }, data = Buffer.from("weights ".repeat(100));
let dir = "", home = "", url = "";
const server = createServer((_, r) => { r.end(data); });
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "meltor-python-")); home = join(dir, "home");
  process.env["MELTOR_HOME"] = home;
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
  const uv = join(home, "python/uv-0.14.0/uv");
  await mkdir(join(uv, ".."), { recursive: true });
  // `uv venv ... <folder>` makes a "Python" that does nothing; everything is written down.
  await writeFile(uv, `#!/bin/sh\necho "$@" >> "${dir}/uv.txt"\nif [ "$1" = venv ]; then for env; do :; done; mkdir -p "$env/bin"; printf '#!/bin/sh\\n' > "$env/bin/python"; chmod +x "$env/bin/python"; fi\n`);
  await chmod(uv, 0o755);
});
after(async () => { process.env = kept; server.close(); await rm(dir, { recursive: true, force: true }); });

const file = (name: string) => ({ name, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), url });
const plugin = async (name: string, packages: string[], more: Partial<Model> = {}) => {
  const requirements = join(dir, `${name}-${packages.length}.txt`);
  await writeFile(requirements, `# made\n${packages.map((p) => `${p}==1 --hash=sha256:00 # 1000000000`).join("\n")}\n`);
  const model: Model = { folder: "m", what: "A model", revision: "12345678", files: [file("a")], ...more };
  return new PythonSetup({ command: `plugin-${name}`, what: name, folder: name, python: "3.12.1", requirements, disk: 1_000_000, test: "", models: [model], notice: "Be good.", stays: "", variable: "NOT_SET" });
};
const asked = async () => { const s = await readFile(join(dir, "uv.txt"), "utf8").catch(() => ""); await rm(join(dir, "uv.txt"), { force: true }); return s; };
const setup = async (p: PythonSetup, what: "setup" | "remove" = "setup") => { const lines: string[] = []; await p[what]({ yes: true, log: (l) => lines.push(l) }); return lines.join("\n"); };

test("the second plugin downloads only its own packages, and the last one that goes takes the shared folder", async () => {
  const a = await plugin("one", ["torch", "a"]), b = await plugin("two", ["torch", "b", "c"]);
  assert.match(await setup(a), /Python 3\.12\.1 with PyTorch: 2\.1 GB to download[^]*A model: 0 MB[^]*Be good\.[^]*one is ready/);
  assert.match(await asked(), /venv .*\npip install .*--no-deps --require-hashes/);
  assert.match(await setup(b), /with PyTorch: 2\.0 GB to download, .*another plugin has the rest/);
  assert.deepEqual(a.installed(), { python: join(home, "one/env/bin/python"), models: [join(home, "one/models/m-12345678")] });
  await asked();
  assert.match(await setup(a, "remove"), /deleted .*one$/);
  assert.match(await asked(), /^cache clean --quiet a\n$/);
  assert.ok(existsSync(join(home, "python")) && b.installed());
  // Another version of a plugin: its environment is made again, and what it no longer needs goes.
  const later = await plugin("two", ["torch", "b"]);
  assert.throws(() => later.installed(), /two is not installed, or only in part\. Run: npx plugin-two setup/);
  await setup(later);
  assert.match(await asked(), /venv [^]*cache clean --quiet c\n$/);
  assert.match(await setup(later, "remove"), /deleted .*two\ndeleted .*python$/);
  assert.deepEqual(await readdir(home), []);
});

test("nothing is made before the answer, and what uv left when it was stopped is deleted", async () => {
  await assert.rejects((await plugin("no", ["x"])).setup({ log: () => {} }), /run it again with --yes/);
  assert.ok(!existsSync(join(home, "no")));
  const cache = join(dir, "cache");
  await dropLeftovers(cache); // there is none yet
  for (const f of [".tmpA1b2/torch", "archive-v0/x"]) await mkdir(join(cache, f), { recursive: true });
  await writeFile(join(cache, ".lock"), "");
  await dropLeftovers(cache);
  assert.deepEqual((await readdir(cache)).toSorted(), [".lock", "archive-v0"]);
});

test("a file can be made from a download, which then goes; one of another size is an error", async () => {
  await mkdir(join(home, "python/uv-0.14.0"), { recursive: true });
  process.env["NOT_SET"] = process.execPath; // a Python of the user's: none is installed for them
  const made = (size: number): Partial<Model> => ({ revision: "abcdefgh", made: { name: "small", size, from: file("large"), make: async (_, from, to) => { await writeFile(to, (await readFile(from)).subarray(0, 10)); } } });
  await assert.rejects(setup(await plugin("made", ["x"], made(11))), /small has 10 bytes instead of 11/);
  const p = await plugin("made", ["x"], made(10));
  await setup(p);
  assert.deepEqual((await readdir(p.installed().models[0]!)).toSorted(), ["a", "small"]);
  delete process.env["NOT_SET"];
});
