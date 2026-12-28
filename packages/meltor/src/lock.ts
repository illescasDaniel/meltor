/** One GPU job at a time, on the whole machine: a lock file that other programs can take too (`flock <file> command`). */
import { mkdir } from "node:fs/promises";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MeltorError } from "./errors.ts";
import { isStopping, leave, start } from "./process.ts";

export const lockFile = (): string => process.env["MELTOR_GPU_LOCK"] || join(process.env["XDG_RUNTIME_DIR"] || tmpdir(), "meltor-gpu.lock");

export interface Lock { release(): Promise<void> }

const NONE: Lock = { release: async () => {} };

/** Waits for the lock in $MELTOR_GPU_LOCK ("none": no lock). */
export async function gpuLock(log: (line: string) => void): Promise<Lock> {
  const file = lockFile();
  if (file === "none") return NONE;
  await mkdir(dirname(file), { recursive: true });
  return hold(file, `waiting for the GPU: another program holds ${file} (MELTOR_GPU_LOCK=none if it is the one that started Meltor)`, log);
}

/**
 * One render at a time in a work folder, also without the GPU lock: two would delete each other's pieces. Take it before the
 * GPU lock. The folder itself is locked, so no file is left; where the file system can't do that, it goes without.
 */
export async function folderLock(dir: string, log: (line: string) => void): Promise<Lock> {
  await mkdir(dir, { recursive: true });
  return hold(dir, `waiting: another Meltor works in ${dir} (--work <folder> gives this one its own)`, log, "ignore").catch((e: unknown) => { if (isStopping()) throw e; return NONE; });
}

/**
 * Waits until `flock` has the lock on `file`. It is also freed if Meltor dies.
 * stopAll() ends the wait, but not a lock that Meltor has: that one stays until release(), when all else has ended.
 * `setpriv` makes `flock` end with a Meltor that is killed, also while it still waits.
 */
async function hold(file: string, waiting: string, log: (line: string) => void, errors: "inherit" | "ignore" = "inherit"): Promise<Lock> {
  const p = start("setpriv", ["--pdeathsig", "KILL", "flock", file, "sh", "-c", "echo locked; read _"], { stdio: ["pipe", "pipe", errors], detached: true });
  const closed = new Promise<void>((done) => p.on("close", () => done()));
  const slow = setTimeout(() => log(waiting), 1000);
  try {
    await new Promise<void>((done, fail) => {
      p.stdout!.once("data", () => done());
      p.on("error", () => fail(new MeltorError("the programs `setpriv` and `flock` (util-linux) are needed for the GPU lock")));
      p.on("close", () => fail(new MeltorError(isStopping() ? "stopped" : `could not lock ${file}`)));
    });
  } finally { clearTimeout(slow); }
  leave(p);
  p.unref();
  for (const s of p.stdio) (s as Socket | null)?.unref(); // its pipes keep Meltor running too, and then nobody notices a plugin that waits for nothing
  return { release: async () => { p.ref(); p.stdin!.end(); await closed; } };
}
