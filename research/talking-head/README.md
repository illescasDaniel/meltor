# Talking head: what runs on an 8 GB graphics card (December 2026)

Question: can a script become a short video of a real person, spoken by their cloned voice, with a believable mouth and a little head movement, small in a corner, without anything leaving the computer?

**Yes, with TBDub Student.** It takes real footage and any sound and replaces the mouth. Head movement and body stay those of the footage; the whole face is drawn again, so a blink can come at another moment. A minute of video should take about five and a half minutes, by extrapolation from 23 s, the longest run so far.

Card: RTX 4070 Laptop, 8 GB, about 1 GB of it taken by the desktop. All models work at 512 px or less and 25 fps.

## Tried

Lip sync is SyncNet's confidence: real footage of the person has 7.1, footage with the wrong sound 0.9. "Fast" is a real, quickly spoken recording over footage of another take; "clone" is the cloned voice. Photo models get one still. Speed is all the time from start to file, per second of video.

| Model | From | Licence (code, weights) | Memory: card / RAM | Speed | Lip sync | What it looks like |
|---|---|---|---|---|---|---|
| **TBDub Student** (5B, 2 steps, int8) | video | Apache-2.0, all parts | 5.3 / 13.4 GB | 5.9 s | fast 3.8, clone 6.8 and 7.9 | Best. Beard, teeth and lips hold; no visible seam; half as sharp as the real face at 1080p |
| **SoulX-FlashHead Lite** (1.3B) | photo | Apache-2.0, but its VAE is OpenRAIL-M | 6.6 / 3.5 GB | 2.5 s | fast 6.3, clone 7.3 | Lively head, soft beard, body stands still |
| **Ampixa talkinghead** (small Ditto) | photo | Apache-2.0 | 3.0 / 3.1 GB | 2.9 s ¹ | fast 6.1, clone 6.5 | Sharp and calm; small mouth movements, head almost still |
| LatentSync 1.6 (10 steps) | video | Apache-2.0, OpenRAIL++ | 4.3 / 8.9 GB | 42 s ¹ | fast 7.4 ² | Good, a little soft; seven times slower |
| LeapTalk Lite (1 step) | photo | Apache-2.0 | 6.8 / 2.6 GB | 2.9 s | fast 6.6, clone 7.2 | Contrast jumps between pieces; once out of memory |
| SoulX-FlashHead Pro | photo | Apache-2.0 | 5.2 / 6.1 GB | 17 s ¹ | fast 6.1 | Head lunges at the camera; slower than TBDub |
| MuseTalk 1.5 | video | MIT; trained partly on HDTF | 3.9 / 9.9 GB | 3.2 s | fast 2.7 | Beard turns to blur (256 px) |

¹ measured while other work ran on the computer. ² trained against SyncNet, which flatters this number.

**The obvious test is misleading.** Driving a take with its own sound gives a model the right mouth to copy: TBDub's lip sync is 6.1 there and 3.8 over another take, and the opening of the mouth follows the real one with r = 0.84 and 0.57. The table uses the harder number.

## Not tried

| Model | Why |
|---|---|
| ComplexSync | weights for research only; 11 GB |
| X-Dub | same 5B size as TBDub with 30 steps instead of 2, so about 15 times slower |
| Ditto, original | its distilled version was tried; its face files come from InsightFace |
| EchoMimicV3-flash (12 GB), TaoMate-FVSR, FeatherTalk | time; FeatherTalk trains on each person, with a Chinese sound encoder |
| LipForcing (37 GB), SenseNova-Realita (32 GB), LongCat Avatar, InfiniteTalk | too large |
| Wav2Lip, Sonic, FLOAT | not for commercial use |

Licences were read in the repositories and model cards. That is not legal advice, and none of them covers YouTube's own rule on realistic AI-made pictures.

## What made it fit

- **The 30 blocks of TBDub wait in RAM** as int8 and cross to the card one ahead of their use. int8 (6.6 GB instead of 12.6) gives the same picture as bfloat16: 50 dB apart, the same scores and speed, and 9 GB less RAM (11.4 instead of 20.6, for 12 s). bfloat16 is therefore too much for this computer, whose jobs stay under 18 GB.
- **Large 3D convolutions run in strips** (`strips.py`): the same numbers bit for bit in the Wan VAE, without a work space of 3.4 GB.
- **A small VAE** (TAEHV, MIT) in place of Wan's: encoding and decoding 12 s of video went from 158 to about 4 s, the whole run from 272 to 108 s, with the same lip sync and a face a little less sharp (0.48 of the real one, from 0.54).
- Two more steps, or twice the weight on the sound, double the time and hardly help (4.4 and 3.9, from 3.8).
- MediaPipe finds the face instead of InsightFace, DWPose or S3FD, whose terms are less clear.

## 720p at 60 fps

It makes sense. The generated face is 512 px and covers about 440 px of a 720p frame, but 665 of a 1080p one, so 1080p would only add blur. RIFE takes the 25 fps to 60 in about 0.4 s per second of video, without artefacts in the frames looked at.

## What a plugin would need

1. A folder of takes: a face towards the camera, no hand before the mouth, a minute or so each. They run forwards and backwards if the sound is longer, so gestures don't fit the words.
2. Frames read and written as a stream. Here they are all in RAM, which reached 13.4 GB with 23 s.
3. HLG footage to SDR for the model, and back. Only the way there was done.
4. Python with PyTorch (8 GB) and 9 GB of models, downloaded on request, and the GPU lock.
5. The label that says the picture is AI-made, and only one's own face.

## Scripts

Set `TH` to a folder with room for 40 GB. `install.sh` makes an environment, `get.sh` downloads weights, `job.sh` runs one job in the computer's shared queue with its peak memory, `run.sh` without the queue. `tbdub_int8.py` makes the int8 weights. Then for example:

```bash
job.sh model 4500 16 try tbdub tbdub.py take.mkv voice.wav out.mp4 --encoder taew2_2 --decoder taew2_2_super
```

`measure.py` scores results, `look.sh` puts frames side by side, `to60.sh` and `compose.sh` make the examples.
