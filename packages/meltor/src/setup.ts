/** `meltor setup`: downloads the engine and the browser, each one fixed version, checked by sha256. */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { createZstdDecompress } from "node:zlib";
import { BROWSER, browserDir, engineDir, MELTY } from "./engine.ts";
import { MeltorError, message } from "./errors.ts";
import { unzip } from "./zip.ts";

type Log = (line: string) => void;

async function download(url: string, to: string, sha256: string, log: Log): Promise<void> {
  const r = await fetch(url, { headers: { "User-Agent": "meltor" } }).catch((e: unknown) => { throw new MeltorError(`could not download ${url}: ${message(e)}`); });
  if (!r.ok || !r.body) throw new MeltorError(`could not download ${url}: HTTP ${r.status}`);
  const total = Number(r.headers.get("content-length")), hash = createHash("sha256");
  let got = 0, shown = 0;
  const count = new Transform({
    transform(chunk: Buffer, _, next) {
      hash.update(chunk);
      got += chunk.length;
      if (total && got / total >= shown + 0.25) log(`  ${Math.round((shown = Math.floor((got / total) * 4) / 4) * 100)} % of ${(total / 1e6).toFixed(0)} MB`);
      next(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(to));
  const found = hash.digest("hex");
  if (found !== sha256) throw new MeltorError(`${url}: the file is not the expected one (sha256 ${found}, expected ${sha256}). Nothing was installed`);
}

async function untar(file: string, into: string): Promise<void> {
  const tar = spawn("tar", ["-x", "-C", into], { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  tar.stderr.on("data", (d) => { err += d; });
  const closed = new Promise<number>((done, fail) => { tar.on("close", (c) => done(c ?? 1)); tar.on("error", fail); });
  await pipeline(createReadStream(file), createZstdDecompress(), tar.stdin);
  if (await closed) throw new MeltorError(`tar could not unpack ${basename(file)}: ${err.trim()}`);
}

/** Unpack into a temporary folder next to `dir`, then move it there in one step: `dir` is never half installed. */
async function install(dir: string, url: string, sha256: string, unpack: (file: string, into: string) => Promise<void>, inner: string, log: Log): Promise<void> {
  await mkdir(dirname(dir), { recursive: true });
  const tmp = await mkdtemp(join(dirname(dir), ".setup-"));
  try {
    log(`downloading ${url}`);
    await download(url, join(tmp, "package"), sha256, log);
    await mkdir(join(tmp, "files"));
    await unpack(join(tmp, "package"), join(tmp, "files"));
    if (existsSync(dir)) await rm(dir, { recursive: true });
    await rename(join(tmp, "files", inner), dir);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export async function setupEngine(log: Log, force = false): Promise<string> {
  const dir = engineDir(), name = basename(dir);
  if (!force && existsSync(join(dir, "bin/melt"))) log(`engine: melty ${MELTY.version} is already in ${dir}`);
  else {
    await install(dir, `https://github.com/illescasDaniel/melty/releases/download/${MELTY.version}/${name}.tar.zst`, MELTY.sha256, untar, name, log);
    log(`engine: melty ${MELTY.version} in ${dir}`);
  }
  return dir;
}

export async function setupBrowser(log: Log, force = false): Promise<string> {
  const dir = browserDir();
  if (!force && existsSync(join(dir, "chrome-headless-shell-linux64/chrome-headless-shell"))) log(`browser: chrome-headless-shell ${BROWSER.version} is already in ${dir}`);
  else {
    await install(dir, `https://storage.googleapis.com/chrome-for-testing-public/${BROWSER.version}/linux64/chrome-headless-shell-linux64.zip`, BROWSER.sha256, unzip, "", log);
    log(`browser: chrome-headless-shell ${BROWSER.version} in ${dir}`);
  }
  return dir;
}
