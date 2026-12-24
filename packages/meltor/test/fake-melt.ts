/**
 * Stands in for melt in the watchdog's tests: prints melt's progress line, then does what MODE says.
 * node fake-melt.ts MODE OUT FRAMES
 */
import { writeFileSync } from "node:fs";

const [, , mode, out = "", count] = process.argv, n = Number(count);
const frame = (f: number) => process.stderr.write(`Current Frame: ${String(f).padStart(10)}, percentage: ${String(Math.min(99, Math.floor((f * 100) / n))).padStart(10)}\r`);
const frames = (k: number) => { for (let f = 1; f <= k; f++) frame(f); };
const forever = () => setInterval(() => {}, 1000);

if (mode === "ok") { frames(n); writeFileSync(out, String(n)); }
else if (mode === "short") { frames(n - 1); writeFileSync(out, String(n - 1)); }
else if (mode === "crash") { frames(2); process.exitCode = 1; }
else if (mode === "encoder") { // what melt does when NVENC fails: the counter goes on, nothing is encoded, and it never ends
  frames(3);
  process.stderr.write("\n[av1_nvenc @ 0x55d0c1a2b340] EncodePicture failed!: unsupported device (2): \n[consumer avformat] error with video encode: -40 (frame 3)\n");
  let f = 4;
  setInterval(() => frame(f++), 20);
} else if (mode === "hang") { frames(3); writeFileSync(out, "-1"); forever(); }
else if (mode === "deaf") { process.on("SIGTERM", () => {}); frames(3); writeFileSync(out, "-1"); forever(); }
else if (mode === "killed") { frames(3); process.kill(process.pid, "SIGKILL"); }
