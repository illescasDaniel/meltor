# meltor-plugin-remotion

[Remotion](https://remotion.dev) scenes as clips in a [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) video, Three.js through `@remotion/three` included.

```bash
npm install meltor-plugin-remotion remotion @remotion/bundler @remotion/renderer react react-dom
```

```tsx
// scenes/title.tsx
import { AbsoluteFill, useCurrentFrame } from "remotion";
export const meta = { duration: 3, alpha: true };   // optional: also width, height
export default function Title({ text }: { text: string }) {
  return <AbsoluteFill style={{ opacity: Math.min(1, useCurrentFrame() / 30), fontSize: 200 }}>{text}</AbsoluteFill>;
}
```

```ts
import { remotion } from "meltor-plugin-remotion";
v.track("titles").add(remotion("./scenes/title.tsx", { props: { text: "Hello" } }), { start: 2 });
```

The scene is passed as a path, not as an import. Its default export is the component; no `registerRoot` or `<Composition>`. The length is `meta.duration`, or the `duration` given to `add()`.

| Option | |
|---|---|
| `props` | the component's props (JSON) |
| `duration`, `width`, `height`, `alpha` | instead of the scene's `meta` |
| `name` | short name for messages and `--force`; give one when a scene is used twice |
| `publicDir`, `assets` | folder for `staticFile()` (default `public` next to the video file), and which files of it this scene uses. Without `assets`, a change of any file there renders the scene again |
| `alias` | import names to replace, e.g. `{ "@lib": "./lib" }` |
| `tabs` | browser tabs drawing at the same time: 8, or 4 with Three.js, which fills the graphics memory |
| `allowBlack` | the scene has solid black areas on purpose |

For Three.js, also `npm install three @react-three/fiber @remotion/three` and use `<ThreeCanvas>`. Scenes must be drawn on the graphics card; the plugin stops if the browser falls back to software.

**The browser**: Remotion has its own build of the browser, which hands over the pixels without packing them into JPEGs: about twice as fast. The plugin uses it by itself, and has Remotion download it the first time (108 MB, 243 MB on the disk, once for all projects). Without a connection Meltor's browser draws, and the scenes are rendered once more when Remotion's is there, because it may draw them a little differently. To use another browser, set `--browser` or `MELTOR_BROWSER`.

## Licence

This plugin is MIT. **Remotion is not**: it is free for individuals, non-profits and businesses with up to 3 people; bigger businesses need a [paid licence](https://www.remotion.dev/docs/license/pricing). The videos are yours. [More, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md#remotion). You install it yourself; nothing of it is in this package. For 3D without Remotion there is [meltor-plugin-threejs](https://www.npmjs.com/package/meltor-plugin-threejs).
