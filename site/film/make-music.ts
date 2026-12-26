// The film's music, made of sine waves, saws and noise: 120 beats per minute, 58 seconds. Writes media/music.wav.
import { mkdirSync, writeFileSync } from "node:fs";

const RATE = 48000, LENGTH = 58, N = RATE * LENGTH, BEAT = 0.5;
const L = new Float32Array(N), R = new Float32Array(N), wetL = new Float32Array(N), wetR = new Float32Array(N);
let seed = 7;
const noise = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x3fffffff - 1; };
const hz = (note: number) => 440 * 2 ** ((note - 69) / 12), TAU = Math.PI * 2;

/** Add `length` seconds of `wave(t)` at second `at`. */
function play(at: number, length: number, gain: number, pan: number, wet: number, wave: (t: number) => number): void {
  const from = Math.round(at * RATE), l = gain * Math.sqrt(0.5 - pan / 2), r = gain * Math.sqrt(0.5 + pan / 2);
  for (let i = 0; i < length * RATE && from + i < N; i++) {
    const x = wave(i / RATE);
    L[from + i]! += x * l; R[from + i]! += x * r; wetL[from + i]! += x * l * wet; wetR[from + i]! += x * r * wet;
  }
}

/** Saws through a two-pole low-pass whose cutoff may move. */
function saws(freqs: number[], cutoff: (t: number) => number): (t: number) => number {
  const phase = freqs.map((_, i) => (i * 0.37) % 1);
  let a = 0, b = 0;
  return (t) => {
    let x = 0;
    freqs.forEach((f, i) => { phase[i] = (phase[i]! + f / RATE) % 1; x += phase[i]! * 2 - 1; });
    const k = 1 - Math.exp((-TAU * cutoff(t)) / RATE);
    a += k * (x / freqs.length - a); b += k * (a - b);
    return b;
  };
}

const kick = (at: number, gain = 0.85) => play(at, 0.4, gain, 0, 0.02, (t) => Math.sin(TAU * (47 * t + 3.75 * (1 - Math.exp(-t * 32)))) * Math.exp(-t * 8) + (t < 0.004 ? noise() * 0.3 : 0));
const clap = (at: number) => { let p = 0; play(at, 0.25, 0.32, 0.05, 0.5, (t) => { const n = noise(), h = n - p; p = n; return h * (Math.exp(-t * 24) + (t < 0.03 ? Math.exp(-(t % 0.01) * 300) : 0)) * 0.7; }); };
const hat = (at: number, gain: number, pan: number) => { let p = 0, q = 0; play(at, 0.06, gain, pan, 0.08, (t) => { const n = noise(), h = n - p, g = h - q; p = n; q = h; return g * Math.exp(-t * 75) * 0.5; }); };
const pluck = (at: number, note: number, gain: number, pan: number) => {
  const s = saws([hz(note), hz(note) * 1.004], (t) => 500 + 4200 * Math.exp(-t * 14));
  play(at, 0.5, gain, pan, 0.55, (t) => s(t) * Math.exp(-t * 7) * Math.min(1, t * 400));
};
const boom = (at: number) => play(at, 2.4, 0.8, 0, 0.4, (t) => Math.sin(TAU * (34 * t + 3 * (1 - Math.exp(-t * 7)))) * Math.exp(-t * 1.9));
const rise = (at: number, length: number) => { let a = 0; play(at, length, 0.3, 0, 0.5, (t) => { const k = t / length; a += (0.02 + 0.5 * k * k) * (noise() - a); return a * k * k; }); };

const CHORDS = [[57, 60, 64, 71], [53, 57, 60, 67], [48, 55, 64, 71], [55, 59, 62, 69]]; // Am9, Fmaj9, Cmaj7, G9
for (let bar = 0; bar < 29; bar++) {
  const at = bar * 2, chord = CHORDS[bar % 4]!, intro = bar < 2, speech = bar >= 12 && bar < 18, wall = bar >= 24 && bar < 27, end = bar >= 27;
  for (const [i, note] of chord.entries()) { // the pad, quieter under every kick
    const s = saws([hz(note), hz(note) * 1.006, hz(note) * 0.995], (t) => (intro ? 300 + 450 * (bar + t / 2) : 1100 + 500 * Math.sin(t)));
    play(at, 2.15, 0.17, (i - 1.5) * 0.45, 0.5, (t) => s(t) * Math.min(1, t * 12, (2.15 - t) * 7) * (intro || end ? 1 : 0.35 + 0.65 * Math.min(1, (t % BEAT) * 3.2)));
  }
  const root = chord[0]! - 24;
  if (!intro && !end) for (let s = 0; s < 8; s++) if (s % 2 || bar % 2) {
    const low = saws([hz(root), hz(root + 12) * 1.002], (t) => 180 + 900 * Math.exp(-t * 18));
    play(at + s * 0.25, 0.24, 0.55, 0, 0, (t) => (low(t) + 0.7 * Math.sin(TAU * hz(root) * t)) * Math.min(1, t * 200, (0.24 - t) * 60));
  }
  if (!intro && !end) for (let b = 0; b < 4; b++) {
    kick(at + b * BEAT);
    if (speech) continue; // only what doesn't cover the words
    if (b % 2) clap(at + b * BEAT);
    hat(at + b * BEAT + 0.25, 0.3, 0.25);
    if (bar > 3) { hat(at + b * BEAT + 0.125, 0.12, -0.35); hat(at + b * BEAT + 0.375, 0.16, 0.4); }
  }
  if (bar > 0 && !speech) for (let s = 0; s < 16; s++) if (([0, 3, 6, 8, 10, 11, 14].includes(s) || (wall && s % 2 === 0)) && !(end && s > 8)) {
    pluck(at + s * 0.125, chord[(s * 3 + bar) % 4]! + 12 + (s % 5 === 3 ? 12 : 0), intro ? 0.15 : 0.24, Math.sin(s * 1.9) * 0.6);
  }
}
for (const at of [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 54]) boom(at);
kick(54, 0.9);
rise(2, 2); rise(46.5, 1.5); rise(52.5, 1.5);

/** A small room: four combs, then two all-passes. */
function room(x: Float32Array, shift: number): Float32Array {
  const out = new Float32Array(N);
  for (const d of [1557, 1617, 1491, 1422]) {
    const b = new Float32Array(d + shift);
    for (let i = 0, k = 0, low = 0; i < N; i++, k = (k + 1) % b.length) { const y = b[k]!; low += 0.6 * (y - low); b[k] = x[i]! + low * 0.84; out[i]! += y * 0.25; }
  }
  for (const d of [225, 556]) {
    const b = new Float32Array(d + shift);
    for (let i = 0, k = 0; i < N; i++, k = (k + 1) % b.length) { const y = b[k]!, v = out[i]! + y * 0.5; b[k] = v; out[i] = y - v * 0.5; }
  }
  return out;
}

const roomL = room(wetL, 0), roomR = room(wetR, 23), wav = Buffer.alloc(44 + N * 4);
wav.write("RIFF", 0); wav.writeUInt32LE(36 + N * 4, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  const fade = Math.min(1, (N - i) / RATE / 1.8), out = (dry: number, wet: number) => Math.round(Math.tanh((dry + wet * 0.5) * 0.95) * 31000 * fade);
  wav.writeInt16LE(out(L[i]!, roomL[i]!), 44 + i * 4);
  wav.writeInt16LE(out(R[i]!, roomR[i]!), 46 + i * 4);
}
mkdirSync("media", { recursive: true });
writeFileSync("media/music.wav", wav);
console.log("media/music.wav");
