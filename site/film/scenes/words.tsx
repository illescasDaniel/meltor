import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { melted } from "./fonts.ts";

export const meta = { duration: 4 };
const WORDS = [["Write", "#FF8A1F", "#14202A", 830], ["Check", "#19C3B1", "#14202A", 730], ["Look", "#E5484D", "#FFE9CF", 940], ["Render", "#FFC46B", "#14202A", 610]] as const;

/** The lower edge of a falling sheet of paint: every drip has its own speed. */
function sheet(k: number, w: number, h: number): string {
  const n = 13, step = w / n;
  const y = (i: number) => {
    const slow = 0.5 + 0.5 * Math.sin(i * 2.4 + 0.6) * Math.cos(i * 1.3);
    return interpolate(k, [0, 1], [-420, h + 500], { easing: Easing.in(Easing.poly(1.4 + slow * 1.3)), extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  };
  let d = `M0 ${-600} H${w} V${y(n)}`;
  for (let i = n; i > 0; i--) { const a = y(i), b = y(i - 1), x = i * step; d += ` C${x - step * 0.5} ${a} ${x - step * 0.5} ${b} ${x - step} ${b}`; }
  return `${d} Z`;
}

export default function Words() {
  const { fps, width, height } = useVideoConfig(), t = useCurrentFrame() / fps;
  return (
    <AbsoluteFill>
      {WORDS.map(([word, paper, ink, size], i) => {
        const at = i - 0.3, k = i === 0 ? 1 : (t - at) / 0.62, local = t - i;
        if (k <= 0) return null;
        const pop = interpolate(local, [-0.12, 0.16], [0.86, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.back(2)) });
        return (
          <AbsoluteFill key={word} style={{ clipPath: k < 1 ? `path("${sheet(k, width, height)}")` : undefined, background: paper, color: ink, alignItems: "center", justifyContent: "center" }}>
            <div style={{ ...melted(interpolate(local, [0.15, 1.1], [0, 0.72], { extrapolateLeft: "clamp" })), fontSize: size, lineHeight: 1, transform: `scale(${pop + Math.max(0, local) * 0.05})` }}>{word}</div>
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
}
