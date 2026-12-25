"""Ampixa talkinghead (Ditto, distilled): the head moves by warping one picture, or a video.
ampixa.py <photo.png|video> <audio> <out.mp4> [--renderer realtime|full] [--head 1.0] [--gestures auto] [--seed 1]"""
import argparse, os, sys
from common import *
os.environ |= {"AMPIXA_TH_WEIGHTS": str(TH / "models/ampixa"), "PYTHONPATH": str(TH / "src/talkinghead")}; sys.path.insert(0, str(TH / "src/talkinghead"))
a = argparse.ArgumentParser(); a.add_argument("source"); a.add_argument("audio"); a.add_argument("out"); a.add_argument("--renderer", default="full"); a.add_argument("--head", type=float); a.add_argument("--gestures"); a.add_argument("--seed", type=int, default=1); a = a.parse_args()
import torch
from ampixa_talkinghead import Avatar
clock = Clock(); v = Avatar(a.source, renderer=a.renderer, network_backend="torch"); clock.lap("load model")
v.speak(a.audio, a.out, head_motion=a.head, gestures=a.gestures, seed=a.seed); clock.lap("generate")
clock.report(a.out, v.last_stats["frames"], renderer=a.renderer, head=a.head, stats={k: x for k, x in v.last_stats.items() if isinstance(x, (int, float, str))})
