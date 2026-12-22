/** Validating, rendering and checking an MLT project with the `pymlt-gpu` command, run as a separate program. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { dataDir, type Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { must, which } from "./process.ts";

export const PYMLT_VERSION = "0.8.0";
const home = () => join(dataDir(), `pymlt-gpu-${PYMLT_VERSION}`), command = () => join(home(), "bin/pymlt-gpu");

/** Installs one fixed version privately; the user's own pymlt-gpu, if any, is not touched. */
export async function setupPymlt(log: (l: string) => void): Promise<void> {
  if (!which("uv")) throw new MeltorError("uv is needed to install pymlt-gpu (https://docs.astral.sh/uv/)");
  if (!existsSync(command())) await must("installing pymlt-gpu", "uv", ["tool", "install", "-q", `pymlt-gpu[verify]==${PYMLT_VERSION}`],
    { env: { ...process.env, UV_TOOL_DIR: join(home(), "tools"), UV_TOOL_BIN_DIR: join(home(), "bin") } });
  log(`renderer: pymlt-gpu ${PYMLT_VERSION} in ${home()}`);
}

export function pymlt(engine: Engine, args: readonly string[], show: (line: string) => void): Promise<number> {
  if (!existsSync(command())) throw new MeltorError("the renderer is not installed. Run: npx meltor setup");
  return new Promise((done, fail) => {
    const p = spawn(command(), ["--mlt-dir", engine.dir, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [p.stdout, p.stderr]) { let rest = ""; s.on("data", (d) => { const l = (rest + d).split("\n"); rest = l.pop()!; l.forEach((x) => show(x)); }); s.on("end", () => { if (rest) show(rest); }); }
    p.on("error", fail);
    p.on("close", (c) => done(c ?? 1));
  });
}
