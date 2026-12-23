import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

export const meta = { duration: 4 };
const BARS = [["TypeScript", 0.92, "#19C3B1"], ["Remotion", 0.74, "#FF8A1F"], ["Three.js", 0.61, "#6EA8FE"], ["Blender", 0.52, "#FFC46B"], ["VHS", 0.43, "#E5484D"]] as const;

export default function Bars({ title }: { title: string }) {
  const t = useCurrentFrame() / useVideoConfig().fps;
  const ease = (a: number, d = 0.8) => interpolate(t, [a, a + d], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
  return (
    <AbsoluteFill style={{ background: "linear-gradient(#FFFFFF, #E6EDF0)", padding: 240, fontFamily: "sans-serif", color: "#14202A" }}>
      <div style={{ fontSize: 200, fontWeight: 800, opacity: ease(0), transform: `translateY(${(1 - ease(0)) * 60}px)` }}>{title}</div>
      {BARS.map(([name, size, color], i) => (
        <div key={name} style={{ marginTop: 70, display: "flex", alignItems: "center", gap: 50, fontSize: 96 }}>
          <div style={{ width: 620 }}>{name}</div>
          <div style={{ width: 2500 * size * ease(0.4 + i * 0.25), height: 170, borderRadius: 40, background: color, boxShadow: "0 20px 50px rgba(20,32,42,.25)" }} />
        </div>
      ))}
    </AbsoluteFill>
  );
}
