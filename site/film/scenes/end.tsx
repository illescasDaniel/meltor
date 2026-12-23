import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { CODE, melted } from "./fonts.ts";

export const meta = { duration: 4 };

export default function End() {
  const t = useCurrentFrame() / useVideoConfig().fps, clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
  const command = "npm install @danielxir96/meltor", typed = Math.round(interpolate(t, [1, 2], [0, command.length], clamp));
  return (
    <AbsoluteFill style={{ background: "#FF8A1F", color: "#14202A", alignItems: "center", justifyContent: "center" }}>
      <div style={{ ...melted(interpolate(t, [0.1, 3.6], [0, 0.6], { ...clamp, easing: Easing.inOut(Easing.quad) })), fontSize: 660, lineHeight: 1, transform: `scale(${interpolate(t, [0, 0.35], [1.25, 1], { ...clamp, easing: Easing.out(Easing.cubic) })})` }}>Meltor</div>
      <div style={{ fontFamily: CODE, fontSize: 116, marginTop: 120, height: 150, whiteSpace: "pre" }}>{command.slice(0, typed)}<span style={{ opacity: t < 1 || Math.floor(t * 2) % 2 ? 0 : 1, background: "#14202A" }}> </span></div>
    </AbsoluteFill>
  );
}
