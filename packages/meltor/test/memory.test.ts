/** What was drawn with too little graphics memory is never kept. A small program stands in for nvidia-smi, so no graphics card is needed. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { leastFree, pagesNeed, withGraphicsMemory } from "../src/browser/memory.ts";

const dir = mkdtempSync(join(tmpdir(), "meltor-memory-")), bin = join(dir, "bin"), file = join(dir, "free"), path = process.env["PATH"];
after(() => { process.env["PATH"] = path; rmSync(dir, { recursive: true, force: true }); });
mkdirSync(bin);
writeFileSync(join(bin, "nvidia-smi"), `#!/bin/sh\nwhile /bin/cat "${file}"; do echo; /bin/sleep 0.01; done\n`, { mode: 0o755 });
process.env["PATH"] = bin + delimiter + path;

const width = 1920, height = 1080, least = leastFree(width, height), need = (n: number): number => pagesNeed(n, width, height) + least;
const free = (mib: number): void => writeFileSync(file, String(mib));
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
function setup(mib: number) {
  free(mib);
  const lines: string[] = [], calls: number[] = [];
  return { lines, calls, options: { width, height, pages: 3, patience: 0.2, log: (l: string) => { lines.push(l); } } };
}

test("enough memory: all pages, once, without a word", async () => {
  const { lines, calls, options } = setup(8000);
  assert.equal(await withGraphicsMemory(options, async (n, memory) => { calls.push(n); memory.check(); await memory.settle(); return "drawn"; }), "drawn");
  assert.deepEqual([calls, lines], [[3], []]);
});

test("fewer pages when memory is short", async () => {
  const { lines, calls, options } = setup(need(2));
  await withGraphicsMemory(options, async (n) => { calls.push(n); });
  assert.deepEqual(calls, [2]);
  assert.match(lines.join(), /drawing with 2 pages instead of 3/);
});

test("not even one page fits: it waits, then says how much is free and needed, and draws nothing", async () => {
  const { lines, calls, options } = setup(need(1) - 1);
  await assert.rejects(withGraphicsMemory(options, async (n) => { calls.push(n); }), new RegExp(`too little graphics memory: ${need(1) - 1} MiB are free.*at least ${need(1)}`));
  assert.deepEqual(calls, []);
  assert.match(lines.join(), /waiting for graphics memory/);
});

test("memory comes back while it waits", async () => {
  const { calls, options } = setup(100);
  setTimeout(() => free(8000), 150);
  await withGraphicsMemory({ ...options, patience: 10 }, async (n) => { calls.push(n); });
  assert.deepEqual(calls, [3]);
});

test("a short moment without memory: drawn again with one page", async () => {
  const { lines, calls, options } = setup(8000);
  const kept = await withGraphicsMemory(options, async (n, memory) => {
    if (calls.push(n) === 1) { free(least - 1); await wait(150); free(8000); await wait(150); }
    await memory.settle();
    return calls.length;
  });
  assert.deepEqual([kept, calls], [2, [3, 1]]);
  assert.match(lines.join(), new RegExp(`only ${least - 1} MiB.*once more, with one page`));
});

test("a drawing that never asks is thrown away too, and can be stopped", async () => {
  const { calls, options } = setup(8000);
  let stopped = 0;
  await withGraphicsMemory(options, async (n, memory) => {
    if (calls.push(n) > 1) return;
    await new Promise<void>((done) => { memory.onLow(() => { stopped++; done(); }); free(300); });
    free(8000);
  });
  assert.deepEqual(calls, [3, 1]);
  assert.ok(stopped);
});

test("too little both times is an error, also when the drawing failed in its own way", async () => {
  const { calls, options } = setup(8000);
  await assert.rejects(withGraphicsMemory(options, async (n) => { calls.push(n); free(300); await wait(150); free(8000); throw new Error("context lost"); }), /only 300 MiB.*context lost.*drawn twice.*needs more than/);
  assert.deepEqual(calls, [3, 1]);
});

test("an error with enough memory stays what it is", async () => {
  const { calls, options } = setup(8000);
  await assert.rejects(withGraphicsMemory(options, async (n) => { calls.push(n); throw new Error("a mistake in the page"); }), /^Error: a mistake in the page$/);
  assert.deepEqual(calls, [3]);
});

test("one picture to look at is made in any case, with a warning", async () => {
  const { lines, calls, options } = setup(300);
  await withGraphicsMemory({ ...options, pages: 1, still: true }, async (n, memory) => { calls.push(n); memory.check(); await memory.settle(); });
  assert.deepEqual(calls, [1]);
  assert.match(lines.join(), /warning: only 300 MiB/);
});

test("without nvidia-smi nothing changes", async () => {
  const { lines, calls, options } = setup(1);
  process.env["PATH"] = dir;
  try { await withGraphicsMemory(options, async (n, memory) => { calls.push(n); memory.check(); await memory.settle(); }); } finally { process.env["PATH"] = bin + delimiter + path; }
  assert.deepEqual([calls, lines], [[3], []]);
});
