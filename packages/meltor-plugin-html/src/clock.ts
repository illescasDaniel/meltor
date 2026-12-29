/**
 * Runs in the page before anything of the user's. Plain JavaScript in a string, so that it needs no build of its own.
 *
 * The browser's own clocks go on behind it. So nothing in the page may look at them: scripts get other clocks, and
 * animations are held at almost no speed while their times are set by hand. (Pausing them instead would be visible: to scripts as
 * `playState`, and `animation-play-state` would no longer work.)
 */
export const CLOCK = String.raw`(() => {
  const host = top.meltorHost;
  if (!host) return;
  const { stage } = host, epoch = Date.UTC(2026, 0, 1), root = document;
  let now = host.now; // milliseconds
  const real = { frame: requestAnimationFrame.bind(window), later: setTimeout.bind(window), clear: clearTimeout.bind(window) };
  /** Real frames of the browser send the events of animations and lay out what observers look at. */
  const realFrame = () => new Promise((done) => real.frame(() => done()));
  const channel = new MessageChannel(), turns = [];
  channel.port1.onmessage = () => turns.shift()();
  /** Lets what the page has started go on: promises, messages, React's scheduler. */
  const turn = () => new Promise((done) => { turns.push(done); channel.port2.postMessage(0); });

  // Scripts' clocks.
  const RealDate = Date;
  window.Date = class Date extends RealDate { constructor(...a) { if (a.length) super(...a); else super(epoch + now); } static now() { return epoch + now; } };
  performance.now = () => now;
  Object.defineProperty(Event.prototype, "timeStamp", { get: () => now, configurable: true });
  Object.defineProperty(document.timeline, "currentTime", { get: () => now, configurable: true });

  // The same random numbers each time.
  let seed = 1;
  const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  Math.random = random;
  crypto.getRandomValues = (a) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < b.length; i++) b[i] = random() * 256; return a; };
  if (crypto.randomUUID) crypto.randomUUID = () => { const h = Array.from({ length: 32 }, (_, i) => (i === 12 ? 4 : i === 16 ? 8 + Math.floor(random() * 4) : Math.floor(random() * 16)).toString(16)).join(""); return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-"); };

  // Timers and frames.
  let ids = 0, frames = new Map(), wake = () => {};
  const timers = new Map();
  const timer = (repeat) => (f, delay = 0, ...args) => {
    const wait = Math.max(repeat ? 1 : 0, Number(delay) || 0), id = ++ids;
    timers.set(id, { due: now + wait, every: repeat ? wait : 0, soon: wait < 1, call: typeof f === "function" ? () => f.apply(window, args) : () => (0, eval)(String(f)) });
    if (wait < 1) wake();
    return id;
  };
  window.setTimeout = timer(false);
  window.setInterval = timer(true);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(Number(id)); };
  window.requestAnimationFrame = (f) => { frames.set(++ids, f); return ids; };
  window.cancelAnimationFrame = (id) => { frames.delete(id); };
  window.requestIdleCallback = (f) => window.setTimeout(() => f({ didTimeout: false, timeRemaining: () => 50 }), 1);
  window.cancelIdleCallback = window.clearTimeout;
  /** An error in one callback doesn't stop the others, as in a browser. */
  const safely = (f) => { try { f(); } catch (e) { fail(e); } };

  // What the picture has to wait for.
  const pending = new Map();
  const track = (what, promise) => { const key = {}; pending.set(key, { what, promise: promise.then(() => {}, () => {}).then(() => { pending.delete(key); }) }); return promise; };
  const realFetch = window.fetch;
  window.fetch = (...a) => track("fetch(" + String(a[0]?.url ?? a[0]) + ")", (async () => {
    const r = await realFetch(...a), whole = r.body && !/^(HEAD)$/i.test(a[1]?.method ?? "") ? await r.arrayBuffer() : null;
    const again = new Response(whole, { status: r.status || 200, statusText: r.statusText, headers: r.headers });
    for (const k of ["url", "redirected", "type"]) Object.defineProperty(again, k, { value: r[k] });
    return again;
  })());
  const realSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...a) { track("an XMLHttpRequest", new Promise((done) => this.addEventListener("loadend", done))); return realSend.apply(this, a); };

  // Animations: CSS, transitions and element.animate().
  // At a speed of exactly 0, Chrome leaves out the ones in their delay and drops the effect of paused ones.
  const STILL = 1e-12;
  const A = Animation.prototype, held = new WeakMap(), own = Object.getOwnPropertyDescriptor(A, "playbackRate"), realPlay = A.play, realFinish = A.finish;
  const rateOf = (a) => own.get.call(a), setRate = (a, r) => own.set.call(a, r);
  const isStill = (a) => Math.abs(rateOf(a)) === STILL;
  const endOf = (a) => Number(a.effect?.getComputedTiming().endTime ?? 0);
  const hold = (a) => {
    let h = held.get(a);
    if (!h) held.set(a, h = { rate: rateOf(a), at: now, phase: "", ran: true });
    if (!isStill(a)) setRate(a, h.rate < 0 ? -STILL : STILL);
    return h;
  };
  const change = (a, rate) => { const h = hold(a), turned = rate < 0 !== h.rate < 0; h.rate = rate; if (turned) setRate(a, rate < 0 ? -STILL : STILL); };
  Object.defineProperty(A, "playbackRate", { configurable: true, get() { return held.get(this)?.rate ?? rateOf(this); }, set(v) { change(this, Number(v)); } });
  A.updatePlaybackRate = function (v) { change(this, Number(v)); };
  A.play = function () {
    const h = hold(this), t = this.currentTime, end = endOf(this);
    if (h.rate > 0 && (t === null || t < 0 || t >= end)) this.currentTime = 0;
    else if (h.rate < 0 && (t === null || t <= 0 || t > end)) this.currentTime = end;
    h.at = now;
    realPlay.call(this);
  };
  A.reverse = function () { change(this, -hold(this).rate); this.play(); };
  A.finish = function () { setRate(this, hold(this).rate); realFinish.call(this); };
  const realAnimate = Element.prototype.animate;
  Element.prototype.animate = function (...a) { const x = realAnimate.apply(this, a); if (x.timeline === root.timeline) hold(x); return x; };

  const shadows = new Set(), realShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (o) { const s = realShadow.call(this, o); shadows.add(s); return s; };

  // Events of animations leave with a real frame. That takes time, so only pages that listen wait for it.
  let listens = false;
  const EVENT = /^(animation|transition)(start|run|end|cancel|iteration)$/, realListen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...a) { if (EVENT.test(type)) listens = true; return realListen.call(this, type, ...a); };
  const ON = ["animationstart", "animationend", "animationiteration", "animationcancel", "transitionrun", "transitionstart", "transitionend", "transitioncancel"].map((e) => "on" + e);
  for (const target of [HTMLElement.prototype, SVGElement.prototype, Document.prototype, window]) for (const name of ON) {
    const d = Object.getOwnPropertyDescriptor(target, name);
    if (d?.set) Object.defineProperty(target, name, { ...d, set(f) { if (f) listens = true; d.set.call(this, f); } });
  }

  const animations = () => [root, ...shadows].flatMap((r) => r.getAnimations());
  /** Takes a new animation off the browser's clock, which may have moved it already. */
  const begin = (a) => { const running = a.playState === "running", h = hold(a); if (running) a.currentTime = 0; return h; };
  // Loading takes real time, and an animation that runs meanwhile sends events: its start, and its end when it is put back. So
  // each is held before the first frame it would move in: asking for them here also makes the ones that new styles bring.
  let loading = true;
  (function early() { if (!loading) return; for (const a of animations()) if (a.timeline === root.timeline && !held.has(a)) begin(a); real.frame(early); })();
  /** Moves every animation to the time of the clock. New ones start here. */
  function animate() {
    let events = false;
    for (const a of animations()) {
      if (a.timeline !== root.timeline) continue; // it follows a scroll position
      let h = held.get(a);
      const running = a.playState === "running";
      if (!h) h = begin(a);
      else if ((running || h.ran) && isStill(a)) { // one that was just paused has run until now
        const t = (a.currentTime ?? 0) + (now - h.at) * h.rate, end = endOf(a);
        if ((h.rate > 0 && t >= end) || (h.rate < 0 && t <= 0)) { a.finish(); events = true; } else a.currentTime = t;
      }
      [h.at, h.ran] = [now, running];
      if (!(a instanceof CSSAnimation || a instanceof CSSTransition)) continue;
      const c = a.effect?.getComputedTiming(), phase = (c?.progress == null) + " " + c?.currentIteration;
      if (phase !== h.phase) [h.phase, events] = [phase, true];
    }
    return events && listens;
  }

  // Animations inside SVG (<animate> and the like) have a clock for each picture.
  const svgs = new Map();
  function animateSvg() {
    for (const s of root.querySelectorAll("svg")) if (!s.ownerSVGElement && s.querySelector("animate,animateTransform,animateMotion,set")) {
      if (!svgs.has(s)) { svgs.set(s, now); s.pauseAnimations(); }
      s.setCurrentTime((now - svgs.get(s)) / 1000);
    }
  }

  // Videos: held, and moved to their place before a frame is drawn.
  const videos = new WeakMap(), M = HTMLMediaElement.prototype, realPause = M.pause, paused = Object.getOwnPropertyDescriptor(M, "paused");
  const video = (v) => { let s = videos.get(v); if (!s) { videos.set(v, s = { playing: v.autoplay || !paused.get.call(v), at: now, t: v.autoplay ? 0 : v.currentTime }); realPause.call(v); } return s; };
  M.play = function () { const s = video(this); if (!s.playing) Object.assign(s, { playing: true, at: now, t: this.currentTime }); return Promise.resolve(); };
  M.pause = function () { const s = video(this); if (s.playing) Object.assign(s, { t: place(this, s), playing: false, moved: true }); };
  Object.defineProperty(M, "paused", { configurable: true, get() { return !video(this).playing; } });
  const place = (v, s) => { const t = s.t + (s.playing ? ((now - s.at) / 1000) * v.playbackRate : 0), d = v.duration || 0; return v.loop && d ? t % d : Math.min(t, d); };
  async function showVideos() {
    for (const v of root.querySelectorAll("video")) {
      const s = video(v);
      if (!v.currentSrc && !v.src && !v.querySelector("source")) continue;
      v.preload = "auto";
      if (v.readyState < 2) await within("the video " + (v.currentSrc || v.src), new Promise((done, stop) => {
        const bad = () => stop(new Error("the video " + (v.currentSrc || v.src) + " can't be played" + (v.error?.message ? ": " + v.error.message : "")));
        if (v.error || v.networkState === 3) bad();
        realListen.call(v, "loadeddata", done, { once: true });
        realListen.call(v, "error", bad, { once: true });
        for (const x of v.querySelectorAll("source")) realListen.call(x, "error", () => { if (v.networkState === 3) bad(); }, { once: true });
        if (v.readyState === 0 && v.networkState !== 2) v.load();
      }));
      // A little after the start of the picture's time: exactly on it, rounding could show the one before.
      const t = s.playing || s.moved ? Math.min(place(v, s) + 0.001, Math.max(0, v.duration - 0.001)) : v.currentTime;
      s.moved = false;
      if (Math.abs(v.currentTime - t) < 1e-6 && !v.seeking && s.shown) continue;
      const shown = new Promise((done) => v.requestVideoFrameCallback(done)), sought = new Promise((done) => realListen.call(v, "seeked", done, { once: true }));
      v.currentTime = t;
      await within("a frame of the video " + v.currentSrc, sought);
      // There is no new picture if the frame is the one that was there.
      await Promise.race([shown, realFrame().then(realFrame).then(realFrame)]);
      s.shown = true;
    }
  }

  const getContext = HTMLCanvasElement.prototype.getContext;
  // Without this, a WebGL picture is gone when the page is painted into Meltor's canvas.
  HTMLCanvasElement.prototype.getContext = function (type, o) { return getContext.call(this, type, /webgl/.test(type) ? { ...o, preserveDrawingBuffer: true } : o); };

  // What would run on the real clock and can't be held.
  document.startViewTransition = () => { throw new Error("document.startViewTransition() is not supported in a Meltor page: use CSS animations or transitions"); };
  for (const [target, names] of [[window, ["scroll", "scrollTo", "scrollBy"]], [Element.prototype, ["scroll", "scrollTo", "scrollBy", "scrollIntoView"]]]) for (const name of names) {
    const f = target[name];
    target[name] = function (...a) { return f.apply(this, a[0]?.behavior ? [{ ...a[0], behavior: "instant" }] : a); };
  }

  // Errors stop the render: a page that is half built should not end up in a video.
  const fail = (e) => host.fail(e?.stack ?? String(e));
  realListen.call(window, "error", (e) => { if (e instanceof ErrorEvent && !/ResizeObserver loop/.test(e.message)) host.fail(e.error?.stack ?? e.message, e.filename + ":" + e.lineno + ":" + e.colno); });
  realListen.call(window, "unhandledrejection", (e) => fail(e.reason));
  realListen.call(document, "securitypolicyviolation", (e) => host.fail("the page loads " + e.blockedURI + ". A scene can only use local files, so that it looks the same tomorrow: save it next to the page"));

  const within = (what, promise) => {
    let id;
    const late = new Promise((_, stop) => { id = real.later(() => stop(new Error("waited 30 seconds for " + what)), 30000); });
    return Promise.race([promise, late]).finally(() => real.clear(id));
  };
  const draws = [];

  /** A timer without a delay means "right after this", not a time in the video. One that starts itself again and again has to stop somewhere. */
  async function runSoon() {
    for (let round = 0; round < 50; round++) {
      const soon = [...timers].filter(([, x]) => x.soon);
      if (!soon.length) return;
      for (const [id, x] of soon) if (timers.delete(id)) safely(x.call);
      await turn();
    }
  }

  /** Waits until nothing is loading any more. */
  async function settle() {
    for (;;) {
      await turn();
      await turn();
      await runSoon();
      if (pending.size) {
        const [p] = pending.values();
        await within(p.what, Promise.race([p.promise, new Promise((done) => { wake = done; })]));
        continue;
      }
      for (const i of root.querySelectorAll("img[loading=lazy]")) i.loading = "eager";
      const image = [...root.images].find((i) => !i.complete);
      if (image) { await within("the image " + (image.currentSrc || image.src), new Promise((done) => { realListen.call(image, "load", done, { once: true }); realListen.call(image, "error", done, { once: true }); })); continue; }
      const sheet = [...root.querySelectorAll("link[rel~=stylesheet]")].find((l) => l.href && !l.disabled && !l.sheet && !l.meltorTried);
      if (sheet) { sheet.meltorTried = true; await within("the style sheet " + sheet.href, new Promise((done) => { realListen.call(sheet, "load", done, { once: true }); realListen.call(sheet, "error", done, { once: true }); })); continue; }
      root.documentElement.offsetWidth; // the layout asks for the fonts it needs
      if (root.fonts.status === "loading") { await within("the fonts", root.fonts.ready); continue; }
      return;
    }
  }

  const page = {
    async start() {
      if (ON.some((name) => root.querySelector("[" + name + "]"))) listens = true;
      for (const e of root.querySelectorAll("*")) if (e.shadowRoot) shadows.add(e.shadowRoot);
      for (const f of root.querySelectorAll("iframe")) if (!host.pages.some((p) => p.window === f.contentWindow)) throw new Error("an <iframe> in a page can only show another .html file, by its src");
      await settle();
      // Once here, a picture is there at once when a class or a script asks for it as a background.
      page.pictures = host.pictures.map((src) => Object.assign(new Image(), { src }));
      await Promise.all([...page.pictures, ...root.images].map((i) => i.decode().catch(() => {})));
      await realFrame(); // observers look at the first layout
      await settle();
    },
    /** One frame further. Everything happens in the same order in each tab, also in those that don't draw this frame. */
    async step(t) {
      loading = false;
      for (;;) {
        let id, next;
        for (const [i, x] of timers) if (!x.soon && x.due <= t && (!next || x.due < next.due)) [id, next] = [i, x];
        if (!next) break;
        now = Math.max(now, next.due);
        if (next.every) next.due += next.every; else timers.delete(id);
        safely(next.call);
        await turn();
        await runSoon();
      }
      now = t;
      if (animate()) { await realFrame(); await turn(); }
      const due = frames;
      frames = new Map();
      for (const f of due.values()) safely(() => f(now));
      await settle();
      if (animate()) { await realFrame(); await settle(); animate(); }
      animateSvg();
    },
    /** Before this frame is drawn. */
    async show(t, frame) {
      for (const f of draws) await f(t / 1000, frame);
      await settle();
      animate();
      await showVideos();
    },
  };
  window.meltor = {
    props: structuredClone(stage.props), fps: stage.fps, duration: stage.duration, frames: stage.frames,
    onFrame(f) { if (typeof f !== "function") throw new TypeError("meltor.onFrame() takes a function: meltor.onFrame((t) => { ... })"); draws.push(f); },
    wait(p) { return track("a promise given to meltor.wait() (timers with a delay stand still meanwhile)", Promise.resolve(p)); },
  };
  host.add({ window, document: root, ...page });
})()`;
