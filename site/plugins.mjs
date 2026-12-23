/**
 * The plugins on the page, in order. To show a new one: add it here, use it in film/video.ts, render the film and run
 * encode.sh. `color` also marks its clips on the timeline.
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
    package: "meltor-plugin-vhs", name: "VHS", clip: "check", color: "amber",
    text: "Terminal recordings from a script. The commands really run, and the clip is recorded again when the script changes.",
    file: "scenes/check.tape", lang: "tape",
    code: `Set FontSize 50
Set TypingSpeed 28ms
Type "meltor video.ts --check"
Enter
Sleep 5s`,
  },
];
