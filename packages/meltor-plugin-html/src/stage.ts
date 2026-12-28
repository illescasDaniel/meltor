/**
 * The page around the user's: a canvas with that page in it. Chrome can draw a part of a page into a canvas
 * (https://github.com/WICG/html-in-canvas), so the picture stays in the graphics card, is turned into the encoder's
 * format there, and arrives with its transparency and without a PNG in between.
 */
export const STAGE = String.raw`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden}canvas{display:block}iframe{display:block;border:0}</style><body><script>(() => {
  const errors = [];
  const host = window.meltorHost = {
    now: 0, pages: [], stage: null, pictures: [/*pictures*/],
    add(page) { host.pages.push(page); if (hasLeft()) leave(); },
    fail(text, at) { if (errors.length < 5) errors.push(at && !text.includes("    at ") ? text + "\n    at " + at : text); },
  };
  const check = () => { if (errors.length) throw new Error([...new Set(errors)].join("\n")); };
  const canvas = document.createElement("canvas"), frame = document.createElement("iframe");
  let W, H, scale, pictures, at = -1, leave;
  /** A page that goes somewhere else takes the promises with it that the drawing waits for. */
  const left = new Promise((_, stop) => { leave = () => stop(new Error("the page went to another address or loaded itself again (a link, a form or location), and a clip is one page from start to end")); });
  left.catch(() => {});
  /** Not after document.open(), which keeps the document. */
  const hasLeft = () => host.pages.length > 0 && host.pages[0].document !== frame.contentDocument;

  const ms = (n) => (n * 1000) / host.stage.fps, pages = () => host.pages.filter((p) => p.window.document.defaultView);
  const doing = async (n, work) => {
    try { await work(); check(); } catch (e) { throw new Error("at second " + (ms(n) / 1000).toFixed(3) + " (frame " + n + "): " + (e?.stack ?? e)); }
  };
  const meltor = {
    /** Loads the page. Answers what draws, and how the pixels will arrive. */
    async start(stage, src, zoom, format) {
      [W, H, scale] = [stage.width, stage.height, zoom];
      host.stage = stage;
      if (!canvas.requestPaint) throw new Error("this browser can't draw HTML into a canvas. Use the one of: npx meltor setup");
      Object.assign(canvas, { width: W, height: H });
      canvas.setAttribute("content", "drawable");
      canvas.style.cssText = "width:" + W + "px;height:" + H + "px";
      frame.setAttribute("drawable", "");
      // Zoom, and not a transform: the page then knows its devicePixelRatio, and pictures and canvases can be sharp.
      frame.style.cssText = "zoom:" + scale + ";width:" + Math.ceil(W / scale - 1e-6) + "px;height:" + Math.ceil(H / scale - 1e-6) + "px;" + (stage.alpha ? "" : "background:#fff");
      frame.src = src;
      canvas.append(frame);
      const loaded = new Promise((done) => { frame.onload = () => { if (hasLeft()) leave(); done(); }; });
      document.body.append(canvas);
      await loaded;
      check();
      if (!host.pages.length) throw new Error("the page did not load");
      // With another colour scheme than the page around it, a page gets a solid background.
      if (stage.alpha) frame.style.colorScheme = getComputedStyle(frame.contentDocument.documentElement).colorScheme;
      for (const p of host.pages) await p.start();
      check();
      const gl = canvas.getContext("webgl2", { antialias: false, powerPreference: "high-performance" });
      if (!gl) { pictures = flat(canvas.getContext("2d", { willReadFrequently: true })); return { renderer: "none", format: "rgba" }; }
      if (W % 4) format = "rgba";
      pictures = webgl(gl, format);
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      return { renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)), format };
    },

    /** Moves the clock to a frame, without drawing one. */
    async go(f) {
      while (at < f) { at++; await doing(at, async () => { for (const p of pages()) await p.step(ms(at)); }); host.now = ms(at); }
    },

    /** Draws and sends these frames, in rising order. The next ones are drawn while the last ones are read and sent. */
    async draw(list) {
      const sending = [];
      for (const f of list) {
        if (f < at) throw new Error("frame " + f + " after frame " + at);
        await meltor.go(f);
        await doing(f, async () => { for (const p of pages()) await p.show(ms(f), f); });
        let read;
        await new Promise((done, stop) => {
          canvas.onpaint = () => { canvas.onpaint = null; try { read = pictures(); done(); } catch (e) { stop(e); } };
          canvas.requestPaint();
        });
        const sent = read().then((pixels) => post(f, pixels));
        sent.catch(() => {});
        sending.push(sent);
        if (sending.length > 2) await sending.shift();
      }
      await Promise.all(sending);
    },
  };
  window.meltor = Object.fromEntries(Object.entries(meltor).map(([name, f]) => [name, (...a) => Promise.race([f(...a), left])]));

  // Frames leave through a worker: fetch copies them first, and here that would hold up the next frame. Their memory comes back.
  // Most of a transparent picture is often empty. Its first and last rows then stay here, and only their number is sent.
  const code = 'onmessage = async ({ data: { url, pixels } }) => { const all = new BigUint64Array(pixels.buffer, 0, pixels.length >> 3); let a = 0, b = all.length; while (a < b && !all[a]) a++; while (b > a && !all[b - 1]) b--; a *= 8; b = b === all.length ? pixels.length : b * 8;'
    + 'const ok = await fetch(url + "/" + a + "/" + (pixels.length - b), { method: "POST", body: pixels.subarray(a, b) }).then((r) => r.ok, () => false); postMessage({ f: url, ok, pixels }, [pixels.buffer]); };';
  // Chrome keeps every body it sent until the worker's garbage is collected, which may never happen: so each worker sends 16 frames and ends.
  const source = URL.createObjectURL(new Blob([code])), free = [], answers = new Map();
  let worker, room = 0;
  const hire = () => {
    const w = worker = new Worker(source);
    let left = room = 16;
    w.onmessage = ({ data: { f, ok, pixels } }) => { if (free.length < 4) free.push(pixels); answers.get(f)(ok); answers.delete(f); if (!--left) w.terminate(); };
  };
  const post = (f, pixels) => new Promise((done) => { const url = location.origin + "/.meltor/frame/" + f; if (!room) hire(); room--; answers.set(url, done); worker.postMessage({ url, pixels }, [pixels.buffer]); })
    .then((ok) => { if (!ok) throw new Error("Meltor could not store the frame"); });

  /** Without a graphics card (stills, tests). */
  function flat(c) {
    return () => {
      c.clearRect(0, 0, W, H);
      c.drawElementImage(frame, 0, 0);
      const { data } = c.getImageData(0, 0, W, H);
      return async () => new Uint8Array(data.buffer);
    };
  }

  /** Each call draws the page's picture, and returns the function that fetches it from the graphics card. */
  function webgl(gl, format) {
    const picture = gl.createTexture(), packs = [];
    gl.bindTexture(gl.TEXTURE_2D, picture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, W, H);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
    let [w, h] = [W, H], convert = () => {};
    if (format === "rgba") gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture, 0);
    else {
      const part = format === "yuv420p" ? 2 : 1, program = gl.createProgram(), planes = gl.createTexture();
      [w, h] = [W / 4, part === 2 ? H * 1.5 : H * 3];
      for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("the graphics card can't convert the picture: " + gl.getProgramInfoLog(program));
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, planes);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, planes, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.useProgram(program);
      gl.uniform2i(gl.getUniformLocation(program, "size"), W, H);
      gl.uniform1i(gl.getUniformLocation(program, "part"), part);
      gl.viewport(0, 0, w, h);
      gl.disable(gl.DITHER);
      convert = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    // Chrome takes whole pixels from the page. Its 32-bit numbers make some sizes a hair larger than the picture, and then it takes one
    // more, from outside the page: the last column or row would be black or half black.
    const css = (side) => (Math.fround(Math.fround(side / scale) * Math.fround(scale)) > side ? side - 0.01 : side) / scale;
    const bytes = w * h * 4, lost = "the graphics card dropped the picture (out of graphics memory?)";
    return () => {
      if (gl.isContextLost()) throw new Error(lost);
      // In CSS pixels a size can be a fraction: the page is then a little larger, and this is the part that counts.
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, frame, { sx: 0, sy: 0, swidth: css(W), sheight: css(H), width: W, height: H });
      convert();
      const buffer = packs.pop() ?? gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), wrong = gl.getError();
      if (wrong) throw new Error("the graphics card could not draw the page (WebGL error " + wrong + ", out of graphics memory?)");
      gl.flush();
      return async () => {
        while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) await new Promise((r) => setTimeout(r, 0));
        if (gl.isContextLost()) throw new Error(lost);
        gl.deleteSync(fence);
        const pixels = free.pop() ?? new Uint8Array(bytes);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        packs.push(buffer);
        return pixels;
      };
    };
  }

  const VERTEX = "#version 300 es\nvoid main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.); }";
  // RGB to Rec.709 YUV, limited range, as the planes FFmpeg expects one after the other: four bytes in each pixel.
  // With a quarter of the colours (4:2:0), each sample lies on the left column of its four pixels, as in every MP4.
  const FRAGMENT = ["#version 300 es", "precision highp float; precision highp int; uniform sampler2D page; uniform ivec2 size; uniform int part; out vec4 four;",
    "vec3 rgb(int x, int y) { return texelFetch(page, ivec2(clamp(x, 0, size.x - 1), min(y, size.y - 1)), 0).rgb; }",
    "float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }",
    "float at(int i) {",
    "  int all = size.x * size.y;",
    "  if (i < all) return (16. + 219. * luma(rgb(i % size.x, i / size.x))) / 255.;",
    "  int w = size.x / part, plane = w * (size.y / part), n = (i - all) / plane, j = (i - all) % plane, x = (j % w) * part, y = (j / w) * part;",
    "  vec3 c = part == 1 ? rgb(x, y) : (rgb(x - 1, y) + 2. * rgb(x, y) + rgb(x + 1, y) + rgb(x - 1, y + 1) + 2. * rgb(x, y + 1) + rgb(x + 1, y + 1)) / 8.;",
    "  return (128. + 224. * (n == 0 ? (c.b - luma(c)) / 1.8556 : (c.r - luma(c)) / 1.5748)) / 255.;",
    "}",
    "void main() { int i = (int(gl_FragCoord.y) * (size.x / 4) + int(gl_FragCoord.x)) * 4; four = vec4(at(i), at(i + 1), at(i + 2), at(i + 3)); }"].join("\n");
})()</script>`;
