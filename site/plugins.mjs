/**
 * The plugins on the page, in order. To show a new one: add it here, use it in film/video.ts, render the film and run
 * encode.sh. `color` also marks its clips on the timeline.
 * One that makes only sound (`sound`) gets sentences to play instead of a loop, which voice/make.ts speaks.
 */
export const plugins = [
  {
    package: "meltor-plugin-threejs", name: "Three.js", clip: "cubes", color: "molten",
    text: "Build the scene once, then draw any second of it. This one moves 79,200 cubes, shadows included, and never drops a frame: Meltor waits for each one.",
    file: "scenes/cube.ts",
    code: `export const meta = { duration: 5 };
export default ({ canvas }) => {
  // renderer, camera, a cube...
  return (t) => {
    cube.rotation.y = t;
    renderer.render(world, camera);
  };
};`,
  },
  {
    package: "meltor-plugin-remotion", name: "Remotion", clip: "words", color: "teal",
    text: "Titles, charts and captions as React components. Give one a transparent background and lay it over your footage. Three.js works inside Remotion too.",
    file: "scenes/title.tsx",
    code: `export const meta = { duration: 3, alpha: true };
export default function Title({ text }) {
  const opacity = useCurrentFrame() / 30;
  return <h1 style={{ opacity }}>{text}</h1>;
}`,
  },
  {
    package: "meltor-plugin-blender", name: "Blender", clip: "glass", color: "ember",
    text: "Glass, soft light and physics from the free 3D program, which you install yourself. Write the scene in TypeScript or Python, or use a .blend file you made by hand.",
    file: "scenes/ball.ts",
    code: `export const meta = { duration: 4, engine: "cycles" };
export default ({ bpy }) => {
  bpy.ops.mesh.primitive_uv_sphere_add();
  const ball = bpy.context.object;
  // a material, a light, a camera...
  return (t) => {
    ball.location.z = Math.abs(Math.sin(t * 3));
  };
};`,
  },
  {
    package: "meltor-plugin-manim", name: "Manim", clip: "circles", color: "chalk",
    text: "Maths and diagrams that move, in Python: scenes with Manim, which you install yourself. Here 60 circles, one on the edge of the other, draw a line.",
    file: "scenes/wave.py", lang: "py",
    code: `from manim import *

class Wave(Scene):
    def construct(self):
        axes = Axes([0, 9], [-2, 2])
        wave = axes.plot(np.sin, color=ORANGE)
        self.play(Create(axes), run_time=1)
        self.play(Create(wave), run_time=2)`,
  },
  {
    package: "meltor-plugin-html", name: "HTML", clip: "page", color: "lilac",
    text: "Plain HTML, CSS and JavaScript, no framework needed. CSS animations, timers and videos follow the film's clock, and each frame waits for its fonts and pictures. Here one CSS grid moves its tracks.",
    file: "scenes/title.html", lang: "html",
    code: `<meta name="meltor" content="duration=3, alpha">
<style>
  h1 { animation: rise 0.6s ease-out both }
  @keyframes rise {
    from { opacity: 0; translate: 0 80px }
  }
</style>
<h1>Any page can be a clip</h1>`,
  },
  {
    package: "meltor-plugin-vhs", name: "VHS", clip: "check", color: "amber",
    text: "Terminal recordings from a script. The commands really run, and the clip is recorded again when the script changes.",
    file: "scenes/check.tape", lang: "tape",
    code: `Set FontSize 50
Set TypingSpeed 28ms
Type "meltor video.ts --check"
Enter
Sleep 5s`,
  },
  {
    package: "meltor-plugin-voice", name: "Voice", sound: true, color: "leaf",
    text: "A narrator from a recording of about 15 seconds: your own voice, or one you have permission to use. It runs on your graphics card, so no recording leaves your computer. Every sentence is transcribed to check that all of it was said.",
    file: "video.ts",
    code: `const me = voice({
  reference: "me.wav",
  transcript: "What I say in it.",
});
const line = me.say("Prices fell in May.");

v.audio("voice").add(line);
v.track("main").add(chart, {
  start: v.timing(line).at("fell"),
});`,
  },
  {
    package: "meltor-plugin-talking-head", name: "Talking head", clip: "lips", color: "clay",
    text: "A real recording of you, whose lips say something else: a sentence from the voice plugin, or any other sound. Only use your own face, or one you have permission to use, and say that it is made with AI. It runs on your graphics card, so no recording leaves your computer.",
    file: "video.ts",
    code: `const line = me.say("Prices fell in May.");

v.track("me").add(talkingHead({
  takes: ["monday.mov", "friday.mov"],
  sound: line,
}));
v.audio("voice").add(line);`,
  },
  {
    package: "meltor-plugin-speech", name: "Speech", clip: "heard", color: "lemon",
    text: "What was said in a recording, and when each word was: as subtitles, as plain text, or as data for a script in any language. Your computer listens, without an account or a cloud. The captions use it too.",
    file: "Terminal", lang: "sh",
    code: `npx meltor-plugin-speech setup    # 2.4 GB, asks first

# every word with its second, as JSON
npx meltor-plugin-speech listen talk.mov

# subtitles, or only a part of a file
npx meltor-plugin-speech listen talk.mov --format srt
npx meltor-plugin-speech listen talk.mov#t=12.5,30`,
  },
  {
    package: "meltor-plugin-captions", name: "Captions", clip: "captions", color: "candy",
    text: "Each word on screen while it is said. Your computer listens to the recording, without an account or a cloud, and keeps the words in a file you can correct. A sentence from the voice plugin brings its own words, so nothing has to listen.",
    file: "video.ts",
    code: `const cuts = [
  { path: "hello.mov", duration: 14 },
  { path: "demo.mov", duration: 31 },
];
v.voice("voice", cuts);
v.track("captions").add(captions(cuts, {
  names: { "cloud code": "Claude Code" },
  srt: "video.en.srt",   // for YouTube
}));`,
  },
];
