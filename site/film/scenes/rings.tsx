import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";

export const meta = { duration: 4 };
interface Props { from: number; words: { text: string; start: number }[] }
const TONES = ["#C2333A", "#D13E44", "#E5484D"];

/** A ring spreads with every word that is said. Calm colours close to each other: the captions go on top. */
export default function Rings({ from, words }: Props) {
  const { fps, width, height } = useVideoConfig(), t = useCurrentFrame() / fps;
  const starts = [-2.4, -1.6, -0.8, ...words.map((w) => from + w.start)];
  return (
    <AbsoluteFill style={{ background: TONES[2] }}>
      <svg viewBox={`0 0 ${width} ${height}`}>
        {starts.map((at, i) => t > at && <circle key={i} cx={width / 2} cy={height * 0.44} r={2500 * (1 - Math.exp(-(t - at) * 0.9))} fill={TONES[i % 3]} />)}
      </svg>
    </AbsoluteFill>
  );
}
