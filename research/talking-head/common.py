"""Shared by all runners: reading and writing video, face landmarks (MediaPipe, on the CPU), timing."""
import json, os, subprocess, sys, time
from pathlib import Path
import cv2
import numpy as np

TH = Path(os.environ["TH"])
FPS = 25

def probe(path):
    s = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", str(path)], capture_output=True, check=True).stdout)["streams"][0]
    return s["width"], s["height"]

def read(path, size=None, fps=None, start=0, count=None):
    """Frames as RGB, uint8. Give fps to resample."""
    w, h = size or probe(path)
    vf = ([f"trim=start_frame={start}" + (f":end_frame={start + count}" if count else "") + ",setpts=PTS-STARTPTS"] if start or count else []) + ([f"fps={fps}"] if fps else []) + ([f"scale={w}:{h}:flags=lanczos"] if size else []) + ["scale=in_color_matrix=bt709:in_range=tv:flags=lanczos+accurate_rnd+full_chroma_int", "format=rgb24"]
    raw, p = bytearray(), subprocess.Popen(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-map", "0:v:0", "-vf", ",".join(vf), "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    while part := p.stdout.read(1 << 24): raw += part
    assert p.wait() == 0; return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)

class Writer:
    """RGB frames to H.264 in Rec.709 with the sound of a wav."""
    def __init__(self, path, w, h, audio=None, fps=FPS, crf=8):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.p = subprocess.Popen(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-"] + (["-i", str(audio), "-map", "0:v", "-map", "1:a", "-c:a", "aac", "-b:a", "192k", "-shortest"] if audio else []) +
            ["-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-c:v", "libx264", "-preset", "fast", "-crf", str(crf), "-movflags", "+faststart", "-metadata", "comment=AI-made: generated picture of a real person", str(path)], stdin=subprocess.PIPE)
    def add(self, frame): self.p.stdin.write(np.ascontiguousarray(frame, np.uint8).tobytes())
    def close(self): self.p.stdin.close(); assert self.p.wait() == 0

def sound(path, sr=16000):
    return np.frombuffer(subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32).copy()

def landmarks(path, frames=None):
    """478 points per frame in pixels, kept in a cache next to the results. Runs in a process of its own: MediaPipe and torch bring different protobufs and threads."""
    path = Path(path).resolve(); out = TH / "cache/faces" / f"{path.stem}-{int(path.stat().st_mtime)}-{path.stat().st_size}.npy"
    if not out.exists():
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([str(TH / "env/tbdub/bin/python"), str(Path(__file__).with_name("faces.py")), str(path), str(out)], check=True, env={**os.environ, "CUDA_VISIBLE_DEVICES": ""})
    return np.load(out)

def back_and_forth(n, length):
    """Frame numbers that walk through a clip forwards and backwards, so that it can be shorter than the sound."""
    p = max(1, 2 * (n - 1)); return [i % p if i % p < n else p - i % p for i in range(length)]

class Clock:
    """Seconds per stage and the peak that torch took on the card."""
    def __init__(self): self.t = time.perf_counter(); self.stages = {}
    def lap(self, name):
        import torch
        if torch.cuda.is_available(): torch.cuda.synchronize()
        now = time.perf_counter(); self.stages[name] = round(self.stages.get(name, 0) + now - self.t, 2); self.t = now
        print(f"[{name}] {self.stages[name]} s, peak {torch.cuda.max_memory_reserved() / 2**20:.0f} MiB", flush=True)
    def report(self, out, frames, **more):
        import torch
        r = {"video_s": frames / FPS, "stages": self.stages, "torch_peak_mib": round(torch.cuda.max_memory_reserved() / 2**20), **more}
        Path(str(out) + ".json").write_text(json.dumps(r)); print(json.dumps(r), flush=True)

def no_xfuser():
    """FlashHead and LeapTalk import xfuser, which only several graphics cards need."""
    import sys, types
    for n in ("xfuser", "xfuser.core", "xfuser.core.distributed", "xfuser.core.long_ctx_attention"): sys.modules[n] = types.ModuleType(n)
    for f in ("get_sequence_parallel_rank", "get_sequence_parallel_world_size", "get_sp_group"): setattr(sys.modules["xfuser.core.distributed"], f, None)
    sys.modules["xfuser.core.long_ctx_attention"].xFuserLongContextAttention = object
