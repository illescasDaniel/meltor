import { video } from "@danielxir96/meltor";
import { html } from "meltor-plugin-html";

// Titles and a chart from plain HTML. Nothing to install or generate: `npm run meltor -- examples/html/video.ts`
export default video({ size: "4k", fps: 60, title: "HTML scenes" }, (v) => {
  v.track("back").add(html("./scenes/title.html", { props: { title: "Pages as clips", subtitle: "HTML, CSS and a clock that stands still" } }))
    .add(html("./scenes/chart.html", { props: { title: "Frames per second", bars: [["PNG screenshots", 12], ["JPEG screenshots", 24], ["this plugin", 60]] } }), { duration: 5 });

  // On top, with a transparent background.
  v.track("front").add(html("./scenes/lower-third.html", { props: { name: "Ada Lovelace", role: "Wrote the first program" } }), { start: 4.5, duration: 4 });
});
