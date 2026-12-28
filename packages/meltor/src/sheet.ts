/** A contact sheet: one labelled picture from every part of a video, to see all of it at once. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Engine } from "./engine.ts";
import { input } from "./media.ts";
import { must } from "./process.ts";
import { short } from "./time.ts";
import type { Shown } from "./timeline.ts";

/** Pictures in a row and on a sheet, their width in pixels, and how many there are at most in all. */
const COLUMNS = 4, PER_SHEET = 24, WIDTH = 480, MOST = 48;
/** Seconds: a shorter part is not shown, and a longer one gets a picture for each time this fits in. */
const SHORTEST = 0.1, LONGEST = 20;

export interface Moment { frame: number; names: string[] }

/** The frames to show: the middle of each part between two cuts, on any track, and what is on screen there, from the bottom up. */
export function moments(shown: readonly Shown[], length: number, fps: number): Moment[] {
  const pictures = shown.filter((s) => s.kind === "video"), cuts = [...new Set([0, length, ...pictures.flatMap((s) => [s.start, s.end])])].filter((f) => f <= length).sort((a, b) => a - b), all: Moment[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [a, b] = [cuts[i - 1]!, cuts[i]!], n = Math.ceil((b - a) / (LONGEST * fps));
    if (b - a < SHORTEST * fps && cuts.length > 2) continue;
    for (let k = 0; k < n; k++) {
      const frame = Math.floor(a + ((b - a) * (k + 0.5)) / n);
      all.push({ frame, names: pictures.filter((s) => s.start <= frame && frame < s.end).map((s) => s.name) });
    }
  }
  return all.length <= MOST ? all : Array.from({ length: MOST }, (_, i) => all[Math.floor((i * all.length) / MOST)]!);
}

/** Whether there is a font for the labels. A small container often has none. */
export const canLabel = (engine: Engine): Promise<boolean> =>
  must("the font", engine.ffmpeg, ["-v", "error", "-nostdin", "-f", "lavfi", "-i", "color=s=64x64:d=0.04", "-vf", "drawtext=text=a", "-frames:v", "1", "-f", "null", "-"]).then(() => true, () => false);

/** Puts pictures of one size together, with a line of text below each if `labels`. `out`: the name of a sheet, by its number. Returns the files. */
export async function sheets(engine: Engine, pictures: readonly { file: string; label: string }[], dir: string, out: (n: number) => string, labels = true): Promise<string[]> {
  const files: string[] = [];
  for (let at = 0; at < pictures.length; at += PER_SHEET) {
    const part = pictures.slice(at, at + PER_SHEET), to = out(files.length + 1);
    // The text comes from files, so nothing in a name can be read as a part of the filter.
    const cells = await Promise.all(part.map(async ({ label }, i) => {
      await writeFile(join(dir, `label-${at + i}.txt`), label.length > 52 ? `${label.slice(0, 51)}…` : label);
      return `[${i}:v]scale=${WIDTH}:-2,setsar=1,pad=iw+8:ih+36:4:4:color=0x202020${labels ? `,drawtext=textfile=label-${at + i}.txt:expansion=none:fontcolor=white:fontsize=17:x=8:y=h-25` : ""}[c${i}]`;
    }));
    const place = part.map((_, i) => `${Array.from({ length: i % COLUMNS }, () => "w0").join("+") || "0"}_${Array.from({ length: Math.floor(i / COLUMNS) }, () => "h0").join("+") || "0"}`).join("|");
    await must("the contact sheet", engine.ffmpeg, ["-v", "error", "-nostdin", "-y", ...part.flatMap((p) => input(p.file)), "-filter_complex",
      `${cells.join(";")};${part.map((_, i) => `[c${i}]`).join("")}${part.length > 1 ? `xstack=inputs=${part.length}:layout=${place}:fill=0x202020` : "null"}[out]`, "-map", "[out]", "-frames:v", "1", "-update", "1", to], { cwd: dir });
    files.push(to);
  }
  return files;
}

/** "12.5 s: title.png, demo", with what is on top first. */
export const label = ({ frame, names }: Moment, fps: number): string => `${short(Math.round((frame / fps) * 100) / 100)} s: ${names.toReversed().map((n) => n.split("/").at(-1)).join(", ") || "nothing"}`;
