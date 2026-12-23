import { filters as f, video } from "@danielxir96/meltor";
import { blender } from "meltor-plugin-blender";
import { remotion } from "meltor-plugin-remotion";
import { threejs } from "meltor-plugin-threejs";
import { vhs } from "meltor-plugin-vhs";

// Run `node make-media.ts` once first: it makes a camera clip and a voice from test patterns.
export default video({ size: "4k", fps: 60, color: "hlg", title: "Meltor demo" }, (v) => {
  v.track("back").add("media/camera.mov", { start: 0, from: 1, duration: 4 })
    .add(remotion("./scenes/bars.tsx", { props: { title: "Clips from code" } }), { start: 4 })
    .add(remotion("./scenes/knot.tsx"), { duration: 4 })
    .add(threejs("./scenes/ring.ts"))
    .add(vhs("./scenes/hello.tape"), { duration: 4 })
    .add(blender("./scenes/wave.ts"));

  // On top: a transparent title over the camera, and the camera again in a corner of the terminal.
  v.track("front").add(remotion("./scenes/title.tsx", { props: { text: "Meltor" } }), { start: 0.5, duration: 3 })
    .add("media/camera.mov", { start: 16.5, from: 6, duration: 3, rect: [2800, 1500, 960, 540], fade: 0.3, filters: [f.roundedCorners([2800, 1500, 960, 540], 40), f.dropShadow()] });

  v.voice("voice", [
    { path: "media/camera.mov", from: 1, duration: 4 },
    { path: "media/voice.wav", from: 0.5, duration: 10 },
  ]);
});
