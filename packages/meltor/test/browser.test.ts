/** The browser leaves no folder behind, however Meltor ends. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Browser } from "../src/browser/browser.ts";
import { findBrowser } from "../src/engine.ts";

const src = (f: string): string => JSON.stringify(fileURLToPath(new URL(`../src/${f}`, import.meta.url)));
let executable = "";
try { executable = findBrowser(); } catch { /* the tests are skipped */ }

const ENDS: Record<string, string> = {
  "closed": "const b = await Browser.launch(chrome, { gpu: false }); await b.close();",
  "the process ends while it is open": "await Browser.launch(chrome, { gpu: false }); process.exit(3);",
  "the process ends while it starts": "void Browser.launch(chrome, { gpu: false }); setTimeout(() => process.exit(3), 30);",
  "the process ends while it closes": "const b = await Browser.launch(chrome, { gpu: false }); void b.close(); process.exit(3);",
  "Meltor is being stopped": "stopAll(); await Browser.launch(chrome, { gpu: false }).then(() => process.exit(9), () => {});",
  "stopped while it is open": "const b = await Browser.launch(chrome, { gpu: false }); stopAll(); await b.close();",
  "a program that isn't there": "await Browser.launch('/nowhere/chrome').then(() => process.exit(9), () => {});",
};
const skip = executable ? false : "needs the browser of meltor setup";
test("a dialog is an error, and so is a page that hangs, for all pages", { skip, timeout: 60_000 }, async (t) => {
  const open = async (stallSeconds?: number) => { const b = await Browser.launch(executable, { gpu: false, stallSeconds }); t.after(() => b.close()); return b; }, size = { width: 64, height: 36, log() {} };
  const page = await (await open()).page(size);
  await assert.rejects(page.evaluate("setTimeout(() => confirm('sure?'), 100), new Promise(() => {})"), /dialog with confirm\(\)/);
  for (const hang of ["for (;;);", "new Promise(() => {})"]) {
    const b = await open(1), [one, two] = [await b.page(size), await b.page(size)];
    const all = await Promise.allSettled([one!.evaluate(hang), two!.evaluate("new Promise(() => {})")]);
    for (const r of all) assert.match(String(r.status === "rejected" && r.reason), /no frame and no answer for 1 s\. .*--stall-seconds/);
  }
});

test("a page that is slow doesn't hang: while others answer, while frames arrive, and without a limit", { skip, timeout: 60_000 }, async (t) => {
  const wait = (ms: number) => `new Promise((done) => setTimeout(() => done(1), ${ms}))`, size = { width: 64, height: 36, log() {} };
  const open = async (stallSeconds?: number) => { const b = await Browser.launch(executable, { gpu: false, stallSeconds }); t.after(() => b.close()); return b; };
  const b = await open(2), [slow, busy] = [await b.page(size), await b.page(size)], late = slow!.evaluate(wait(5000));
  for (let i = 0; i < 10; i++) await busy!.evaluate(wait(300));
  const frames = setInterval(() => b.progress(), 200);
  try { assert.equal(await late, 1); } finally { clearInterval(frames); }
  await new Promise((done) => setTimeout(done, 2500)); // nobody asks for anything
  assert.equal(await slow!.evaluate(wait(500)), 1);
  for (const limit of [undefined, 0, Infinity]) assert.equal(await (await (await open(limit)).page(size)).evaluate(wait(700)), 1);
});

for (const [name, code] of Object.entries(ENDS)) test(`no folder is left: ${name}`, { skip: executable ? false : "needs the browser of meltor setup" }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "meltor-test-"));
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { Browser } from ${src("browser/browser.ts")}; import { stopAll } from ${src("process.ts")}; const chrome = ${JSON.stringify(executable)}; ${code}`],
      { env: { ...process.env, TMPDIR: tmp }, encoding: "utf8", timeout: 30_000 });
    assert.ok(r.status === 0 || r.status === 3, r.stderr);
    assert.deepEqual(readdirSync(tmp), []);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
