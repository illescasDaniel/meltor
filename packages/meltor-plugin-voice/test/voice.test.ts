/** What can be checked without the model. */
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { isSoundClip, type PlanContext } from "@danielxir96/meltor";
import { voice } from "../src/index.ts";
import { SPEAKER } from "../src/setup.ts";

const me = voice({ reference: "me.wav", transcript: "Hello there.", seed: 2 });

test("say() makes a sound clip with the options of the voice, or its own", () => {
  const clip = me.say("  What's   up, Meltor? "), own = me.say("Hi.", { seed: 7, pause: 1, name: "hi" });
  assert.ok(isSoundClip(clip));
  assert.deepEqual([clip.name, clip.options], ["whats-up-meltor", { text: "What's up, Meltor?", reference: "me.wav", transcript: "Hello there.", seed: 2, pause: 0.35 }]);
  assert.deepEqual([own.name, own.options], ["hi", { text: "Hi.", reference: "me.wav", transcript: "Hello there.", seed: 7, pause: 1 }]);
  assert.equal(clip.maker, own.maker); // one load of the model
});

test("the guess has every word, in order, within the clip", () => {
  const { duration, words } = me.say("One two three four.").estimate;
  assert.deepEqual(words!.map((w) => w.text), ["One", "two", "three", "four."]);
  assert.ok(words!.every((w, i) => w.end > w.start && w.start === (words![i - 1]?.end ?? 0)) && words!.at(-1)!.end < duration);
});

test("mistakes are explained", () => {
  assert.throws(() => voice({ reference: "me.wav", transcript: "" }), /transcript of me\.wav/);
  assert.throws(() => me.say(" ... "), /needs a text/);
  assert.throws(() => me.say("word ".repeat(61)), /61 words.*split it/);
});

test("a run that is stopped says so, and another failure shows its reason without the progress bars", async (t) => {
  const work = join(import.meta.dirname, "../../../work"), before = { ...process.env };
  await mkdir(work, { recursive: true });
  const dir = await mkdtemp(join(work, "voice-test-")), python = join(dir, "python"), cache = join(dir, "cache");
  t.after(async () => { process.env = before; await rm(dir, { recursive: true }); });
  Object.assign(process.env, { MELTOR_HOME: dir, MELTOR_VOICE_PYTHON: python });
  await mkdir(join(dir, "speech"));
  await writeFile(join(dir, "speech/cohere-transcribe-2.0-nano-Q8_0.gguf"), "");
  for (const f of SPEAKER.files) { // empty files that only have the right size
    const to = join(dir, "voice/models", `${SPEAKER.folder}-${SPEAKER.revision.slice(0, 8)}`, f.name);
    await mkdir(join(to, ".."), { recursive: true });
    await writeFile(to, "");
    await truncate(to, f.size);
  }
  const clip = me.say("Hi."), logs: string[] = [];
  const make = async (script: string) => {
    await writeFile(python, `#!/bin/sh\necho '{"log": "loaded"}'\n${script}\n`);
    await chmod(python, 0o755);
    const ctx = { cache, resolve: (p: string) => p, log: (l: string) => logs.push(l) } as unknown as PlanContext;
    return clip.maker.make([{ clip, out: join(dir, "x.wav"), done: async () => assert.fail("nothing was said") }] as unknown as Parameters<typeof clip.maker.make>[0], ctx);
  };
  await assert.rejects(make("kill -TERM $$"), { message: "stopped. The sentences that were finished are kept" });
  await assert.rejects(make("printf '  0%%| | 0/40\\r 50%%| | 20/40\\nno memory left\\n' >&2; exit 1"), { message: "the voice could not be made:\n  no memory left" });
  assert.deepEqual([logs, await readdir(cache)], [["loaded", "loaded"], []]);
});
