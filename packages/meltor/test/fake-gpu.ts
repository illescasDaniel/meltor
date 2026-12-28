/**
 * Stands in for the engine of a computer with an NVIDIA card: a melt that draws numbered test pictures instead of the project,
 * encoded on the processor, and that writes down which frames it was asked for. Sound goes to the real melt.
 */
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine } from "../src/engine.ts";

const MELT = (real: string, calls: string) => `#!/usr/bin/env bash
out= a= b=
for x in "$@"; do case "$x" in 0=avformat:*) out="\${x#0=avformat:}";; in=*) a="\${x#in=}";; out=*) b="\${x#out=}";; esac; done
[ "$out" ] || exec ${JSON.stringify(real)}/bin/melt "$@"
echo "\${a:-all}-\${b:-}" >> ${JSON.stringify(calls)}
[ -e ${JSON.stringify(calls)}.fail-"$a" ] && exit 1
b="\${b:-$(( $(grep -o 'out="[0-9]*"' "$1" | tail -1 | tr -dc 0-9) ))}"; a="\${a:-0}"
exec ${JSON.stringify(real)}/bin/ffmpeg -v error -y -f lavfi -i "testsrc2=s=320x192:r=30,format=yuv420p10le,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,trim=start_frame=$a:end_frame=$((b + 1)),setpts=PTS-STARTPTS" -c:v libsvtav1 -preset 12 -g 120 "$out"
`;

/** \`calls()\`: the frames that were rendered since the last time it was asked. \`fail\`: this piece fails until it is lifted. */
export async function fakeGpu(real: Engine, dir: string): Promise<{ engine: Engine; calls(): Promise<string[]>; fail(first: number, on: boolean): Promise<void> }> {
  const log = join(dir, "calls");
  await mkdir(join(dir, "bin"), { recursive: true });
  for (const f of ["lib", "share", "VERSION"]) if (existsSync(join(real.dir, f))) await symlink(join(real.dir, f), join(dir, f));
  for (const f of readdirSync(join(real.dir, "bin"))) if (f !== "melt") await symlink(join(real.dir, "bin", f), join(dir, "bin", f));
  await writeFile(join(dir, "bin/melt"), MELT(real.dir, log), { mode: 0o755 });
  return {
    engine: new Engine(dir),
    async calls() { const text = await readFile(log, "utf8").catch(() => ""); await rm(log, { force: true }); return text.split("\n").filter(Boolean).sort((a, b) => parseInt(a) - parseInt(b)); },
    async fail(first, on) { if (on) await writeFile(`${log}.fail-${first}`, ""); else await rm(`${log}.fail-${first}`, { force: true }); },
  };
}
