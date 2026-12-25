import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { CODE, TEXT } from "./fonts.ts";

export const meta = { duration: 4 };
interface Props { from: number; words: { text: string; start: number }[] }
const INK = "#14202A", LEAF = "#9BD45F", EMBER = "#E5484D", clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** Every word appears when the voice says it. The microphone is crossed out at "recorded", and the line of code rises at "I". */
export default function Spoken({ from, words }: Props) {
  const { fps, height } = useVideoConfig(), t = useCurrentFrame() / fps, at = (i: number) => from + words[i]!.start;
  const go = (start: number, length: number, easing = Easing.out(Easing.cubic)) => interpolate(t, [start, start + length], [0, 1], { ...clamp, easing });
  const typed = go(at(3) - 0.2, 0.4, Easing.inOut(Easing.cubic)), cross = go(at(1), 0.25), top = height * (1 - typed);
  const code = `me.say("${words.map((w) => w.text).join(" ")}");`, length = Math.round(interpolate(t, [at(3), at(3) + 0.9], [0, code.length], clamp));
  const say = (a: number, b: number) => words.slice(a, b).map((w, i) => {
    const k = go(at(a + i) - 0.05, 0.22, Easing.out(Easing.back(1.8)));
    return <span key={i} style={{ display: "inline-block", marginRight: "0.24em", opacity: Math.min(1, k * 2), transform: `translateY(${(1 - k) * 90}px)` }}>{w.text}</span>;
  });
  const text = { fontFamily: TEXT, fontWeight: 700, fontSize: 420, lineHeight: 0.98, letterSpacing: "-0.04em" } as const;
  return (
    <AbsoluteFill style={{ background: LEAF, color: INK }}>
      <AbsoluteFill style={{ transform: `translateY(${-typed * 500}px)` }}>
        <svg viewBox="0 0 100 100" style={{ position: "absolute", right: 220, top: 330, width: 1500, height: 1500, transform: `rotate(${cross * -7}deg) scale(${1 + 0.02 * Math.sin(t * 5)})` }}>
          <rect x="35" y="8" width="30" height="50" rx="15" fill={INK} />
          <path d="M23 42a27 27 0 0 0 54 0M50 69v20M34 90h32" fill="none" stroke={INK} strokeWidth="7" strokeLinecap="round" />
          <path d="M14 88L86 12" fill="none" stroke={LEAF} strokeWidth="17" strokeLinecap="round" pathLength="1" strokeDasharray={`${cross} 2`} opacity={cross ? 1 : 0} />
          <path d="M14 88L86 12" fill="none" stroke={EMBER} strokeWidth="8" strokeLinecap="round" pathLength="1" strokeDasharray={`${cross} 2`} opacity={cross ? 1 : 0} />
        </svg>
        <div style={{ ...text, position: "absolute", left: 220, top: 470, width: 1900 }}>{say(0, 1)}<br />{say(1, 2)}<br />{say(2, 3)}</div>
      </AbsoluteFill>
      <AbsoluteFill style={{ top, background: INK, color: LEAF }}>
        <div style={{ ...text, fontSize: 640, position: "absolute", left: 200, top: 460 }}>{say(3, 6)}</div>
        <div style={{ fontFamily: CODE, fontSize: 126, color: "#fff", position: "absolute", left: 220, top: 1420, whiteSpace: "pre" }}>{code.slice(0, length)}<span style={{ background: LEAF, opacity: length < code.length || Math.floor(t * 4) % 2 ? 1 : 0 }}> </span></div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
