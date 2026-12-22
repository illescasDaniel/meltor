/** Unpacks a .zip file (stored and deflated entries, file modes, links), without a dependency or an `unzip` program. */
import { chmod, mkdir, open, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";
import { MeltorError } from "./errors.ts";

const inflate = promisify(inflateRaw);

export async function unzip(file: string, into: string): Promise<void> {
  const root = resolve(into);
  await using f = await open(file);
  const read = async (at: number, n: number) => (await f.read(Buffer.alloc(n), 0, n, at)).buffer;
  const { size } = await f.stat(), tailSize = Math.min(size, 65557), tail = await read(size - tailSize, tailSize);
  const end = tail.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new MeltorError(`${file} is not a zip file`);
  const count = tail.readUInt16LE(end + 10), dir = await read(tail.readUInt32LE(end + 16), tail.readUInt32LE(end + 12));
  for (let i = 0, p = 0; i < count; i++) {
    const method = dir.readUInt16LE(p + 10), packed = dir.readUInt32LE(p + 20), nameLength = dir.readUInt16LE(p + 28);
    const mode = dir.readUInt32LE(p + 38) >>> 16, header = dir.readUInt32LE(p + 42), name = dir.toString("utf8", p + 46, p + 46 + nameLength);
    p += 46 + nameLength + dir.readUInt16LE(p + 30) + dir.readUInt16LE(p + 32);
    const target = resolve(join(root, name));
    if (target !== root && !target.startsWith(root + sep)) throw new MeltorError(`${file}: "${name}" points outside the folder`);
    if (name.endsWith("/")) { await mkdir(target, { recursive: true }); continue; }
    const local = await read(header, 30), data = await read(header + 30 + local.readUInt16LE(26) + local.readUInt16LE(28), packed);
    if (method !== 0 && method !== 8) throw new MeltorError(`${file}: "${name}" uses compression method ${method}`);
    const bytes = method === 8 ? await inflate(data) : data;
    await mkdir(dirname(target), { recursive: true });
    if ((mode & 0o170000) === 0o120000) await symlink(bytes.toString(), target);
    else { await writeFile(target, bytes); if (mode & 0o777) await chmod(target, mode & 0o777); }
  }
}
