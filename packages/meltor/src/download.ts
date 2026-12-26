/** For plugins that install something large: ask first, and go on after an interruption. */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat, statfs } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { MeltorError, message } from "./errors.ts";

/** A size for people. */
export const GB = (n: number): string => (n < 1e8 ? `${(n / 1e6).toFixed(0)} MB` : `${(n / 1e9).toFixed(1)} GB`);

/** Bytes that are free where this folder is, or will be: nothing is made before the answer. */
export async function freeSpace(dir: string): Promise<number> {
  while (!existsSync(dir)) dir = dirname(dir);
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize;
}

/** For the command of a setup: Ctrl+C and other signals end it with a word on how to go on. `stop` ends what it has started. */
export function stoppable(stop: () => void = () => {}): void {
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) process.once(signal, () => {
    stop();
    console.error("\nstopped. Run it again to go on");
    process.exit(code);
  });
}

/** `yes`: somebody agreed already. Without a terminal it is an error: nobody can answer. */
export async function ask(question: string, yes: boolean, log: (line: string) => void): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) throw new MeltorError("nobody can answer here. If the owner of this computer agrees, run it again with --yes");
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await lines.question(`${question} [y/N] `).catch((e: Error) => {
      if (e.name !== "AbortError") throw e; // Ctrl+C is a no
      console.log();
      return "";
    }), agreed = /^y(es)?$/i.test(answer.trim());
    if (!agreed) log("nothing was changed");
    return agreed;
  } finally { lines.close(); }
}

/** Goes on with what is in `to`.part. The file gets its name when its sha256 is right. */
export async function download(url: string, to: string, { size, sha256 }: { size: number; sha256: string }, log: (line: string) => void, wait = 3000): Promise<void> {
  if ((await stat(to).catch(() => undefined))?.size === size) return;
  await mkdir(dirname(to), { recursive: true });
  const part = `${to}.part`, big = size > 5e7;
  for (let failures = 0; ;) {
    const hash = createHash("sha256");
    let at = (await stat(part).catch(() => undefined))?.size ?? 0;
    if (at > size) { await rm(part); at = 0; }
    if (at) for await (const chunk of createReadStream(part)) hash.update(chunk as Buffer);
    const before = at;
    let shown = Math.floor((at / size) * 10);
    if (big) log(`${basename(to)}: ${at ? `${GB(at)} of ` : ""}${GB(size)}${at ? " are there, going on" : ""}`);
    try {
      if (at < size) {
        const r = await fetch(url, { headers: { "User-Agent": "meltor", ...(at ? { Range: `bytes=${at}-` } : {}) } });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
        if (at && r.status !== 206) { await r.body.cancel(); await rm(part); throw new Error("the server can't go on in the middle of a file"); }
        const count = new Transform({ transform(chunk: Buffer, _, next) {
          hash.update(chunk);
          at += chunk.length;
          if (big && Math.floor((at / size) * 10) > shown) log(`  ${(shown = Math.floor((at / size) * 10)) * 10} %`);
          next(null, chunk);
        } });
        await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(part, { flags: at ? "a" : "w" }));
        if (at < size) throw new Error("the connection was closed early");
      }
    } catch (e) {
      if (at > before) failures = 0; // it moves on, so a bad connection only takes longer
      if (++failures === 4) throw new MeltorError(`could not download ${url}: ${message(e)}. What is there is kept: run the setup again to go on`);
      await new Promise((done) => setTimeout(done, wait * failures));
      continue;
    }
    const found = hash.digest("hex");
    if (at !== size || found !== sha256) { await rm(part); throw new MeltorError(`${url}: the file is not the expected one (sha256 ${found}, expected ${sha256}), so it was deleted`); }
    await rename(part, to);
    return;
  }
}
