import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { TEXT } from "./fonts.ts";

export const meta = { duration: 3.5, alpha: true };

export default function Title() {
  const t = useCurrentFrame() / useVideoConfig().fps;
  const line = (at: number) => {
    const k = interpolate(t, [at, at + 0.45], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
    return { opacity: k, transform: `translateY(${(1 - k) * 90}px)` };
  };
  return (
    <AbsoluteFill style={{ padding: "0 0 190px 220px", justifyContent: "flex-end", color: "#fff", fontFamily: TEXT, fontWeight: 700, fontSize: 210, lineHeight: 1, letterSpacing: "-0.03em" }}>
      <div style={line(0.5)}>This video is</div>
      <div style={line(1)}>a TypeScript file</div>
    </AbsoluteFill>
  );
}
