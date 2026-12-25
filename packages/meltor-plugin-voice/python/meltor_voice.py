"""Says the lines of a job file with VoxCPM2 and checks them by transcription. One JSON object per line goes to stdout.

The model is changed in memory to need less graphics memory (3.7 GiB instead of 6.3): the weights of its two language models
are kept in 8 bits, their cache is shorter, and the reference is encoded on the processor.
"""
import difflib
import json
import os
import re
import sys

NEEDS = 3.9                 # GiB of free graphics memory
CACHE = 2048                # steps: 16 s of reference and 60 words fit many times
TAKES = 3
RATE = 48000


def tell(**what):
    print(json.dumps(what), flush=True)


def load(path):
    import torch
    import torch.nn.functional as F
    from torch import nn
    from voxcpm import VoxCPM
    from voxcpm.model.voxcpm2 import VoxCPM2Model
    from voxcpm.modules.minicpm4.model import MiniCPMModel

    device = os.environ.get("MELTOR_VOICE_DEVICE") or ("cuda" if torch.cuda.is_available() else "cpu")
    if device == "cuda":
        free = torch.cuda.mem_get_info()[0] / 2**30
        if free < NEEDS:
            raise SystemExit(f"the voice needs {NEEDS} GiB of free graphics memory and {free:.1f} are free. Close programs that use the graphics card")

    class Int8Linear(nn.Module):
        """Weights as int8 with one scale per row, turned back into the model's type for each use."""
        def __init__(self, linear):
            super().__init__()
            w = linear.weight.data.float()
            scale = w.abs().amax(1, keepdim=True).clamp(min=1e-8) / 127
            self.register_buffer("w", (w / scale).round().clamp(-127, 127).to(torch.int8))
            self.register_buffer("scale", scale.to(linear.weight.dtype))
            self.bias = linear.bias

        def forward(self, x):
            return F.linear(x, self.w.to(x.dtype) * self.scale, self.bias)

    def quantize(module):
        for name, child in module.named_children():
            if isinstance(child, nn.Linear):
                setattr(module, name, Int8Linear(child))
            else:
                quantize(child)

    setup_cache, to = MiniCPMModel.setup_cache, VoxCPM2Model.to

    def slim_to(self, *a, **k):
        if a and str(a[0]).startswith("cuda"):  # before they reach the card
            quantize(self.base_lm)
            quantize(self.residual_lm)
        return to(self, *a, **k)

    MiniCPMModel.setup_cache = lambda self, batch, _, *rest: setup_cache(self, batch, CACHE, *rest)
    VoxCPM2Model.to = slim_to
    voice = VoxCPM.from_pretrained(path, load_denoiser=False, optimize=False, local_files_only=True, device=device)
    if device == "cpu":
        tell(log="no NVIDIA card to use: on the processor this takes ten times as long as the speech, or longer")
    model, encoded = voice.tts_model, {}
    encode = model._encode_wav

    def encode_once(path, padding_mode="right", trim_silence_vad=False):
        key = (path, padding_mode, trim_silence_vad)
        if key not in encoded:
            model.audio_vae.to("cpu")
            model.device = "cpu"
            try:
                encoded[key] = encode(path, padding_mode, trim_silence_vad)
            finally:
                model.device = device
                model.audio_vae.to(device)
                if device == "cuda":
                    torch.cuda.empty_cache()
        return encoded[key]

    model._encode_wav = encode_once
    return voice


def speak(voice, line, seed):
    import numpy as np
    import torch
    torch.manual_seed(seed)
    ref = line["reference"]
    # In pieces: decoding all of it at once takes more memory.
    return np.concatenate([np.asarray(c).squeeze() for c in voice.generate_streaming(
        text=line["text"], prompt_wav_path=ref, prompt_text=line["transcript"], reference_wav_path=ref, retry_badcase=False)])


def trim(wav, pause, lead=0.05, tail=0.08):
    """Speech with the same silence around it each time."""
    import numpy as np
    hop = RATE // 100
    level = np.sqrt(np.mean(wav[: len(wav) // hop * hop].reshape(-1, hop) ** 2, axis=1))
    loud = np.flatnonzero(level > level.max() * 0.01)
    a, b = max(0, loud[0] * hop - int(lead * RATE)), min(len(wav), (loud[-1] + 1) * hop + int(tail * RATE))
    wav = wav[a:b].copy()
    n = int(0.01 * RATE)
    wav[:n] *= np.linspace(0, 1, n)
    wav[-n:] *= np.linspace(1, 0, n)
    return np.concatenate([wav, np.zeros(max(0, int((pause - tail) * RATE)), wav.dtype)])


plain = lambda s: re.sub(r"[\W_]+", "", s.lower())


def listen(listener, wav, text):
    """The words of `text` with the times they are said at, and what was heard differently."""
    import librosa
    segments, _ = listener.transcribe(librosa.resample(wav, orig_sr=RATE, target_sr=16000), word_timestamps=True, beam_size=5)
    heard = [w for s in segments for w in s.words if plain(w.word)]
    want = text.split()
    times, wrong, missed = [None] * len(want), [], 0
    for kind, a, b, c, d in difflib.SequenceMatcher(None, [plain(w) for w in want], [plain(w.word) for w in heard], autojunk=False).get_opcodes():
        if kind == "equal":
            for k in range(b - a):
                times[a + k] = (heard[c + k].start, heard[c + k].end)
            continue
        said, got = " ".join(want[a:b]), " ".join(w.word.strip() for w in heard[c:d])
        if b > a and d > c:  # another word was heard there: share its time by letters
            start, end, letters, at = heard[c].start, heard[d - 1].end, sum(len(w) for w in want[a:b]), 0
            for k in range(a, b):
                n = len(want[k])
                times[k] = (start + (end - start) * at / letters, start + (end - start) * (at + n) / letters)
                at += n
        # Numbers are often written another way, and words split or joined: "4K", "four K"; "voice over", "voiceover".
        if plain(said) != plain(got) and not re.search(r"\d", said + got) and plain(said + got):
            wrong.append((said, got))
            missed += max(b - a, d - c)
    end = 0.0
    words = []
    for w, t in zip(want, times):
        start, end = t if t else (end, end)
        words.append({"text": w, "start": round(float(start), 3), "end": round(float(end), 3)})
    return words, wrong, missed


def main(job):
    import soundfile
    import time
    with open(job) as f:
        job = json.load(f)
    lines, t = job["lines"], time.time()
    voice = load(job["model"])
    from faster_whisper import WhisperModel
    listener = WhisperModel(job["listener"], device="cpu", compute_type="int8")  # on the processor
    tell(log=f"voice loaded in {time.time() - t:.0f} s")
    for ref, transcript in {(l["reference"], l["transcript"]) for l in lines}:
        seconds = soundfile.info(ref).duration
        tell(log=f"{os.path.basename(ref)}: {seconds:.1f} s, {len(transcript.split()) / seconds * 60:.0f} words a minute. The narration follows that pace")
    for i, line in enumerate(lines):
        t, best = time.time(), None
        count = len(line["text"].split())
        for take in range(TAKES):
            wav = trim(speak(voice, line, line["seed"] + 1000 * take), line["pause"])
            words, wrong, missed = listen(listener, wav, line["text"])
            if best is None or missed < best[3]:
                best = (wav, words, wrong, missed, take + 1)
            if missed <= max(1, count // 12):  # one word is mostly a name that the listener doesn't know
                break
        wav, words, wrong, missed, take = best
        soundfile.write(line["out"], wav, RATE, subtype="PCM_24")
        spoken = len(wav) / RATE - line["pause"]
        tell(log=f"{spoken:.1f} s of speech in {time.time() - t:.1f} s, {count / spoken * 60:.0f} words a minute{f', take {take}' if take > 1 else ''}: {line['text'][:50]}")
        warning = "; ".join(f'heard "{got}" for "{said}"' if got and said else f'did not hear "{said}"' if said else f'heard "{got}" too' for said, got in wrong)
        tell(line=i, words=words, **({"warning": warning + ". Listen to it; another seed gives another take"} if wrong else {}))


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except SystemExit as e:
        tell(error=str(e.code))
        raise SystemExit(1)
