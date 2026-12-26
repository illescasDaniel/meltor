import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { CODE, TEXT } from "./fonts.ts";

export const meta = { duration: 4 };
interface Props { from: number; words: { text: string; start: number }[]; card: readonly [x: number, y: number, width: number, height: number] }
const INK = "#14202A", LILAC = "#B79CFF", CREAM = "#FFE8CC", clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** What lies under the face: its two sentences of five and four words, each word when the lips say it, and the code. The face is a clip on the track above. */
export default function Lips({ from, words, card: [x, y, width, height] }: Props) {
  const { fps } = useVideoConfig(), t = useCurrentFrame() / fps, at = (i: number) => from + words[i]!.start;
  const go = (start: number, length: number, easing = Easing.out(Easing.cubic)) => interpolate(t, [start, start + length], [0, 1], { ...clamp, easing });
  const say = (a: number, b: number) => words.slice(a, b).map((w, i) => {
    const k = go(at(a + i) - 0.05, 0.22, Easing.out(Easing.back(1.8)));
    return <span key={i} style={{ display: "inline-block", marginRight: "0.24em", opacity: Math.min(1, k * 2), transform: `translateY(${(1 - k) * 90}px)` }}>{w.text}</span>;
  });
  const next = go(at(5) - 0.2, 0.3, Easing.inOut(Easing.cubic)), typed = "talkingHead({ takes, sound: line })", length = Math.round(interpolate(t, [0.2, 0.9], [0, typed.length], clamp));
  const text = { fontFamily: TEXT, fontWeight: 700, fontSize: 372, lineHeight: 0.98, letterSpacing: "-0.04em", position: "absolute", left: 220, top: 390, width: 1950 } as const;
  return (
    <AbsoluteFill style={{ background: LILAC, color: INK }}>
      <div style={{ position: "absolute", left: x + 56, top: y + 56, width, height, borderRadius: 100, background: INK }} />
      <div style={{ ...text, opacity: 1 - next, transform: `translateY(${next * -220}px)` }}>{say(0, 2)}<br />{say(2, 3)}<br />{say(3, 5)}</div>
      <div style={text}>{say(5, 7)}<br />{say(7, 8)}<br />{say(8, 9)}</div>
      <div style={{ fontFamily: CODE, fontSize: 78, color: CREAM, background: INK, borderRadius: 32, padding: "44px 60px", position: "absolute", left: 220, top: 1650, whiteSpace: "pre" }}>
        {typed.slice(0, length)}<span style={{ background: LILAC, opacity: length < typed.length || Math.floor(t * 4) % 2 ? 1 : 0 }}> </span>{" ".repeat(typed.length - length)}
      </div>
    </AbsoluteFill>
  );
}
