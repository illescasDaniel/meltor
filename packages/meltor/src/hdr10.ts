/**
 * HDR10 (PQ) files: the HLG render converted to PQ, with mastering metadata and MaxCLL/MaxFALL in the video stream and in
 * the container, and an HDR-to-SDR table (LUT) attached to the MKV.
 *
 * Why: YouTube nearly copies an HLG signal into its SDR version, so graphics white turns grey (186 of 255). From a PQ file
 * with this metadata and an attached .cube table it makes the SDR version with that table (white 235).
 *
 * How the metadata gets in: the light level is only known when the picture is finished, and av1_nvenc can't write it. So
 * `finishAv1` puts the metadata units (OBUs) into the finished AV1 stream, behind every sequence header, without encoding it
 * again, and `mdcv` and `clli` boxes into the MP4, from which the muxer makes the container's copy. hevc_nvenc writes its
 * SEI messages itself when the boxes are in the file it converts.
 */
import { type FileHandle, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Engine } from "./engine.ts";
import { MeltorError } from "./errors.ts";
import { lastLines, must, start as run } from "./process.ts";
import { roundEven } from "./time.ts";
import { MAXRATE } from "./media.ts";

export const LUT_MIME = "application/x-cube", LUT_NAME = "hdr2sdr.cube", LUT_SIZE = 33;
/** Encoders for HDR10, and the quality tested with each. */
export const PQ_CODECS: Record<string, { stream: "av1" | "hevc"; cq: number }> = { av1_nvenc: { stream: "av1", cq: 24 }, hevc_nvenc: { stream: "hevc", cq: 16 } };
const P3_D65 = [["G", 0.265, 0.69], ["B", 0.15, 0.06], ["R", 0.68, 0.32], ["WP", 0.3127, 0.329]] as const;
const MIN_NITS = 0.005;

/** In nits. `peak` is the mastering display's; the display is P3-D65 with a black of 0.005. */
export interface HdrMetadata { peak: number; maxCll: number; maxFall: number }

export function checkMetadata(m: HdrMetadata): HdrMetadata {
  if (!(m.peak >= 1 && m.peak <= 10000)) throw new MeltorError(`mastering peak ${m.peak} is not 1-10000 nits`);
  if (!(m.maxCll >= 1 && m.maxFall >= 0 && m.maxFall <= m.maxCll && m.maxCll <= 10000)) throw new MeltorError(`MaxCLL ${m.maxCll} and MaxFALL ${m.maxFall}: expected 1 <= MaxCLL <= 10000 and 0 <= MaxFALL <= MaxCLL`);
  return m;
}

export function parseMetadata(s: string): HdrMetadata {
  const m = /^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$/.exec(s);
  if (!m) throw new MeltorError(`HDR metadata "${s}": expected auto, none or PEAK,MAXCLL,MAXFALL in nits, e.g. 1000,400,120`);
  return checkMetadata({ peak: Number(m[1]), maxCll: Number(m[2]), maxFall: Number(m[3]) });
}

/**
 * Stops if this HDR10 file can't be made: makes a small one from a grey HLG picture with `convert`, the same way as the real
 * one, and looks at its grey and for the metadata. An engine that Meltor doesn't know shows here, not in the finished file.
 */
export async function checkHdr10(engine: Engine, codec: string, convert: (hlg: string, dir: string, m: HdrMetadata) => Promise<string>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "meltor-pq-")), src = join(dir, "src.mp4");
  try {
    await must("ffmpeg", engine.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=gray:s=320x192:r=30,format=yuv420p10le,geq=lum=721:cb=512:cr=512,format=p010le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc:range=tv",
      "-frames:v", String(CHECK_FRAMES), "-c:v", codec, src]);
    const file = await convert(src, dir, { peak: 1000, maxCll: 400, maxFall: 100 });
    if ((await streamMetadata(engine, file, PQ_CODECS[codec]!.stream)).size < 2) throw new MeltorError(`${codec}: no HDR metadata in the video stream`);
    const { stdout } = await must("ffmpeg", engine.ffmpeg, ["-v", "error", "-i", file, "-map", "0:v:0", "-frames:v", "1", "-pix_fmt", "yuv420p10le", "-f", "rawvideo", "-"]);
    // HLG's graphics white, 75 %, is 203 nits: 573 in 10-bit PQ. The colour in the middle of the picture, away from its edges.
    const grey = [stdout.readUInt16LE((96 * 320 + 160) * 2), stdout.readUInt16LE((320 * 192 + 48 * 160 + 80) * 2), stdout.readUInt16LE((320 * 192 * 1.25 + 48 * 160 + 80) * 2)];
    if (grey.some((v, i) => Math.abs(v - [573, 512, 512][i]!) > 4)) throw new MeltorError(`HLG's white becomes ${grey.join("/")} instead of 573/512/512`);
  } catch (e) {
    throw new MeltorError(`the engine in ${engine.dir} can't make this HDR10 file: ${e instanceof Error ? e.message : String(e)}`);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
export const CHECK_FRAMES = 4;

// ---- the HDR-to-SDR table

export function pqToNits(v: number): number {
  const p = v ** (32 / 2523);
  return 10000 * (Math.max(p - 3424 / 4096, 0) / (2413 / 128 - (2392 / 128) * p)) ** (16384 / 2610);
}

/** Light relative to 203 nits to a Rec.709 signal (gamma 2.4): white lands on 239 of 255, then a smooth roll-off to 255 at 1000 nits. */
function tone(x: number): number {
  const knee = 0.85, white = 0.97, s = x ** (1 / 2.4) * white, top = (1000 / 203) ** (1 / 2.4) * white;
  if (s <= knee) return s;
  const t = Math.min((s - knee) / (top - knee), 1);
  return knee + (1 - knee) * (1 - (1 - t) ** ((top - knee) / (1 - knee)));
}

/** The table tested on YouTube: PQ BT.2020 in, Rec.709 gamma 2.4 out, 33 points, red fastest. */
export function defaultLut(): string {
  const m = [[1.6605, -0.5876, -0.0728], [-0.1246, 1.1329, -0.0083], [-0.0182, -0.1006, 1.1187]] as const;
  const light = Array.from({ length: LUT_SIZE }, (_, i) => pqToNits(i / (LUT_SIZE - 1)) / 203);
  const rows = light.flatMap((b) => light.flatMap((g) => light.map((r) => m.map(([x, y, z]) => tone(Math.max(x * r + y * g + z * b, 0)).toFixed(6)).join(" "))));
  return ['TITLE "Meltor PQ2020 to 709"', `LUT_3D_SIZE ${LUT_SIZE}`, "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1", ...rows, ""].join("\n");
}

/** Points per axis of a 3D .cube file; an error if it is not a complete one. */
export function lutSize(text: string): number {
  let size = 0, rows = 0;
  for (const line of text.split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    if (!w[0] || w[0].startsWith("#")) continue;
    if (w[0] === "LUT_3D_SIZE" && /^\d+$/.test(w[1] ?? "")) size = Number(w[1]);
    else if (/^[-+.\d]/.test(w[0])) {
      if (w.length !== 3 || w.some((x) => Number.isNaN(Number(x)))) throw new MeltorError(`bad table line "${line}"`);
      rows++;
    }
  }
  if (!size) throw new MeltorError("no LUT_3D_SIZE (a 3D .cube file is needed)");
  if (rows !== size ** 3) throw new MeltorError(`${rows} table lines, expected ${size}^3 = ${size ** 3}`);
  return size;
}

// ---- light levels

/** HLG shown on a 1000-nit display (system gamma 1.2, which zimg applies to each channel) to PQ. zscale reads the YUV itself: swscale's conversion to RGB is 0.4 % too dark. */
const HLG_TO_PQ = "tin=arib-std-b67:pin=bt2020:min=bt2020nc:rin=tv:t=smpte2084:p=bt2020:npl=1000";
const PQ_AS_IT_IS = "tin=smpte2084:pin=bt2020:min=bt2020nc:rin=tv:t=smpte2084:p=bt2020";

/**
 * Per key frame, scaled to fit 1920 without filtering: the brightest channel of every pixel. Colour isn't smoothed either,
 * which would make edges look up to 15 % brighter. MaxCLL is the 99.99th percentile of the brightest frame, so that single
 * noisy pixels don't set it; MaxFALL the highest mean of a frame.
 */
export async function lightLevel(engine: Engine, src: string, width: number, height: number, pq: boolean): Promise<{ maxCll: number; maxFall: number; frames: number }> {
  const k = Math.min(1, 1920 / Math.max(width, height)), [w, h] = [width, height].map((x) => Math.max(2, roundEven((x * k) / 2) * 2)) as [number, number];
  const graph = `[0:v:0]scale=${w}:${h}:flags=neighbor,format=yuv444p10le,zscale=${pq ? PQ_AS_IT_IS : HLG_TO_PQ}:m=gbr:r=pc,format=gbrp12le,extractplanes=g+b+r[g][b][r];` +
    "[g][b]blend=all_mode=lighten[gb];[gb][r]blend=all_mode=lighten,format=gray12le[out]";
  const p = run(engine.ffmpeg, ["-nostdin", "-v", "error", "-skip_frame", "nokey", "-i", src, "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough", "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise<number>((done) => p.on("close", (c) => done(c ?? 1))), nits = Array.from({ length: 4096 }, (_, i) => pqToNits(i / 4095));
  let err = "", cll = 0, fall = 0, frames = 0, seen = 0, hist = new Uint32Array(4096), odd = -1;
  p.stderr!.on("data", (d) => { err += d; });
  const add = (code: number) => {
    hist[code]!++;
    if (++seen < w * h) return;
    const [top, mean] = frameLight(hist, nits);
    [cll, fall, frames, seen, hist] = [Math.max(cll, top), Math.max(fall, mean), frames + 1, 0, new Uint32Array(4096)];
  };
  for await (const chunk of p.stdout as AsyncIterable<Buffer>) {
    let i = 0;
    if (odd >= 0 && chunk.length) { add((odd | (chunk[0]! << 8)) & 4095); i = 1; odd = -1; }
    for (; i + 1 < chunk.length; i += 2) add((chunk[i]! | (chunk[i + 1]! << 8)) & 4095);
    if (i < chunk.length) odd = chunk[i]!;
  }
  if (await closed || !frames) throw new MeltorError(`could not measure the light level of ${src}:\n${lastLines(err, 4)}`);
  return { maxCll: Math.max(1, Math.ceil(cll)), maxFall: Math.max(1, Math.ceil(fall)), frames };
}

/** The 99.99th percentile and the mean, in nits, of one frame's histogram of codes. */
export function frameLight(hist: ArrayLike<number>, nits: readonly number[]): [top: number, mean: number] {
  let total = 0, sum = 0;
  for (let c = 0; c < hist.length; c++) { total += hist[c]!; sum += hist[c]! * nits[c]!; }
  let above = total * 1e-4, top = 0;
  for (let c = hist.length - 1; c >= 0; c--) {
    if (!hist[c]) continue;
    top = nits[c]!;
    above -= hist[c]!;
    if (above < 0) break;
  }
  return [top, sum / total];
}

export async function measure(engine: Engine, src: string, width: number, height: number, pq: boolean, log: (line: string) => void): Promise<HdrMetadata> {
  const { maxCll, maxFall, frames } = await lightLevel(engine, src, width, height, pq), peak = maxCll <= 400 ? 400 : 1000;
  log(`light level on ${frames} key frames: MaxCLL ${maxCll}, MaxFALL ${maxFall} nits; mastering peak ${peak}`);
  return checkMetadata({ peak, maxCll, maxFall });
}

// ---- metadata: MP4 boxes in, AV1 OBUs and HEVC SEI messages out

/** `mdcv` (primaries G, B, R, white point, luminance in 0.0001 nits) and `clli`. */
export function metadataBoxes(m: HdrMetadata): Buffer {
  const b = Buffer.alloc(44);
  b.writeUInt32BE(32, 0);
  b.write("mdcv", 4, "latin1");
  P3_D65.forEach(([, x, y], i) => { b.writeUInt16BE(Math.round(x * 50000), 8 + i * 4); b.writeUInt16BE(Math.round(y * 50000), 10 + i * 4); });
  b.writeUInt32BE(m.peak * 10000, 24);
  b.writeUInt32BE(Math.round(MIN_NITS * 10000), 28);
  b.writeUInt32BE(12, 32);
  b.write("clli", 36, "latin1");
  b.writeUInt16BE(m.maxCll, 40);
  b.writeUInt16BE(m.maxFall, 42);
  return b;
}

function* boxes(d: Buffer, from: number, to: number): Generator<{ type: string; at: number; size: number }> {
  for (let at = from; at + 8 <= to;) {
    const size = d.readUInt32BE(at), type = d.toString("latin1", at + 4, at + 8);
    if (size < 8 || at + size > to) throw new MeltorError(`bad "${type}" box at ${at}`);
    yield { type, at, size };
    at += size;
  }
}

/** The boxes at the top of an MP4 file. */
export async function topBoxes(f: FileHandle): Promise<{ type: string; at: number; size: number }[]> {
  const { size } = await f.stat(), head = Buffer.alloc(16), found: { type: string; at: number; size: number }[] = [];
  for (let at = 0; at + 8 <= size;) {
    await f.read(head, 0, 16, at);
    const n = head.readUInt32BE(0), length = n === 1 ? Number(head.readBigUInt64BE(8)) : n || size - at;
    if (length < 8) throw new MeltorError(`bad box at ${at}`);
    found.push({ type: head.toString("latin1", 4, 8), at, size: length });
    at += length;
  }
  return found;
}

/** Write the metadata into the video track of an MP4, in place. `moov` must be its last box (no +faststart), so that no offset moves. */
export async function addMetadata(path: string, m: HdrMetadata): Promise<void> {
  const f = await open(path, "r+");
  try {
    const moov = (await topBoxes(f)).at(-1);
    if (moov?.type !== "moov") throw new MeltorError(`${path}: moov is not the last box`);
    const d = Buffer.alloc(moov.size);
    await f.read(d, 0, d.length, moov.at);
    const find = (from: number, to: number, want: string[][], above: number[]): number[] | undefined => {
      for (const b of boxes(d, from, to)) {
        if (!want[0]!.includes(b.type)) continue;
        if (want.length === 1) return [...above, b.at];
        const got = find(b.at + (b.type === "stsd" ? 16 : 8), b.at + b.size, want.slice(1), [...above, b.at]);
        if (got) return got;
      }
      return undefined;
    };
    const chain = find(0, d.length, [["moov"], ["trak"], ["mdia"], ["minf"], ["stbl"], ["stsd"], ["av01", "hvc1", "hev1"]], []);
    if (!chain) throw new MeltorError(`${path}: no AV1 or HEVC video track`);
    const entry = chain.at(-1)!, end = entry + d.readUInt32BE(entry);
    // 8 bytes of box header and 78 of fields come before the boxes inside a video sample entry.
    for (const b of boxes(d, entry + 86, end)) if (b.type === "mdcv" || b.type === "clli") throw new MeltorError(`${path}: it has HDR metadata already`);
    const add = metadataBoxes(m);
    for (const at of chain) d.writeUInt32BE(d.readUInt32BE(at) + add.length, at);
    await f.write(Buffer.concat([d.subarray(0, end), add, d.subarray(end)]), 0, d.length + add.length, moov.at);
  } finally { await f.close(); }
}

/** The metadata as AV1 units (OBUs): the light level and the mastering display. */
export function metadataObus(m: HdrMetadata): Buffer {
  const cll = Buffer.alloc(4), display = Buffer.alloc(24), [g, b, r, white] = P3_D65;
  cll.writeUInt16BE(m.maxCll, 0);
  cll.writeUInt16BE(m.maxFall, 2);
  [r, g, b, white].forEach(([, x, y], i) => { display.writeUInt16BE(Math.round(x * 65536), i * 4); display.writeUInt16BE(Math.round(y * 65536), i * 4 + 2); });
  display.writeUInt32BE(m.peak * 256, 16);
  display.writeUInt32BE(Math.round(MIN_NITS * 16384), 20);
  // Header (type 5, with a size), size, metadata type, the values, and the bit that ends them.
  return Buffer.concat([[1, cll], [2, display]].flatMap(([type, body]) => [Buffer.from([(5 << 3) | 2, (body as Buffer).length + 2, type as number]), body as Buffer, Buffer.from([0x80])]));
}

/** Puts `units` behind every sequence header of a raw AV1 stream that flows through it. */
export function insertObus(units: Buffer): Transform {
  let rest: Buffer = Buffer.alloc(0), left = 0, header = false;
  return new Transform({
    transform(chunk: Buffer, _, done) {
      const d = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      let at = 0;
      for (;;) {
        const n = Math.min(left, d.length - at);
        if (n) { this.push(d.subarray(at, at + n)); at += n; left -= n; }
        if (left) break;
        if (header) { this.push(units); header = false; }
        // The next unit's header: a byte, maybe one more, and its size in groups of 7 bits.
        let i = at + 1, size = 0, shift = 0;
        if (at >= d.length) break;
        if (!(d[at]! & 2)) { done(new MeltorError("an AV1 unit without a size")); return; }
        if (d[at]! & 4) i++;
        while (i < d.length && d[i]! & 128) { size += (d[i++]! & 127) * 2 ** shift; shift += 7; }
        if (i >= d.length) break;
        size += d[i++]! * 2 ** shift;
        header = ((d[at]! >> 3) & 15) === 1;
        left = i - at + size;
      }
      rest = d.subarray(at);
      done();
    },
    flush(done) {
      if (left || rest.length) { done(new MeltorError("the AV1 stream ends in the middle of a unit")); return; }
      if (header) this.push(units);
      done();
    },
  });
}

/** Copies the AV1 picture of `src` to the MP4 `dst`, as PQ and with the metadata. `rate`: frames per second, which a raw stream doesn't know. */
export async function finishAv1(engine: Engine, src: string, dst: string, rate: string, m: HdrMetadata | undefined): Promise<void> {
  const reader = run(engine.ffmpeg, ["-nostdin", "-v", "error", "-i", src, "-map", "0:v:0", "-c", "copy", "-bsf:v", "av1_metadata=transfer_characteristics=16", "-f", "obu", "-"], { stdio: ["ignore", "pipe", "pipe"] });
  const writer = run(engine.ffmpeg, ["-v", "error", "-y", "-f", "obu", "-framerate", rate, "-i", "pipe:0", "-c", "copy", dst], { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  const ends = [reader, writer].map((p) => { p.stderr!.on("data", (d) => { err += d; }); return new Promise<number>((done) => { p.on("close", (c) => done(c ?? 1)); p.on("error", () => done(1)); }); });
  const broken = await pipeline(reader.stdout!, insertObus(m ? metadataObus(m) : Buffer.alloc(0)), writer.stdin!).then(() => undefined, (e: Error) => e);
  if (broken) for (const p of [reader, writer]) p.kill();
  const codes = await Promise.all(ends);
  if (broken || codes.some(Boolean)) throw new MeltorError(`putting the HDR metadata into the picture failed: ${broken?.message ?? ""}\n${lastLines(err, 4)}`);
  if (m) await addMetadata(dst, m);
}

/** Types of the metadata units in an AV1 stream: 1 is MaxCLL/MaxFALL, 2 the mastering display. */
export function av1MetadataTypes(d: Uint8Array): Set<number> {
  const found = new Set<number>();
  const leb = (at: number): [value: number, next: number] => {
    for (let v = 0, n = 0; ; n++) { const b = d[at++] ?? 0; v += (b & 127) * 2 ** (7 * n); if (!(b & 128)) return [v, at]; }
  };
  for (let i = 0; i < d.length;) {
    const h = d[i]!;
    i += h & 4 ? 2 : 1;
    let n = d.length - i;
    if (h & 2) [n, i] = leb(i);
    if (((h >> 3) & 15) === 5 && n) found.add(leb(i)[0]);
    i += n;
  }
  return found;
}

/** Types of the prefix SEI messages in an HEVC stream: 144 is MaxCLL/MaxFALL, 137 the mastering display. */
export function hevcSeiTypes(d: Buffer): Set<number> {
  const found = new Set<number>(), start = Buffer.from([0, 0, 1]);
  for (let at = d.indexOf(start); at >= 0;) {
    const next = d.indexOf(start, at + 3), nal = d.subarray(at + 3, next < 0 ? d.length : next);
    at = next;
    if (nal.length < 4 || ((nal[0]! >> 1) & 63) !== 39) continue;
    let end = nal.length;
    while (end > 0 && nal[end - 1] === 0) end--;
    // Without the bytes that keep a start code from appearing inside (00 00 03).
    const b: number[] = [];
    for (let i = 2, zeros = 0; i < end; i++) { if (zeros >= 2 && nal[i] === 3) { zeros = 0; continue; } b.push(nal[i]!); zeros = nal[i] === 0 ? zeros + 1 : 0; }
    for (let i = 0; i < b.length - 1;) { // the last byte is the stop bit
      const v = [0, 0];
      for (const k of [0, 1]) { while (b[i] === 255) { v[k]! += 255; i++; } v[k]! += b[i++] ?? 0; }
      found.add(v[0]!);
      i += v[1]!;
    }
  }
  return found;
}

/** What the first packet of the video stream itself carries, not the container. */
export async function streamMetadata(engine: Engine, path: string, codec: "av1" | "hevc"): Promise<Set<"mastering" | "light">> {
  const { stdout } = await must(`reading ${path}`, engine.ffmpeg, ["-v", "error", "-i", path, "-map", "0:v:0", "-c", "copy", "-frames:v", "1", "-f", codec === "av1" ? "obu" : "hevc", "-"]);
  const types = codec === "av1" ? av1MetadataTypes(stdout) : hevcSeiTypes(stdout), [light, mastering] = codec === "av1" ? [1, 2] : [144, 137];
  return new Set([...(types.has(light!) ? ["light" as const] : []), ...(types.has(mastering!) ? ["mastering" as const] : [])]);
}

/** NVENC looks at each frame twice. With one look, every keyframe is visibly worse than the frames around it. */
export const MULTIPASS = "qres";

/** The video filter and the encoder's options for a picture that melt couldn't write as PQ: HLG in, PQ out. The filter runs on the CPU. */
export function encodeArgs(codec: string, cq: number, gop: number, preset: string): string[] {
  return ["-vf", `zscale=${HLG_TO_PQ}:m=bt2020nc:r=tv:dither=error_diffusion,format=yuv420p10le,format=p010le`,
    "-c:v", codec, "-preset", preset, "-tune", "hq", "-rc", "vbr", "-multipass", MULTIPASS, "-cq", String(cq), "-b:v", "0", "-maxrate", MAXRATE, "-bufsize", MAXRATE, ...(codec === "hevc_nvenc" ? ["-profile:v", "main10"] : []),
    "-g", String(gop), "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc", "-color_range", "tv"];
}

/** The text of the table an option names: "default" or a .cube file. */
export async function readLut(lut: string): Promise<{ text: string; size: number }> {
  if (lut === "default") return { text: defaultLut(), size: LUT_SIZE };
  try { const text = await readFile(lut, "utf8"); return { text, size: lutSize(text) }; } catch (e) { throw new MeltorError(`SDR table ${lut}: ${e instanceof Error ? e.message : String(e)}`); }
}
