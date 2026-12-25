/** The same frame is the same picture every time, in any tab and order, and shows the right moment. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { at, draw, type Files, folder, fps, height, redFrom, skip, width } from "./draw.ts";

const range = (n: number, from = 0, step = 1): number[] => Array.from({ length: Math.ceil((n - from) / step) }, (_, i) => from + i * step);
const hash = (b: Buffer | undefined): string => createHash("sha256").update(b!).digest("hex").slice(0, 12);
const row = (style: string, more = ""): string => `<!doctype html><style>body{margin:0;background:#000;overflow:hidden}.r{position:absolute;top:0;left:0;width:20px;height:90px;background:#f00}${style}</style>${more}`;

/** A bit of everything that moves. */
const EVERYTHING: Files = {
  "page.html": `<!doctype html><style>
    body { margin: 0; background: linear-gradient(90deg, #123, #456); font: 12px sans-serif; color: #fff }
    @keyframes go { from { transform: translateX(0) rotate(0) } to { transform: translateX(90px) rotate(270deg) } }
    @keyframes blink { 50% { opacity: .2 } }
    #a { width: 12px; height: 12px; background: red; animation: go 1.3s ease-in-out .2s both }
    #b { width: 9px; height: 9px; background: lime; animation: blink .37s infinite }
    #c { width: 10px; height: 10px; background: cyan; transition: width .8s ease-out }
    #c.wide { width: 120px }
    canvas { position: absolute; right: 0; top: 0 }
  </style><div id=a></div><div id=b></div><div id=c></div><p id=t></p><x-dot></x-dot>
  <svg width=40 height=12><rect width=10 height=10 fill=gold><animate attributeName=x from=0 to=30 dur=1.1s repeatCount=indefinite /></rect></svg>
  <iframe src=inner.html style="position:absolute;left:60px;top:60px;width:60px;height:20px;border:0"></iframe>
  <canvas width=60 height=60></canvas>
  <script>
    customElements.define("x-dot", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "closed" }).innerHTML = "<style>@keyframes g{to{width:100px}}i{display:block;height:4px;width:1px;background:hotpink;animation:g 2s}</style><i></i>"; } });
    setTimeout(() => c.classList.add("wide"), 250);
    a.addEventListener("animationend", () => { t.append("!"); t.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, direction: "alternate", iterations: Infinity }); });
    c.ontransitionend = () => { c.classList.remove("wide"); };
    let n = 0; setInterval(() => { t.firstChild ? t.firstChild.data = ++n + " " + Date.now() % 1e5 + " " + Math.round(performance.now()) : t.prepend("0"); }, 70);
    const g = document.querySelector("canvas").getContext("2d");
    // Goes on from where it was: only right if no frame is left out.
    let x = 30, y = 30; (function walk() { x += Math.random() * 6 - 3; y += Math.random() * 6 - 3; g.fillStyle = "hsl(" + x * 9 + " 90% 60%)"; g.fillRect(x, y, 5, 5); requestAnimationFrame(walk); })();
  </script>`,
  "inner.html": "<style>@keyframes s{to{margin-left:50px}}b{display:block;width:5px;height:5px;background:orange;animation:s .9s infinite}</style><b></b>",
};

test("each frame is the same in one tab, in three, and alone", { skip }, async () => {
  const [one, three, alone] = await Promise.all([draw(EVERYTHING, { tabs: [range(60)] }), draw(EVERYTHING, { tabs: [range(60, 0, 3), range(60, 1, 3), range(60, 2, 3)] }), draw(EVERYTHING, { tabs: [[7], [41], [59]] })]);
  assert.equal(one.frames.size, 60);
  assert.equal(new Set([...one.frames.values()].map(hash)).size, 60, "something moves in every frame");
  for (const f of range(60)) assert.equal(hash(three.frames.get(f)), hash(one.frames.get(f)), `frame ${f} in three tabs`);
  for (const f of [7, 41, 59]) assert.equal(hash(alone.frames.get(f)), hash(one.frames.get(f)), `frame ${f} alone`);
});

test("animations stand still while the page loads, however long that takes", { skip }, async () => {
  const lines: string[] = [];
  await draw({ "page.html": `<!doctype html><style>@keyframes m { to { left: 90px } } i { position: absolute; left: 0; width: 9px; height: 9px; background: red; animation: m .3s both }</style>
    <script>for (const e of ["start", "end"]) document.addEventListener("animation" + e, (x) => console.log(e, x.target.id, Math.round(performance.now())));</script>
    <i id=now></i><i id=soon style="animation-delay: 10ms"></i><i id=later style="animation-delay: .1s"></i><img src=slow.svg>
    <script>meltor.wait((async () => { for (let i = 0; i < 40; i++) await fetch("page.html"); await new Promise((done) => { const v = new Worker(URL.createObjectURL(new Blob(["setTimeout(() => postMessage(0), 700)"]))); v.onmessage = done; }); })());</script>`, "slow.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' }, { tabs: [range(20)], log: (l) => lines.push(l) });
  assert.deepEqual(lines, ["start now 0", "start soon 33", "start later 100", "end now 300", "end soon 333", "end later 400"]);
});

test("tabs that are ahead wait, and the slow one still gets through", { skip, timeout: 20_000 }, async () => {
  let first = (): void => {};
  const slow = new Promise<void>((done) => { first = done; });
  // More frames are waiting than Chrome has connections to one address.
  const { frames } = await draw({ "page.html": "<script>if (!meltor.props) throw 1</script>" }, { tabs: [[40], range(9, 1, 1), range(18, 10, 1), range(27, 19, 1)], arrived: (f) => (f === 40 ? Promise.resolve(first()) : slow) });
  assert.equal(frames.size, 25);
});

/** Pages with a red bar that should be `x` pixels from the left, `t` seconds in. */
const MOVES: Record<string, { page: string; x: (t: number) => number }> = {
  "a CSS animation with a delay": { page: row("@keyframes m{to{left:120px}}.r{animation:m 1s linear .5s forwards}", "<div class=r></div>"), x: (t) => 120 * Math.min(1, Math.max(0, t - 0.5)) },
  "an animation that is paused by a class": { page: row("@keyframes m{to{left:120px}}.r{animation:m 2s linear forwards}.stop{animation-play-state:paused}", "<div class=r></div><script>const { classList } = document.querySelector('.r'); setTimeout(() => classList.add('stop'), 500); setTimeout(() => classList.remove('stop'), 1000)</script>"), x: (t) => 60 * (t < 0.5 ? t : Math.max(0.5, t - 0.5)) },
  "a transition that a timer starts": { page: row(".r{transition:left 1s linear}", "<div class=r></div><script>setTimeout(() => { document.querySelector('.r').style.left = '120px' }, 500)</script>"), x: (t) => 120 * Math.min(1, Math.max(0, t - 0.5)) },
  "element.animate() at double speed": { page: row("", "<div class=r></div><script>const a = document.querySelector('.r').animate([{ left: 0 }, { left: '120px' }], { duration: 2000, fill: 'forwards' }); a.playbackRate = 2; if (a.playbackRate !== 2) throw 1</script>"), x: (t) => 120 * Math.min(1, t) },
  "an animation that turns around": { page: row("", "<div class=r></div><script>const a = document.querySelector('.r').animate([{ left: 0 }, { left: '120px' }], { duration: 1000, fill: 'both' }); a.finished.then(() => a.reverse())</script>"), x: (t) => (t <= 1 ? 120 * t : Math.max(0, 120 * (2 - t))) },
  "requestAnimationFrame": { page: row("", "<div class=r></div><script>requestAnimationFrame(function f(t) { document.querySelector('.r').style.left = t * .05 + 'px'; requestAnimationFrame(f) })</script>"), x: (t) => 50 * t },
  "meltor.onFrame": { page: row("", "<div class=r></div><script>meltor.onFrame(async (t, frame) => { await null; if (frame !== Math.round(t * meltor.fps)) throw 1; document.querySelector('.r').style.left = t * meltor.props.speed + 'px' })</script>"), x: (t) => 40 * t },
  "await in a chain of timers": { page: row("", "<div class=r></div><script>(async () => { for (let i = 1; ; i++) { await new Promise((r) => setTimeout(r, 100)); document.querySelector('.r').style.left = i * 5 + 'px' } })()</script>"), x: (t) => 5 * Math.floor(t * 10 + 1e-6) },
  "an SVG animation": { page: row("svg{position:absolute;left:0;top:0}", "<svg width=160 height=90><rect width=20 height=90 fill=red><animate attributeName=x from=0 to=120 dur=2s fill=freeze /></rect></svg>"), x: (t) => 60 * t },
};
for (const [name, { page, x }] of Object.entries(MOVES)) test(name, { skip }, async () => {
  const seconds = [0, 0.4, 0.8, 1.2, 1.7], { frames } = await draw({ "page.html": page }, { tabs: [seconds.map((t) => t * fps)], options: { props: { speed: 40 } } });
  for (const t of seconds) assert.ok(Math.abs(redFrom(frames.get(t * fps), 45) - x(t)) <= 2.01, `${t} s: at ${redFrom(frames.get(t * fps), 45)}, not ${x(t)}`);
});

test("files that arrive late are waited for", { skip }, async () => {
  const square = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#0f0"/></svg>';
  const { frames } = await draw({
    "page.html": row(".on{position:absolute;inset:0;background:url(green.svg)}", `<div id=d></div><script>
      setTimeout(async () => { const { left } = await (await fetch("data.json")).json(); document.body.insertAdjacentHTML("beforeend", "<div class=r style='left:" + left + "px'>"); }, 100);
      setTimeout(() => { d.className = "on"; }, 200);
      setTimeout(() => { document.body.insertAdjacentHTML("beforeend", "<img src='/blue.svg' style='position:absolute;left:0;top:0'>"); }, 300);
    </script>`),
    "data.json": '{ "left": 70 }', "green.svg": square, "public/blue.svg": square.replace("#0f0", "#00f"),
  }, { tabs: [[2, 3, 6, 9]] });
  assert.equal(redFrom(frames.get(2), 45), -1);
  assert.equal(redFrom(frames.get(3), 45), 70, "fetch");
  assert.deepEqual(at(frames.get(6), 5, 5), [0, 255, 0, 255], "a background that a class brings");
  assert.deepEqual(at(frames.get(9), 5, 5), [0, 0, 255, 255], "a new <img>");
});

test("the clock stands still for meltor.wait(), but timers without a delay go on", { skip }, async () => {
  const { frames } = await draw({ "page.html": row("", `<div class=r></div><script type=module>
    const r = document.querySelector(".r");
    await meltor.wait((async () => { await fetch("data.json"); for (let i = 0; i < 3; i++) await new Promise((done) => setTimeout(done, 0)); })());
    if (performance.now() !== 0) throw new Error("time went on");
    r.style.left = "50px";
    let n = 0; (function again() { n++; setTimeout(again, 0); })(); // must not hang
  </script>`), "data.json": "{}" }, { tabs: [[0, 5]] });
  assert.deepEqual([0, 5].map((f) => redFrom(frames.get(f), 45)), [50, 50]);
});

test("WebGL in the page is in the picture", { skip }, async (t) => {
  const { frames, renderer } = await draw({ "page.html": row("canvas{position:absolute;left:0;top:0}", `<canvas width=160 height=90></canvas><script>const g = document.querySelector("canvas").getContext("webgl");
    if (g) requestAnimationFrame(function f(t) { g.clearColor(t / 1000, 1, 0, 1); g.clear(g.COLOR_BUFFER_BIT); requestAnimationFrame(f); });</script>`) }, { tabs: [[0, 18, 30]] });
  if (renderer === "none") return t.skip("no WebGL here");
  assert.deepEqual([0, 18, 30].map((f) => at(frames.get(f), 80, 45)), [[0, 255, 0, 255], [153, 255, 0, 255], [255, 255, 0, 255]]);
});

test("a video shows the frame of the moment", { skip }, async (t) => {
  // Each frame is a grey of its own: frame n has the luma 2 n + 20.
  const { dir, remove } = folder({}), film = join(dir, "film.webm");
  t.after(remove);
  try { execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=160x90:r=30:d=2,format=yuv420p,geq=lum='2*N+20':cb=128:cr=128", "-c:v", "libvpx-vp9", "-b:v", "2M", film], { stdio: "ignore" }); } catch { return t.skip("needs an ffmpeg with VP9"); }
  const { frames } = await draw({ "page.html": row("video{position:absolute;left:0;top:0}", "<video src=film.webm autoplay loop muted></video>"), "film.webm": readFileSync(film) }, { tabs: [[0, 1, 20, 21, 59, 65]] });
  const shown = [0, 1, 20, 21, 59, 65].map((f) => (at(frames.get(f), 80, 45)[0]! / 255) * 219 + 16);
  for (const [i, f] of [0, 1, 20, 21, 59, 5].entries()) assert.ok(Math.abs(shown[i]! - (2 * f + 20)) < 1, `${shown}`);
});

test("the size of a CSS pixel", { skip }, async () => {
  const { frames } = await draw({ "page.html": row(".r{left:calc(100vw - 20px)}", "<div class=r></div><script>if (innerWidth !== 80 || devicePixelRatio !== 2) throw new Error(innerWidth + ' ' + devicePixelRatio)</script>") }, { tabs: [[0]], scale: 2 });
  assert.equal(redFrom(frames.get(0), height - 1), width - 40);
});
