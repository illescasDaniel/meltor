# Your videos and the law, in plain words

**Your videos are yours.** Meltor asks for nothing: no fee, no credit, no watermark. You can sell them, put ads on them and make them for clients.

**One tool can cost money: Remotion.** If a business with 4 or more people uses `meltor-plugin-remotion`, it needs a paid Remotion licence. Without that plugin you need no Remotion licence.

*This page explains the licences as we read them on 2026-12-23. It is not legal advice. The licences themselves decide, and they can change.*

## What each part asks of you

| You use | To make videos, also to earn money | The video |
|---|---|---|
| Meltor and its plugins | free ([MIT](../LICENSE), a small part GPL) | yours |
| melty, the video engine | free (GPL) | yours |
| Three.js, React, VHS, Manim | free (MIT) | yours |
| VoxCPM2, the model of the voice plugin | free (Apache 2.0), with [rules for cloned voices](#cloned-voices) | yours |
| Cohere Transcribe 2, the model of the speech and captions plugins | free (Apache 2.0) | yours |
| TBDub, the model of the talking-head plugin | free (Apache 2.0), with [rules for changed faces](#changed-faces) | yours |
| Blender | free (GPL) | yours |
| **Remotion** | **free for some, paid for others**: [see below](#remotion) | yours |

"Yours" is about the tools. Music, fonts, footage, 3D models, logos and people's faces have their own rules, and no tool gives you rights to those.

## Remotion

This is only for videos with `meltor-plugin-remotion`. Remotion is not open source in the usual sense: you can read its code, but it has [its own licence](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md).

| Who you are | Remotion |
|---|---|
| One person, also if you earn money with the videos | free |
| A business with up to 3 people | free |
| A non-profit organisation | free (public bodies and schools: [ask Remotion](https://www.remotion.dev/docs/license/faq)) |
| Anyone who is only trying it, not yet for business | free |
| **A business with 4 people or more** | **[paid licence](https://www.remotion.dev/docs/license/pricing)** |

- **Count everybody in the business**, not only those who use Remotion. Count contractors too: Remotion says it always meant to, and version 5 says it in writing.
- **You make videos for a client.** If the client gets only the finished video, only your business counts. If the client also gets or runs the project, add their people to yours.
- **The video itself.** The licence lets you make videos for business. The [terms for version 5](https://www.remotion.dev/docs/terms) add that what you make belongs to you and that Remotion sets no limits on it.
- **Your business grows to 4 people.** You need the paid licence to go on using Remotion. Its pages don't say what happens with videos you made before: ask Remotion if that matters to you.
- **Which paid plan?** Remotion has one for people who make videos and one for programs that make them. Meltor starts Remotion from a program, so ask Remotion which one fits you.
- **You may not** sell or license your own version of Remotion.

Meltor contains no Remotion code. You install it yourself, and its licence is between you and Remotion. For 3D without it, use `meltor-plugin-threejs` or `meltor-plugin-blender`. The [demo](../examples/demo) has Remotion scenes, so these rules count for it too.

## Blender

- **Pictures and videos you make with Blender are your property**, and so are your `.blend` files. Blender's licence does not cover them.
- **Your scenes, while you keep them to yourself:** nothing to do. Nobody can ask you for them.
- **Your scenes, when you give them to others:** Blender says that scripts which use its Python API must then be available under the GPL, its own licence. We read that as true for `.py` scenes and also for `.ts` scenes, which use the same API. "Others" can be a public repository, a shop, or a client who gets the project and not just the video. You may charge for them, but whoever gets them may use, change and pass them on, with the source code.
- **A `.blend` file without scripts** is yours to share under any licence. If it has Python scripts inside, the rule above can apply to those.

Read it from Blender: [licence](https://www.blender.org/about/license/), [questions and answers](https://www.blender.org/support/faq/).

## Cloned voices

`meltor-plugin-voice` speaks in a voice cloned from a recording.

- **Clone only your own voice, or one you have permission for.** A voice belongs to a person, and in many countries the law protects it. A recording that you may play is not a permission to clone who speaks in it.
- **Say that the speech is made by AI**, in the video or its description. The [page of the model](https://huggingface.co/openbmb/VoxCPM2) asks for a clear label. YouTube and laws such as the EU's AI Act can ask for one too.
- **Not for impersonation, fraud or disinformation.** The model's authors forbid that.
- **To earn money:** allowed. The model and its code are under the Apache 2.0 licence, which puts no conditions on the sound.

## Changed faces

`meltor-plugin-talking-head` makes a person in a recording say something else.

- **Use only your own face, or one you have permission for**, and permission for these words too. A recording that you may show is not a permission to change what is said in it. In many countries the law protects how a person looks and what they are said to have said.
- **Say that the picture is changed by AI.** YouTube [asks for it](https://support.google.com/youtube/answer/14328491) when realistic content shows a real person saying something they didn't say: answer Yes to "AI use" at the upload. The page makes an exception for a clone of your own voice, and none for your own face (read on 2026-12-26). Laws such as the EU's AI Act can ask for a label too.
- **Not for impersonation, fraud or disinformation.**
- **To earn money:** allowed. The licences of the code and the weights put no conditions on the video.

## If you share more than the video

| You share | What to do |
|---|---|
| the finished video | nothing |
| your `video.ts`, or your Three.js, HTML, VHS or Manim scenes | nothing: your code, your choice |
| Remotion scenes | the people who run them need to follow Remotion's licence themselves |
| Blender scenes in TypeScript or Python | put them under the GPL |
| a `.blend` file without scripts | nothing: your file, your choice |
| Meltor, or a changed version | keep the text of its [MIT licence](../LICENSE) with it |
| a project with the recording of a voice or a face | ask the person first: with it, anyone can clone the voice or change what the face says |
| `meltor-plugin-blender`, or a changed version | the same, and its Python script stays under the [GPL](../packages/meltor-plugin-blender/python/LICENSE), with its source |
| melty or Blender themselves, for example inside your own product | follow the GPL: include its text and offer the source code |

## Video formats

Meltor writes AV1 video and Opus sound, formats that were made to be used without fees. HEVC, which you get with `--vcodec hevc_nvenc`, is covered by patents. Meltor's licence gives you no rights to other people's patents. That matters mostly to companies that sell players or distribute video on a large scale.

## For people who work on Meltor

- **Meltor and its plugins are MIT**, except the files that use Blender's API and `python/tbdub.py` of the talking-head plugin. There is no warranty.
- **melty** (MLT, movit, Qt, FFmpeg) is GPL. Meltor downloads it and runs it as a separate program. None of its code is here.
- **The browser** that draws the scenes, `chrome-headless-shell`, is downloaded from Google and comes with its own licence file. For Remotion scenes, Remotion downloads its own build of it from its servers.
- **Remotion** is installed by the user. None of its code is here.
- **Blender** is installed by the user. None of its code is here, and the types in `bpy.ts` hold names and signatures but not Blender's descriptions. The files that use Blender's API are under the licence that Blender asks for, GPL-2.0-or-later: the plugin's script that runs inside Blender (`python/meltor_blender.py`), the one that writes the types (`scripts/bpy-types.py`) and two scenes, `wave.ts` in the demo and `glass.ts` in the website's film. The plugin's TypeScript code runs outside Blender, as a separate program, and is MIT. That is our reading: Blender's pages don't describe this case.
- **Manim** is installed by the user. None of its code is here. It is MIT ([3Blue1Brown and the Manim Community Developers](https://github.com/ManimCommunity/manim/blob/main/LICENSE.community), read on 2026-12-25), so `python/meltor_manim.py`, which runs inside it, and scenes that import it can have any licence. LaTeX and FFmpeg, which it can use, are separate programs of the user's.

- **The voice plugin** has none of the programs and models it uses. Its setup downloads them to the user's computer from their authors: Python and packages from PyPI, among them [VoxCPM](https://github.com/OpenBMB/VoxCPM) (Apache 2.0), PyTorch (BSD) and NVIDIA's CUDA libraries (NVIDIA's own licence); [uv](https://github.com/astral-sh/uv) (MIT or Apache 2.0); and the weights of VoxCPM2 (Apache 2.0) from Hugging Face, read on 2026-12-25. The speech plugin checks its sentences. The voice in `examples/voice` is made up: the model drew it from a description. The voice on the website is Daniel's, with Daniel's permission.
- **The speech plugin**, which the captions and the voice use, has no model in it. Its setup downloads the weights of [Cohere Transcribe 2](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) (Apache 2.0) from Hugging Face, converted for [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (MIT), which npm installs. The font of the captions, [Archivo](https://github.com/Omnibus-Type/Archivo), is under the OFL 1.1.
- **The talking-head plugin** has no weights in it. Two of its files come from other projects: `python/tbdub.py` from [TBDub](https://github.com/TaoLiveAIGC/TBDub) (Apache 2.0, with the licence beside it and the changes named in the file) and `python/taehv.py` from [TAEHV](https://github.com/madebyollin/taehv) (MIT, with its notice). Its setup downloads from their authors: Python and packages as for the voice plugin, with [MediaPipe](https://github.com/google-ai-edge/mediapipe) and [OpenCV](https://github.com/opencv/opencv-python) (Apache 2.0; its package has an FFmpeg under the LGPL inside); the weights of TBDub Student, [HuBERT](https://huggingface.co/facebook/hubert-large-ll60k) and MediaPipe's face models (Apache 2.0), TAEHV and [RIFE](https://github.com/nihui/rife-ncnn-vulkan) 4.6 (MIT), read on 2026-12-26. The face on the website is Daniel's, with Daniel's permission.

The rule behind the separate programs: the licence of a program does [not cover what it produces](https://www.gnu.org/licenses/gpl-faq.html#WhatCaseIsOutputGPL), and programs that talk through pipes and command lines are [normally separate works](https://www.gnu.org/licenses/gpl-faq.html#MereAggregation).

Something here is wrong or out of date? Please [open an issue](https://github.com/illescasDaniel/meltor/issues).
