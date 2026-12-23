import { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { TEXT } from "./fonts.ts";

export const meta = { duration: 4 };

/** The longest test of Meltor, 4 minutes at 60 fps, is 14,400 frames: exactly 160 x 90. One dot is one frame. */
export default function Frames() {
  const { fps, width, height } = useVideoConfig(), t = useCurrentFrame() / fps, ref = useRef<HTMLCanvasElement>(null);
  const done = interpolate(t, [0.1, 2], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.inOut(Easing.cubic) });
  useLayoutEffect(() => {
    const g = ref.current!.getContext("2d")!, s = width / 160;
    g.clearRect(0, 0, width, height);
    for (let i = 0; i < 14400; i++) {
      const x = i % 160, y = Math.floor(i / 160), lit = Math.min(1, Math.max(0, (done * 14900 - i) / 420));
      const d = Math.hypot(x - 80, (y - 45) * 1.1), ring = t > 2 ? Math.exp(-(((d - (t - 2) * 62) / 9) ** 2)) : 0;
      const r = s * (0.09 + 0.24 * lit + 0.17 * lit * ring + 0.12 * Math.sin(lit * Math.PI));
      g.fillStyle = lit === 0 ? "#0D7F75" : ring > 0.35 ? "#FFE9CF" : "#14202A";
      g.beginPath();
      g.arc((x + 0.5) * s, (y + 0.5) * s, r, 0, 7);
      g.fill();
    }
  });
  const second = interpolate(t, [2, 2.25], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });
  return (
    <AbsoluteFill style={{ background: "#19C3B1" }}>
      <canvas ref={ref} width={width} height={height} />
      <div style={{ position: "absolute", left: 240, bottom: 216, width: 2680, height: 744, background: "#14202A", color: "#fff", fontFamily: TEXT, fontWeight: 700, padding: "84px 110px", boxSizing: "border-box", letterSpacing: "-0.03em" }}>
        <div style={{ whiteSpace: "nowrap", fontSize: 330, lineHeight: 0.95, fontVariantNumeric: "tabular-nums" }}>{Math.round(done * 14400).toLocaleString("en")} frames</div>
        <div style={{ whiteSpace: "nowrap", fontSize: 190, lineHeight: 1.1, marginTop: 40, color: "#FFC46B", opacity: second, transform: `translateY(${(1 - second) * 50}px)` }}>4 minutes of 4K, 0 missing</div>
      </div>
    </AbsoluteFill>
  );
}
