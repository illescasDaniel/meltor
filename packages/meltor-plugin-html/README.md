# meltor-plugin-html

Plain HTML, CSS and JavaScript as clips in a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video: titles, lower thirds, charts, anything a page can show. Opaque or transparent, without a framework.

```bash
npm install meltor-plugin-html
```

```html
<!-- scenes/title.html -->
<!doctype html>
<meta name="meltor" content="duration=4">   <!-- optional: also width, height, alpha -->
<style>
  body { margin: 0; height: 100vh; display: grid; place-items: center; background: #1b1030; color: white; font: 800 160px system-ui }
  h1 { animation: rise 1s cubic-bezier(.2, .9, .25, 1) both }
  @keyframes rise { from { transform: translateY(80px); opacity: 0 } }
</style>
<h1></h1>
<script>document.querySelector("h1").textContent = meltor.props.text;</script>
```

```ts
import { html } from "meltor-plugin-html";
v.track("main").add(html("./scenes/title.html", { props: { text: "v2.0" } }));
v.track("front").add(html("./scenes/lower-third.html", { alpha: true }), { start: 6, duration: 3 });
```

The page is laid out as for a 1920x1080 screen (1080x1920 in a vertical video) and drawn sharp in the size of the video, so `160px` looks the same in 1080p and 4K. With `alpha: true` its background is transparent. [Three scenes to copy from](https://github.com/illescasDaniel/meltor/tree/main/examples/html): a title, a lower third and a chart.

## The clock

Meltor moves the page's clock, one frame at a time, so the speed of the machine doesn't matter, and a frame shows the same moment whether it is drawn alone or in a video.

| Follows the video's clock | |
|---|---|
| CSS animations and transitions, `element.animate()`, `<animate>` in SVG | with their events; also in a shadow DOM |
| `setTimeout`, `setInterval`, `requestAnimationFrame`, `Date`, `performance.now()` | so libraries that use them work |
| `Math.random()`, `crypto.getRandomValues()` | the same numbers in every render |
| `<video>` | at the frame of the moment. Its sound is left out. For footage that fills the picture, a track of the video is much faster |

A frame waits for images, fonts, style sheets and `fetch()`.

| Doesn't work | Instead |
|---|---|
| Files from the internet (stopped, with a message) | save them next to the page: they could change or disappear |
| GIF, WebP, PNG and SVG files that move (message) | a `<video>`, or the `<svg>` in the page |
| `random()` in CSS, view transitions, an `<iframe>` with anything but a local `.html` file (message) | `Math.random()`, CSS animations |
| Smooth scrolling | it jumps; animate a `transform` |
| `alert()`, `confirm()`, `prompt()`; going to another page or loading this one again (message) | an `<iframe>`, or change what is in the page |
| Drawing in a `Worker`; `import()` in a script that isn't a module | they have the real clock: give `meltor.wait()` a promise |

An error in a script, a promise that nobody catches and a file that is missing stop the render, with the place in your file. So does a page that hangs, such as in an endless loop: after 3 minutes without a frame or an answer (`--stall-seconds`).

## In the page

| | |
|---|---|
| `meltor.props` | the `props` of `html()` |
| `meltor.duration`, `meltor.frames`, `meltor.fps` | of the clip |
| `meltor.onFrame((t, frame) => { ... })` | draws second `t`, for canvases, charts and libraries that can jump to a time. It is called only for frames that are needed, so the same `t` must always give the same picture. It may be `async` |
| `meltor.wait(promise)` | the clock stands still until the promise is done |

```html
<script type="module">
  import lottie from "lottie-web";                       // npm packages and TypeScript work in module scripts
  const film = lottie.loadAnimation({ container: document.body, path: "/logo.json", autoplay: false });
  await meltor.wait(new Promise((done) => film.addEventListener("DOMLoaded", done)));
  meltor.onFrame((t) => film.goToAndStop(t * 1000));     // milliseconds
</script>
```

## Files

`logo.png` and `../fonts/a.woff2` are found from the page, `/logo.png` in the `public` folder next to the video file. A clip renders again when a file changes that the page, its style sheets or its scripts name, or any file in `public` (or in `assets`). If a script puts a file's name together from parts, Meltor can't see it: put that file in `public`.

| Option | |
|---|---|
| `props` | values for the page (JSON) |
| `duration`, `width`, `height`, `alpha` | instead of the page's `<meta name="meltor">` |
| `scale` | pixels of the video for one CSS pixel. Default: the video's shorter side / 1080. With 1 the page is laid out in the video's own size |
| `name` | short name for messages and `--force`; give one when a page is used twice |
| `publicDir`, `assets` | another folder than `public`, and which files of it this page uses |
| `alias` | import names to replace in module scripts, e.g. `{ "@lib": "./lib" }` |
| `tabs` | browser tabs that draw at the same time (3) |

Fonts: `system-ui` is another font on another computer. For the same picture everywhere, put a font file next to the page and use `@font-face`.

## Graphics memory

A 4K title takes about 1 GB of graphics memory, a 4K page full of effects (`backdrop-filter`, blur, blend modes) up to 3 GB. When it runs short, Chrome leaves out effects without an error. So Meltor watches it: the clip is drawn with fewer tabs, once more, or not at all, with a message that says how much is free and needed.

## In another plugin

`html()` returns a [clip](../../docs/plugins.md) like any other, so a plugin can draw with it. Props that are known only when the clip renders, such as the words of a recording, go into a second `html()`:

```ts
const page = (words?: Word[]) => html(PAGE, { alpha: true, assets: [], props: { style, words } }), base = page();
return {
  ...base, plugin: "meltor-plugin-x 0.1.0", recipe: `meltor-plugin-x 0.1.0, ${base.recipe}`,
  options: { style, model },                                                  // what decides the words, instead of the words
  inputs: async (ctx) => [...await base.inputs(ctx), ctx.resolve(recording)],
  render: async (out, ctx) => page(await listen(ctx)).render(out, ctx),
  still: async (second, out, ctx) => page(await listen(ctx)).still!(second, out, ctx),
};
```

## How it draws

The page is drawn into a canvas ([HTML in canvas](https://github.com/WICG/html-in-canvas), which new versions of Chrome have), so it stays on the graphics card until it has the encoder's format. Meltor's browser can do this; another one (`--browser`) needs to be as new. On an RTX 4070 laptop, a 4K title is drawn at up to 60 frames per second (34 to 52 for a whole clip, with the start and the encoder), and a transparent lower third at about 45.

MIT.
