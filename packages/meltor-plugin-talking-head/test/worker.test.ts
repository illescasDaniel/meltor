/** The Python side, in an environment that has its packages: MELTOR_TALKING_HEAD_PYTHON, or the installed one. It needs no models and no graphics card. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { exec, findEngine } from "@danielxir96/meltor";
import { tools } from "../src/setup.ts";

const python = process.env["MELTOR_TALKING_HEAD_PYTHON"] || join(tools.home, "env/bin/python");
let ffmpeg = "";
try { ffmpeg = findEngine().ffmpeg; } catch { /* skipped */ }
const skip = !ffmpeg ? "the engine is not installed (meltor setup)" : existsSync(python) ? false : "its Python is not installed (npx meltor-plugin-talking-head setup)";

test("takes, windows, faces, colours and frame rates", { skip }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "meltor-face-"));
  try {
    const r = await exec(python, ["-W", "ignore", join(import.meta.dirname, "worker.py"), ffmpeg, dir], { env: { ...process.env, CUDA_VISIBLE_DEVICES: "", PYTHONDONTWRITEBYTECODE: "1" } });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /Ran 1[0-9] tests/);
  } finally { await rm(dir, { recursive: true }); }
});
