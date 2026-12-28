/** An error the user can act on: printed without a stack trace. Say what, where (clip, file, second) and how to fix it. */
export class MeltorError extends Error {
  override name = "MeltorError";
}

/** What went wrong, for people: an error of the system in words instead of its code. */
export const message = (e: unknown): string => (e instanceof Error ? inWords(e) ?? e.message : String(e));

/** An error of the system, such as a full disk: nothing in Meltor's code to look for. */
export const isSystemError = (e: unknown): e is NodeJS.ErrnoException => e instanceof Error && "syscall" in e && "code" in e;

function inWords(e: Error): string | undefined {
  if (!isSystemError(e)) return undefined;
  const { code, path, dest } = e as NodeJS.ErrnoException & { dest?: string }, at = path === undefined ? "" : `: ${path}`;
  if (code === "ENOSPC" || code === "EDQUOT") return `the disk is full${at}`;
  if (code === "EROFS") return `the disk can only be read${at}`;
  if (!path) return undefined;
  if (code === "ENOENT") return `${path} does not exist`;
  if (code === "EACCES" || code === "EPERM") return `no permission${at}`;
  if (code === "ENOTDIR" || (code === "EEXIST" && e.syscall === "mkdir")) return `${path}: a file is where a folder should be`;
  if (code === "EISDIR") return `${dest ?? path} is a folder, not a file`;
  return undefined;
}
