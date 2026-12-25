// The camera clips through the plugin's own listen(): node plugin.mjs <system> [large|small]
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listen } from "../../packages/meltor-plugin-captions/dist/listen.js";
const ROOT = process.env.SPEECH_BENCH, [system, model] = process.argv.slice(2);
const files = (process.env.SPEECH_SETS ?? "news-2 aise ai-subs").split(" ").flatMap((s) => readdirSync(join(ROOT, "data", s, "audio")).filter((f) => f.endsWith(".wav")).sort().map((f) => [s, f]));
const { words } = await listen(files.map(([s, f]) => join(ROOT, "data", s, "audio", f)), { language: "en", model, log: console.log });
for (const [i, [s, f]] of files.entries()) {
  const out = join(ROOT, "results/words", system, "raw", s, f.replace(".wav", ".json"));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(words[i].map((w) => ({ w: w.text, s: w.start, e: w.end }))));
}
