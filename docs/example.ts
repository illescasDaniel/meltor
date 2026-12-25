// A complete video with the parts most videos need. Paths start at this file's folder. With your own files in media/:
//   npx meltor video.ts --check      then  npx meltor video.ts --stills 1,9      then  npx meltor video.ts
import { filters as f, video } from "@danielxir96/meltor";
// Clips from code come from plugins, which are packages of their own:
// import { remotion } from "meltor-plugin-remotion";

const FULL = [0, 0, 1920, 1080] as const, CORNER = [1240, 660, 640, 360] as const;

export default video({ size: "1080p", fps: 30, color: "sdr", title: "Example" }, (v) => {
  // The first track is at the bottom. Without `start`, a clip begins where the one before it ends.
  v.track("main")
    .add("media/camera.mp4", { from: 1, duration: 4, fade: { in: 0.5 } }) // seconds 0 to 4
    .add("media/screen.mp4", { duration: 5, volume: -6, filters: [f.saturation(1.1)] }) // seconds 4 to 9
    .add("media/end.png", { duration: 3, fade: { out: 1 } }); // an image needs a duration

  // Over it: the camera goes from the whole frame to a corner in 0.6 s. Keyframes count from the start of the clip.
  v.track("over")
    .add("media/camera.mp4", { start: 4, from: 5, duration: 2, filters: [f.rect([[0, FULL], [0.6, CORNER]])] })
    .add("media/camera.mp4", { from: 7, duration: 3, filters: [f.rect(CORNER), f.roundedCorners(CORNER, 24), f.dropShadow()] });
  // v.track("titles").add(remotion("./scenes/title.tsx", { props: { text: "Hello" } }), { start: 1, duration: 3 });

  // The voice is in the camera's file, so the camera clips above are silent by themselves.
  v.voice("voice", [
    { path: "media/camera.mp4", from: 1, duration: 4 },
    { path: "media/camera.mp4", from: 5, duration: 5 },
  ]);
  v.audio("music").add("media/music.wav", { duration: 12, volume: -20, fade: { in: 1, out: 2 } });
});
