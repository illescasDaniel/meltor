// transcribe.cpp from npm: node tcpp.mjs <kind> <model.gguf> <system> [style=clean] [backend=cpu] [vocabulary=a,b]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
const ROOT = process.env.SPEECH_BENCH, SETS = (process.env.SPEECH_SETS ?? "news-2 aise ai-subs").split(" ");
const { TranscribeModel } = await import(pathToFileURL(join(ROOT, "node/node_modules/transcribe-cpp/dist/index.js")));
const [kind, file, system, ...rest] = process.argv.slice(2), o = Object.fromEntries(rest.map((r) => r.split("=")));
const wav = (f, a = 0, b = Infinity) => {
  const d = readFileSync(f), at = d.indexOf("data") + 8, pcm = new Int16Array(d.buffer.slice(d.byteOffset + at, d.byteOffset + d.length - ((d.length - at) % 2)));
  return Float32Array.from(pcm.subarray(a * 16000, Math.min(pcm.length, b * 16000)), (v) => v / 32768);
};
const items = SETS.flatMap((s) => {
  const audio = join(ROOT, "data", s, "audio"), truth = join(ROOT, "data/meta", `${s}.spoken.json`);
  if (kind === "raw") return readdirSync(audio).filter((f) => f.endsWith(".wav")).sort().map((f) => [`raw/${s}/${f.slice(0, -4)}`, () => wav(join(audio, f))]);
  if (!existsSync(truth)) return [];
  return readFileSync(join(ROOT, "data/meta", `${s}.ranges.txt`), "utf8").split("\n").filter((l) => l && l[0] !== "#").map((l) => {
    const [r, name, clip, a, b] = l.split(/\s+/);
    return [`take/${s}/${r}-${name}`, () => wav(join(audio, `${clip}.wav`), +a, +b + 1)];
  });
});
let t = performance.now();
const model = await TranscribeModel.load(join(ROOT, "models/gguf", file), { backend: o.backend ?? "auto" }), load = performance.now() - t;
let n = 0, sec = 0; t = performance.now();
for (const [id, read] of items) {
  const out = join(ROOT, "results/words", system, `${id}.json`);
  if (existsSync(out)) continue;
  const x = read(), r = await model.transcribe(x, { language: "en", timestamps: "auto", ...(o.style ? { transcriptStyle: o.style } : {}), ...(o.vocabulary ? { vocabulary: o.vocabulary.split(",") } : {}) });
  if (r.truncated) console.log(id, "cut off");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(r.words.map((w) => ({ w: w.text.trim(), s: w.t0Ms / 1000, e: w.t1Ms / 1000 }))));
  n++; sec += x.length / 16000;
}
console.log(`${system} ${kind}: ${n} items, ${sec.toFixed(0)} s of sound in ${((performance.now() - t) / 1000).toFixed(1)} s (load ${(load / 1000).toFixed(1)} s) on ${JSON.stringify(model.backend ?? model.device ?? "?")}`);
model.dispose();
