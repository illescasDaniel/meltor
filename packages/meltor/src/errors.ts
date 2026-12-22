/** An error the user can act on: printed without a stack trace. Say what, where (clip, file, second) and how to fix it. */
export class MeltorError extends Error {
  override name = "MeltorError";
}

export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
