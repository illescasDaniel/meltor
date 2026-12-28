# Editing advice

Numbers to start from when nobody told you how the video should look. They are habits, not rules of Meltor: what the person who asked for the video wants goes first.

## Before the first clip

- Say in one sentence what a viewer should know or feel at the end. A clip that doesn't help with that can go.
- Write the voice or the main sound first, then cut the pictures to it: [pictures that follow a voice](reference.md#pictures-that-follow-a-voice) stay right when a sentence changes.
- One idea on screen at a time. If two things move at once, the viewer sees neither.

## Text

- Leave text on screen for `max(0.6, words / 3.5)` seconds after it is all there and still. Code, numbers with units and comparisons need about twice as long. Text that a voice reads out loud can go when the sentence ends.
- Text that comes in line by line needs that time after the last line: add `(lines - 1) × delay + the length of the movement`.
- In a 1080p picture, 40 px is about the smallest text that reads well on a phone; in 4K it is 80. Keep text 5 % away from the edges, and out of the lower tenth, where players put their controls and captions.
- Light text on a moving picture needs a shadow or a dark plate. Check the frame where the picture behind it is brightest, not the first one.

## Movement

- Things that come in start fast and end slowly (`"cubicOut"` or `"expoOut"`); things that leave do the opposite (`"cubicIn"`). `"linear"` is for what never stops, such as a slow zoom.
- 0.2 to 0.4 seconds for something small, 0.4 to 0.8 for something that crosses the picture. Leaving can be a third shorter than coming in.
- Overshoot (`"backOut"`, `"elasticOut"`) draws the eye. Use it for one thing in a scene, not for text people read.
- Pictures that stand still look alive with a zoom of 3 to 5 % over the whole clip.

## Cuts

- Cut on something: the end of a word, a beat, the moment a movement starts. A cut 0.1 to 0.2 seconds before the sound it belongs to feels right more often than one after it.
- A hard cut is the default. A crossfade says that time passes; use it when it does.
- A shot shorter than half a second is only seen as a flash; most need 2 to 6 seconds. Change the picture, or something in it, before 10 seconds are over, unless the speaker is the picture.
- No more than two flashes in a second, on any large part of the picture. It can cause seizures.

## Sound

- The voice is the loudest. Music under it sits 15 to 20 dB lower: a `volume` of about -12 on its clip and [`duck`](reference.md#music-under-a-voice) do that. (`v.gain` is for the whole mix, and the render sets the loudness of that again.)
- Put a sound effect where its cause is seen, to the frame. A recording often has silence at its start; skip it with `from`.
- A clip's `fade` is for its picture. Sound fades with keyframes: `filters.volume([[0, -60], [0.03, 0]])` stops the click where a sound is cut, and music needs 1 to 2 seconds at its end: `[[8.5, 0], [10, -60]]` for a clip of 10 seconds. `v.voice` does this at its cuts by itself.
- Leave a moment of quiet before the most important sentence.

## Look at it before you say it is done

You can't watch the video, so look at it in these steps, the cheap ones first:

1. `meltor video.ts --check --json`: errors, warnings, and where every clip starts and ends. Compare those times with the reading times above.
2. `meltor video.ts --sheet`: one labelled picture from every part between two cuts. Look for text that is cut off, too small or on top of other things, for missing clips, and for the same picture twice.
3. `meltor video.ts --stills 2,8.5`: the full picture at the moments that matter: text over video, the start and the end of a movement, the frame before and after a cut.
4. `meltor sound video.ts --json`: the loudness and where the peaks are. A peak where nothing important happens is a mistake.
5. Render, then `meltor verify video.mp4 --json`: black, still and flashing parts. Look at each of them with `--stills`, unless it is meant.

Say what you looked at and what you did not. Nobody has heard the sound until a person listens to it.
