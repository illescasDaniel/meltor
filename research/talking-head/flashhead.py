"""SoulX-FlashHead (1.3B, four steps) from one picture.
flashhead.py <photo.png> <audio> <out.mp4> [--model lite|pro] [--compile] [--seed 42] [--steps 4] [--size 512]"""
import argparse, os, sys
import numpy as np, torch
from common import *
from strips import in_strips
a = argparse.ArgumentParser(); a.add_argument("photo"); a.add_argument("audio"); a.add_argument("out"); a.add_argument("--model", default="lite"); a.add_argument("--compile", action="store_true"); a.add_argument("--seed", type=int, default=42); a.add_argument("--steps", type=int, default=4); a.add_argument("--size", type=int, default=512); a = a.parse_args()
os.chdir(TH / "src/SoulX-FlashHead"); sys.path.insert(0, "."); torch.set_grad_enabled(False); clock = Clock()
no_xfuser()
import flash_head.src.pipeline.flash_head_pipeline as P
from flash_head import inference as I
P.COMPILE_MODEL = P.COMPILE_VAE = a.compile
load = P.WanModelAudioProject.from_pretrained; P.WanModelAudioProject.from_pretrained = lambda d, **k: load(d, torch_dtype=torch.bfloat16, **k)
pipe = I.get_pipeline(1, str(TH / "models/flashhead"), a.model, str(TH / "models/wav2vec2")); I.infer_params |= {"sample_steps": a.steps, "height": a.size, "width": a.size}; in_strips(pipe.vae.model)
if a.model == "pro":  # its larger VAE doesn't fit next to the model, so the model waits in RAM meanwhile
    def alone(f):
        def g(*x):
            pipe.model.to("cpu"); torch.cuda.empty_cache(); y = f(*x); torch.cuda.empty_cache(); pipe.model.to("cuda"); return y
        return g
    pipe.vae.encode, pipe.vae.decode = alone(pipe.vae.encode), alone(pipe.vae.decode)
clock.lap("load model")
I.get_base_data(pipe, a.photo, a.seed, False); q = I.get_infer_params(); clock.lap("photo")
wav = sound(a.audio); n = int(len(wav) / 16000 * FPS); step = q["frame_num"] - q["motion_frames_num"]; hop = step * 640; ring = np.zeros(16000 * q["cached_audio_duration"], np.float32); end = q["cached_audio_duration"] * FPS
w = Writer(a.out, a.size, a.size, a.audio); done = 0
import contextlib, io
for at in range(0, len(wav), hop):
    ring = np.concatenate([ring[hop:], np.pad(wav[at:at + hop], (0, max(0, hop - len(wav[at:at + hop]))))])
    with contextlib.redirect_stdout(io.StringIO()): v = I.run_pipeline(pipe, I.get_audio_embedding(pipe, ring, end - q["frame_num"], end))[q["motion_frames_num"]:]
    for f in v.round().byte().cpu().numpy():
        if done < n: w.add(f); done += 1
    if at == 0: clock.lap("first piece")
clock.lap("generate"); w.close(); clock.report(a.out, done, model=a.model, steps=a.steps, size=a.size, compiled=a.compile)
