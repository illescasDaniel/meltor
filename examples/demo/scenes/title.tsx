import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

export const meta = { duration: 3, alpha: true };

export default function Title({ text }: { text: string }) {
  const t = useCurrentFrame() / useVideoConfig().fps;
  const o = interpolate(t, [0, 0.5, 2.5, 3], [0, 1, 1, 0], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "flex-end", paddingBottom: 240 }}>
      <div style={{ opacity: o, transform: `scale(${0.9 + 0.1 * o})`, background: "rgba(11,31,42,.8)", color: "#FFFFFF", borderRadius: 60, padding: "50px 140px", font: "800 260px sans-serif", borderBottom: "24px solid #19C3B1" }}>{text}</div>
    </AbsoluteFill>
  );
}
