# meltor-plugin-talking-head

You, saying something you never recorded: this plugin for [Meltor](https://www.npmjs.com/package/@danielxir96/meltor) takes a real recording of you and another sound, and draws your mouth anew so that it says the sound. Head, eyes, hands and room stay those of the recording. It runs on your own graphics card with [TBDub](https://github.com/TaoLiveAIGC/TBDub), and nothing leaves your computer.

> **Use only your own face, or one you have permission for, and tell people that the picture is changed by AI.** [What YouTube asks](#tell-people), and [more, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md#changed-faces).

```bash
npm install meltor-plugin-talking-head
npx meltor-plugin-talking-head setup      # shows the sizes and asks before it downloads
```

```ts
import { video } from "@danielxir96/meltor";
import { talkingHead } from "meltor-plugin-talking-head";

export default video({ size: "1080p", fps: 60 }, (v) => {
  v.track("me").add(talkingHead({ takes: "take.mov", sound: "said.wav" }));
  v.audio("voice").add("said.wav");
});
```

With [`meltor-plugin-voice`](https://github.com/illescasDaniel/meltor/tree/main/packages/meltor-plugin-voice) you only write the text:

```ts
const line = me.say("Prices fell in May, and stayed low.");
v.track("me").add(talkingHead({ takes: ["monday.mov", { path: "friday.mov", from: 12, duration: 40 }], sound: line }));
v.audio("voice").add(line);
```

The clip has no sound of its own, so add the sound to an audio track too. If a sentence changes, only that sentence is spoken and drawn again.

| Option | |
|---|---|
| `takes` | one or more recordings: a path, or `{ path, from, duration }` in seconds. Several are shown one after another, with a cut between them |
| `sound` | what is said: a path, `{ path, from, duration }`, or a sound clip such as `me.say(...)`. The clip is as long as this |
| `before`, `after` | seconds of silence around the sound, with the mouth closed (default 0). Start the sound on its audio track `before` seconds later |
| `width`, `height` | default: 720 on the shorter side, in the shape of the first take. With both, takes of another shape are cropped around the face |
| `zoom` | 1.5 shows the face 1.5 times as large (default 1) |
| `seed` | another number draws the mouth a little differently (default 1) |
| `name` | for messages and `--force` |

## Good takes

- **One person who looks at the camera**, with nothing in front of the mouth. A part without a face, or with a second one, stops the render, and the message says at which second. Leave it out with `from` and `duration`.
- **Talk in the take**, about anything. Head and eyes move with speech, and a silent face looks odd with words.
- **Long enough.** When the sound is longer than all takes, they run backwards and then forwards again. That is hard to see in a calm face, and easy in a hand that waves. A minute or two of takes is plenty.
- Any frame rate, SDR or HLG, also upright from a phone. PQ (HDR10) isn't read.

## Size

The model draws the face with 512 × 512 pixels. In a take where the head fills about half the height, that is as sharp as 720p, so 720 is the default, and Meltor enlarges the clip on a larger timeline. More makes the room sharper but not the face; Meltor tells you when it is stretched much. In a corner of the picture it is sharp at any size. It draws 25 frames a second, and [RIFE](https://github.com/hzwer/Practical-RIFE) makes the ones in between for 30, 50 or 60.

In an HLG video, HLG takes stay HLG: only the square around the face goes through the model, as SDR. There, a face that is brighter than SDR white is cut off at that white. HLG takes work in an SDR video too.

## What it needs

| | Download | On disk |
|---|---|---|
| Python 3.12 with PyTorch and CUDA | 4.3 GB | 7.1 GB |
| TBDub Student | 12.6 GB | 6.6 GB |
| HuBERT, which hears the sound | 1.3 GB | 1.3 GB |
| TAEHV, RIFE and MediaPipe | 0.1 GB | 0.1 GB |

- An NVIDIA card with 5.4 GB of free memory, and about 10 GB of free RAM. The length of the clip doesn't matter: frames go through as a stream.
- Linux on x86-64. No Python of your own is needed: `setup` brings one and changes nothing else on your computer.
- 28 GB of free space during the setup, because the weights are made smaller after the download.

All versions are fixed and every file is checked by its sha256. If `setup` is interrupted, run it again: it goes on where it was. The models are in `~/.local/share/meltor/talking-head`, and `npx meltor-plugin-talking-head remove` deletes them. Python's packages are shared with `meltor-plugin-voice`: whichever comes second downloads and stores only what is missing. For a script or an AI agent, `--yes` answers the question; ask the owner of the computer first.

On a laptop with an RTX 4070, a minute at 720p and 60 fps took 5 minutes, and 23 seconds took 2 minutes 24 seconds. Every time a take starts costs a little more, so a few long takes are quicker than many short ones.

## How good is it

[SyncNet](https://github.com/joonson/syncnet_python), a program that scores lip movement, gave clips from this plugin 7.0 with a cloned voice, and 7.1 to real footage of the same person. Very fast speech did worse (3.8). Teeth and the inside of the mouth are the weak spot. It was tried with one person, in English, with one graphics card. Look at every clip before you publish it.

## Tell people

- **YouTube** wants to know when realistic content is made or meaningfully changed with AI, and names making a real person appear to say something they didn't say. Answer **Yes** to "AI use" when you upload; the video then gets a label. Its [help page](https://support.google.com/youtube/answer/14328491) has an exception for a clone of your own voice, but none for your own face (read on 2026-12-26).
- **In the video or its description**, say it in your own words too: "My lips were moved by AI."
- Never make someone say what they didn't agree to, and don't share takes of other people with a project.

## Licence

MIT, except `python/tbdub.py`, which comes from TBDub's code and is under the [Apache 2.0 licence](LICENSE-APACHE). The weights are not included: `setup` downloads them from their authors. TBDub, HuBERT and MediaPipe's models are under Apache 2.0, TAEHV and RIFE under MIT. [More, in plain words](https://github.com/illescasDaniel/meltor/blob/main/docs/legal.md).
