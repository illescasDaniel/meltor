/** Waiting for the GPU lock: it stops at once, and nothing of a Meltor that is gone waits for the lock or has it. */
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const src = (f: string): string => JSON.stringify(fileURLToPath(new URL(`../src/${f}`, import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), "meltor-lock-")), left = new Set<ChildProcess>();
after(() => { for (const p of left) p.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });

/** Stops like the command does: the first signal ends what it started, and it then ends by itself. */
const CODE = `import { gpuLock } from ${src("lock.ts")}; import { stopAll } from ${src("process.ts")};
  process.on("SIGTERM", () => { console.log("stopping"); stopAll(); });
  try {
    const lock = await gpuLock((l) => console.log(l)); console.log("has it");
    await new Promise((done) => process.stdin.once("data", done).once("end", done)); await lock.release(); console.log("released"); process.exit(0);
  } catch (e) { console.log("error: " + e.message); process.exit(1); }`;
interface Meltor { child: ChildProcess; says(text: string): Promise<void>; ends: Promise<number | null>; said(): string }
function meltor(file: string): Meltor {
  const child = spawn(process.execPath, ["--input-type=module", "-e", CODE], { env: { ...process.env, MELTOR_GPU_LOCK: file }, stdio: ["pipe", "pipe", "inherit"] });
  left.add(child);
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  return { child, said: () => out, ends: new Promise((done) => child.on("exit", done)), says: (text) => until(() => out.includes(text), `"${text}" after: ${out}`) };
}
async function until(is: () => boolean, what: string, ms = 5000): Promise<void> {
  for (const end = Date.now() + ms; !is(); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, `not in ${ms} ms: ${what}`);
}
const isFree = (file: string): boolean => spawnSync("flock", ["-n", file, "true"]).status === 0;
/** Programs that have this file in their command: the ones that wait for the lock or hold it. */
const waiting = (file: string): number => execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).split("\n").filter((l) => /^(setpriv|flock|sh) /.test(l) && l.includes(file)).length;

for (const signal of ["SIGTERM", "SIGKILL"] as const) test(`${signal} while it waits: Meltor and its flock end at once`, async () => {
  const file = join(dir, signal), first = meltor(file);
  await first.says("has it");
  const second = meltor(file);
  await second.says("waiting for the GPU");
  assert.equal(waiting(file), 2);
  const at = Date.now();
  second.child.kill(signal);
  const code = await second.ends;
  assert.ok(Date.now() - at < 1000, `${Date.now() - at} ms`);
  if (signal === "SIGTERM") { assert.equal(code, 1); assert.match(second.said(), /error: stopped/); }
  await until(() => waiting(file) === 1, "its flock ends", 1000);
  assert.equal(isFree(file), false, "the first one still has the lock");
  first.child.stdin!.write("go\n");
  assert.equal(await first.ends, 0);
  assert.ok(isFree(file));
});

test("a Meltor that has the lock keeps it while it stops, and loses it when it is killed", async () => {
  const file = join(dir, "has"), one = meltor(file);
  await one.says("has it");
  one.child.kill("SIGTERM");
  await one.says("stopping");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(isFree(file), false);
  one.child.stdin!.write("go\n");
  assert.equal(await one.ends, 0);
  assert.ok(isFree(file));
  const two = meltor(file);
  await two.says("has it");
  two.child.kill("SIGKILL");
  await until(() => isFree(file) && !waiting(file), "the lock is free");
});
