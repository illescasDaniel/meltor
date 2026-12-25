"""LeapTalk (one step, on top of SoulX-FlashHead Pro), through its own inference.py.
leaptalk.py <photo.png> <audio> <out.mp4> [--no_lite] [other options of inference.py]"""
import json, os, runpy, sys, time
from pathlib import Path
import torch
from common import no_xfuser
TH = Path(os.environ["TH"]); M = TH / "models"; photo, audio, out, *more = sys.argv[1:]; os.chdir(TH / "src/LeapTalk"); sys.path.insert(0, ".")
sys.argv = ["inference.py", "--ckpt_dir", str(M / "flashhead"), "--wav2vec_dir", str(M / "wav2vec2"), "--lora_dir", str(M / "leaptalk"), "--cond_image", photo, "--audio_path", audio, "--out", out, "--usp", "off", *more]
no_xfuser(); t = time.time(); runpy.run_path("inference.py", run_name="__main__")
Path(out + ".json").write_text(json.dumps({"seconds": round(time.time() - t, 1), "torch_peak_mib": round(torch.cuda.max_memory_reserved() / 2**20), "options": more})); print(Path(out + ".json").read_text())
