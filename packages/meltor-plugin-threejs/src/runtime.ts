/** Runs in the page, before the scene is loaded. Plain JavaScript in a string, so that it needs no build of its own. */
export const RUNTIME = String.raw`(() => {
  // The scene's clock: it stands still while a frame is drawn, and only Meltor moves it.
  let now = 0;
  const RealDate = Date, epoch = RealDate.UTC(2026, 0, 1), realFrame = requestAnimationFrame.bind(window);
  performance.now = () => now;
  window.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(epoch + now); } static now() { return epoch + now; } };
  let seed = 1;
  Math.random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let queue = null, ids = 0;
  window.requestAnimationFrame = (f) => { if (!queue) return realFrame(() => f(now)); queue.set(++ids, f); return ids; };
  window.cancelAnimationFrame = (id) => { queue?.delete(id); };

  // Keep the drawing readable after the frame, whatever the scene asks for.
  let kind = "";
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, o) {
    const webgl = /^webgl/.test(type), c = getContext.call(this, type, webgl ? { ...o, preserveDrawingBuffer: true, powerPreference: "high-performance" } : o);
    if (c && this === canvas) kind = webgl ? "webgl" : type;
    return c;
  };

  const canvas = document.createElement("canvas");
  let stage, update, bytes, packs = [];
  const post = async (body) => { const r = await fetch("/frame", { method: "POST", body }); if (!r.ok) throw new Error("Meltor could not store the frame"); };

  window.meltor = {
    async start(s) {
      stage = s;
      Object.assign(canvas, { width: s.width, height: s.height });
      canvas.style.cssText = "display:block;width:" + s.width + "px;height:" + s.height + "px";
      document.body.append(canvas);
      const scene = await import("/scene.js");
      if (typeof scene.default !== "function") throw new Error("the scene must export a function by default: ({ canvas, width, height }) => { ...; return (t) => { ... } }");
      const asset = (p) => "/public/" + String(p).replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
      update = await scene.default({ canvas, width: s.width, height: s.height, fps: s.fps, frames: s.frames, duration: s.duration, props: s.props, asset });
      if (typeof update !== "function") throw new Error("the scene's default export must return a function (t) => { ... } that draws second t; it returned " + typeof update);
      if (!kind) throw new Error("the scene never used the canvas it was given: new WebGLRenderer({ canvas })");
      queue = new Map();
      bytes = s.width * s.height * 4;
      if (kind !== "webgl") return kind;
      const gl = canvas.getContext("webgl2") || canvas.getContext("webgl"), info = gl.getExtension("WEBGL_debug_renderer_info");
      return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    },

    /** Draw and send the frames first ... first + count - 1. The next frame is drawn while the last one is on its way. */
    async draw(first, count) {
      let sending = Promise.resolve();
      for (let f = first; f < first + count; f++) {
        now = (f * 1000) / stage.fps;
        const due = queue;
        queue = new Map();
        for (const g of due.values()) g(now);
        try { await update(now / 1000, f); } catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { stack: "at second " + (now / 1000).toFixed(3) + " (frame " + f + "): " + (e?.stack ?? e) }); }
        if (canvas.width !== stage.width || canvas.height !== stage.height) throw new Error("the scene made the canvas " + canvas.width + "x" + canvas.height + " instead of " + stage.width + "x" + stage.height + ". Use renderer.setSize(width, height, false) and no setPixelRatio");
        const pixels = await read(f);
        await sending;
        sending = post(pixels);
        sending.catch(() => {});
      }
      await sending;
    },
  };

  async function read(f) {
    if (kind !== "webgl") {
      const flat = Object.assign(document.createElement("canvas"), { width: stage.width, height: stage.height }), d = getContext.call(flat, "2d", { willReadFrequently: true });
      d.setTransform(1, 0, 0, -1, 0, stage.height); // upside down, as WebGL gives it
      d.drawImage(canvas, 0, 0);
      const p = d.getImageData(0, 0, stage.width, stage.height).data;
      for (let i = 0; i < p.length; i += 4) { const a = p[i + 3]; if (a !== 255) { p[i] = p[i] * a / 255; p[i + 1] = p[i + 1] * a / 255; p[i + 2] = p[i + 2] * a / 255; } }
      return p;
    }
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (gl.isContextLost()) throw new Error("the graphics card dropped the scene (out of graphics memory?)");
    if (!gl.fenceSync) { const p = new Uint8Array(bytes); gl.readPixels(0, 0, stage.width, stage.height, gl.RGBA, gl.UNSIGNED_BYTE, p); return p; }
    const target = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    const slot = packs[f % 2] ??= { buffer: gl.createBuffer(), data: new Uint8Array(bytes) };
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
    gl.readPixels(0, 0, stage.width, stage.height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) await new Promise((r) => setTimeout(r, 0));
    gl.deleteSync(fence);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, slot.data);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    return slot.data;
  }
})()`;
