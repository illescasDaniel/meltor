import { ThreeCanvas } from "@remotion/three";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";

// No duration here: it takes the one given to add().
export default function Knot() {
  const { fps, width, height, durationInFrames } = useVideoConfig(), frame = useCurrentFrame(), t = frame / fps;
  return (
    <AbsoluteFill style={{ background: "radial-gradient(#17414F, #0B1F2A)" }}>
      <ThreeCanvas width={width} height={height} camera={{ position: [0, 0, 6], fov: 40 }} shadows>
        <ambientLight intensity={0.5} />
        <directionalLight position={[4, 5, 6]} intensity={2.4} castShadow />
        <directionalLight position={[-6, -2, -4]} intensity={2} color="#19C3B1" />
        <mesh rotation={[t * 0.9, t * 1.3, 0]} castShadow receiveShadow>
          <torusKnotGeometry args={[1.1, 0.36, 300, 48]} />
          <meshPhysicalMaterial color="#FF8A1F" roughness={0.3} clearcoat={0.6} />
        </mesh>
      </ThreeCanvas>
      <div style={{ position: "absolute", left: 200, bottom: 160, color: "#fff", font: "700 120px sans-serif" }}>Three.js in Remotion, {Math.round((frame / durationInFrames) * 100)} %</div>
    </AbsoluteFill>
  );
}
