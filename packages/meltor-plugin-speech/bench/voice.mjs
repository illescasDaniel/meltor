// How well the voice plugin's check finds wrong words in sentences that were made from a text: node voice.mjs <items.json> [large|small]
// items: [{ "file", "text", "right": true if the text is what is said }]. For every right one, all texts with one word
// changed, too many or missing are tried as well: the sound is the same, so that costs nothing.
import { readFileSync, writeFileSync } from "node:fs";
import { listener } from "../dist/index.js";
import { check } from "../../meltor-plugin-voice/dist/check.js";
const [list, model = "small"] = process.argv.slice(2), items = JSON.parse(readFileSync(list, "utf8")), heard = {};
const ears = await listener({ model, processor: true });
for (const { file } of items) heard[file] ??= (await ears.hear(file)).words;
ears.close();
if (process.env.HEARD) writeFileSync(process.env.HEARD, JSON.stringify(heard));

const right = items.filter((i) => i.right), wrong = items.filter((i) => !i.right), OTHERS = ["green", "seven", "never", "river", "quickly", "Tuesday"];
const warns = right.map((i) => [i, check(i.text, heard[i.file])]).filter(([, c]) => c.wrong.length), misses = wrong.filter((i) => !check(i.text, heard[i.file]).wrong.length);
console.log(`${model}: warns for ${warns.length} of ${right.length} right ones, misses ${misses.length} of ${wrong.length} wrong ones`);
for (const [i, c] of warns) console.log("  warns:", i.file.split("/").at(-1), JSON.stringify(c.wrong));
for (const i of misses) console.log("  misses:", i.text);
let n = 0, passed = 0;
const shown = new Set();
for (const { file, text } of right) {
  const w = text.split(" ");
  for (let k = 0; k < w.length; k++) for (const t of [...OTHERS.flatMap((o) => [w.with(k, o), w.toSpliced(k, 0, o)]), w.toSpliced(k, 1)]) {
    n++;
    if (!check(t.join(" "), heard[file]).wrong.length) { passed++; shown.add(t.join(" ")); }
  }
}
console.log(`  of ${n} texts with one word changed, added or missing it misses ${passed}`);
for (const t of [...shown].slice(0, 12)) console.log("    ", t);
