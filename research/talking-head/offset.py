"""offset.py <video> <wav>: second of the video's own sound where the wav starts (first and last 2 s apart, so another speed shows)."""
import subprocess, sys
import numpy as np
from scipy.signal import fftconvolve
load = lambda p: np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", p, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout, np.float32)
a, w = load(sys.argv[1]), load(sys.argv[2])
for at in np.linspace(0, len(w) / 16000 - 1.5, 5):
    b = w[int(at * 16000):][:16000 * 3 // 2]
    c = fftconvolve(a, b[::-1], mode="valid") / np.sqrt(np.maximum(1e-6, fftconvolve(a * a, np.ones_like(b), mode="valid")) * (b * b).sum())
    i = int(np.argmax(c)); print(f"wav {at:.2f} s = video {i / 16000:.4f} s (start {i / 16000 - at:.4f}), correlation {c[i]:.3f}")
