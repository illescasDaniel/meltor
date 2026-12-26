const $ = (id) => document.getElementById(id), calm = matchMedia("(prefers-reduced-motion: reduce)");
const player = $("player"), code = $("code"), seek = $("seek"), total = Number($("timeline").dataset.total);

// The film moves the playhead, lights the clips on screen and the lines that put them there.
const clips = [...document.querySelectorAll(".clip")].map((el) => ({ el, line: code.querySelector(`[data-clip="${el.dataset.clip}"]`), start: Number(el.dataset.start), end: Number(el.dataset.end), on: false }));
let latest, reading = false, lane = 0, target;
const measure = () => { lane = document.querySelector(".scrub").clientWidth; };

function show(t) {
  $("playhead").style.transform = `translateX(${(Math.min(t, total) / total) * lane}px)`;
  $("time").textContent = `${t.toFixed(1)} s`;
  if (document.activeElement !== seek || !player.paused) seek.value = t;
  let newest;
  for (const c of clips) {
    const on = t >= c.start && t < c.end;
    if (on !== c.on) { c.on = on; c.el.classList.toggle("on", on); c.line.classList.toggle("on", on); }
    if (on && c.end - c.start < total && (!newest || c.start >= newest.start)) newest = c;
  }
  if (newest && newest !== latest && !reading) {
    const line = newest.line.getBoundingClientRect(), box = code.getBoundingClientRect();
    target = Math.max(0, Math.min(code.scrollHeight - code.clientHeight, code.scrollTop + line.top - box.top - box.height * 0.4));
    if (calm.matches || player.paused) { code.scrollTop = target; target = undefined; }
  }
  latest = newest;
}
let before = 0;
function tick(now = performance.now()) {
  const passed = Math.min(0.1, (now - before) / 1000);
  before = now;
  show(player.currentTime);
  if (target !== undefined) {
    // By hand: the browser's own smooth scrolling starves next to a playing video.
    const step = (target - code.scrollTop) * (1 - Math.exp(-passed * 8));
    if (reading || Math.abs(target - code.scrollTop) < 2) target = undefined; else code.scrollTop += step;
  }
  if (!player.paused) requestAnimationFrame(tick);
}
function go(t) { player.currentTime = t; show(t); }

code.addEventListener("pointerenter", () => { reading = true; });
code.addEventListener("pointerleave", () => { reading = false; });
for (const el of document.querySelectorAll("[data-clip]")) el.addEventListener("click", () => { go(clips.find((c) => c.el.dataset.clip === el.dataset.clip).start + 0.01); start(); });
seek.addEventListener("input", () => go(Number(seek.value)));
player.addEventListener("seeked", () => show(player.currentTime));
player.addEventListener("play", () => { $("play").classList.add("playing"); $("play").setAttribute("aria-label", "Pause"); tick(); });
player.addEventListener("pause", () => { $("play").classList.remove("playing"); $("play").setAttribute("aria-label", "Play"); });

let stopped = false; // by the visitor
const start = () => { stopped = false; return player.play().catch(() => {}); };
const toggle = () => { if (player.paused) start(); else { stopped = true; player.pause(); } };
const sound = (on) => { if (on) quiet(); player.muted = !on; $("sound").setAttribute("aria-pressed", String(on)); };
$("play").addEventListener("click", toggle);
player.addEventListener("click", toggle);
$("sound").addEventListener("click", () => sound(player.muted));
$("watch").addEventListener("click", () => { sound(true); go(0); start(); document.querySelector(".stage").scrollIntoView({ block: "center" }); });

// Videos play only while they are on screen, and not by themselves for people who asked for less motion.
const watcher = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) target.pause();
    else if (!calm.matches && !(target === player && stopped)) target.play().catch(() => {});
  }
}, { threshold: 0.35 });
watcher.observe(player);
for (const v of document.querySelectorAll(".loop")) {
  if (calm.matches) v.controls = true;
  watcher.observe(v);
}

// Sentences to listen to, one at a time. A word lights up when it is said.
const speaker = new Audio(), speakers = [...document.querySelectorAll("[data-speak]")];
let said;
const spoken = (b) => [...b.closest("li").querySelectorAll("[data-at]")];
function follow() {
  if (!said) return;
  for (const w of spoken(said)) w.classList.toggle("said", speaker.currentTime >= Number(w.dataset.at));
  if (!speaker.paused) requestAnimationFrame(follow);
}
function quiet() {
  if (!said) return;
  said.closest("li").classList.remove("speaking");
  said.classList.remove("playing");
  said.setAttribute("aria-label", said.getAttribute("aria-label").replace("Stop", "Play"));
  said = undefined;
  speaker.pause();
}
speaker.addEventListener("ended", quiet);
for (const b of speakers) b.addEventListener("click", () => {
  const again = said === b;
  quiet();
  if (again) return;
  if (!player.muted) sound(false);
  said = b;
  b.closest("li").classList.add("speaking");
  b.classList.add("playing");
  b.setAttribute("aria-label", b.getAttribute("aria-label").replace("Play", "Stop"));
  speaker.src = b.dataset.speak;
  speaker.play().then(follow, () => { if (said === b) quiet(); });
  follow();
});

// The hero melts over the studio while you scroll.
const drips = document.querySelector(".drips"), shape = drips.firstElementChild, wordmark = $("wordmark");
// Middle, half its width and length: shares of the page width, and pixels. Long ones hang beside the film, short ones over its edge.
const DRIPS = [[0.012, 11, 250], [0.034, 7, 120], [0.13, 15, 74], [0.19, 9, 40], [0.335, 12, 60], [0.47, 18, 84], [0.515, 9, 48], [0.66, 13, 70], [0.79, 10, 44], [0.865, 17, 82], [0.968, 8, 150], [0.988, 12, 330]];
function melt() {
  const width = drips.clientWidth, narrow = width < 960, k = calm.matches ? 0.75 : Math.min(1, 0.4 + scrollY / innerHeight);
  let d = "M0 0";
  DRIPS.forEach(([x, r, length], i) => {
    if (narrow && i % 2) return;
    const c = x * width, f = r * 1.5, l = Math.max(f + r, (narrow ? Math.min(length, 74) : length) * Math.min(1, k * (0.8 + ((i * 7) % 5) / 10)));
    d += ` L${c - r - f} 0 Q${c - r} 0 ${c - r} ${f} L${c - r} ${l - r} A${r} ${r} 0 0 0 ${c + r} ${l - r} L${c + r} ${f} Q${c + r} 0 ${c + r + f} 0`;
  });
  shape.setAttribute("d", `${d} L${width} 0 V-2 H0 Z`);
  const { top, height } = wordmark.getBoundingClientRect(), seen = Math.min(1, Math.max(0, (innerHeight - top) / (height * 1.9)));
  wordmark.style.fontVariationSettings = `"YEAR" ${Math.round(1979 + (calm.matches ? 25 : 52 * seen))}`;
}
let waiting = false;
const later = () => { if (!waiting) { waiting = true; requestAnimationFrame(() => { waiting = false; melt(); }); } };
addEventListener("scroll", later, { passive: true });
addEventListener("resize", () => { measure(); show(player.currentTime); later(); });
measure();
melt();

for (const b of document.querySelectorAll("[data-copy]")) b.addEventListener("click", async () => {
  const text = b.textContent;
  try { await navigator.clipboard.writeText($(b.dataset.copy).textContent); b.textContent = "Copied"; } catch { getSelection().selectAllChildren($(b.dataset.copy)); b.textContent = "Selected, copy it now"; }
  setTimeout(() => { b.textContent = text; }, 2000);
});
