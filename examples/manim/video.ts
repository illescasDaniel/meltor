import { video } from "@danielxir96/meltor";
import { manim } from "meltor-plugin-manim";

// Needs Manim, but not LaTeX: `uv tool install manim`.
export default video({ size: "4k", fps: 60, color: "hlg", title: "Meltor and Manim" }, (v) => {
  v.track("back").add(manim("./scenes/squares.py", { props: { n: 6 } }))
    .add(manim("./scenes/wave.py"));

  // Transparent, over the wave: the same scene can say something else elsewhere.
  v.track("front").add(manim("./scenes/title.py", { alpha: true, props: { title: "Sine", text: "the height of a point that goes round" } }), { start: 9.5 });
});
