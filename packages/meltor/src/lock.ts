/** One GPU job at a time, on the whole machine: a lock file that other programs can take too (`flock <file> command`). */
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MeltorError } from "./errors.ts";
import { isStopping, leave, start } from "./process.ts";

export const lockFile = (): string => process.env["MELTOR_GPU_LOCK"] || join(process.env["XDG_RUNTIME_DIR"] || tmpdir(), "meltor-gpu.lock");

export interface Lock { release(): Promise<void> }

/**
 * Waits for the lock in $MELTOR_GPU_LOCK ("none": no lock). It is also freed if Meltor dies.
 * stopAll() ends the wait, but not a lock that Meltor has: that one stays until release(), when all else has ended.
 * `setpriv` makes `flock` end with a Meltor that is killed, also while it still waits.
 */
export async function gpuLock(log: (line: string) => void): Promise<Lock> {
  const file = lockFile();
  if (file === "none") return { release: async () => {} };
  await mkdir(dirname(file), { recursive: true });
  const p = start("setpriv", ["--pdeathsig", "KILL", "flock", file, "sh", "-c", "echo locked; read _"], { stdio: ["pipe", "pipe", "inherit"], detached: true });
  const closed = new Promise<void>((done) => p.on("close", () => done()));
  const slow = setTimeout(() => log(`waiting for the GPU: another program holds ${file} (MELTOR_GPU_LOCK=none if it is the one that started Meltor)`), 1000);
  try {
    await new Promise<void>((done, fail) => {
      p.stdout!.once("data", () => done());
      p.on("error", () => fail(new MeltorError("the programs `setpriv` and `flock` (util-linux) are needed for the GPU lock")));
      p.on("close", () => fail(new MeltorError(isStopping() ? "stopped" : `could not lock ${file}`)));
    });
  } finally { clearTimeout(slow); }
  leave(p);
  p.unref();
  return { release: async () => { p.ref(); p.stdin!.end(); await closed; } };
}
