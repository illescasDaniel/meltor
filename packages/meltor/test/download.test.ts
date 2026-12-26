import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { download } from "../src/download.ts";

let dir = "";
before(async () => { dir = await mkdtemp(join(tmpdir(), "meltor-download-")); });
after(() => rm(dir, { recursive: true, force: true }));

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
