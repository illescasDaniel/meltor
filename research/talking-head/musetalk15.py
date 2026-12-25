"""MuseTalk 1.5 with MediaPipe in place of DWPose, S3FD and the face parser (their terms are less clear).
musetalk15.py <video> <audio> <out.mp4> [--batch 8] [--fp32] [--start frame] [--margin 10]"""
import argparse, sys
import numpy as np, cv2, torch
from common import *
sys.path.insert(0, str(TH / "src/MuseTalk"))
from diffusers import AutoencoderKL, UNet2DConditionModel
from transformers import WhisperModel
from musetalk.models.unet import PositionalEncoding
from musetalk.utils.audio_processor import AudioProcessor
from scipy.signal import savgol_filter
a = argparse.ArgumentParser(); a.add_argument("video"); a.add_argument("audio"); a.add_argument("out"); a.add_argument("--batch", type=int, default=8); a.add_argument("--fp32", action="store_true"); a.add_argument("--start", type=int, default=0); a.add_argument("--margin", type=int, default=10); a = a.parse_args()
torch.set_grad_enabled(False); clock = Clock(); dev, dt = "cuda", torch.float32 if a.fp32 else torch.float16; M = TH / "models"
frames = read(a.video)[a.start:]; pts = savgol_filter(landmarks(a.video)[a.start:], 9, 2, axis=0); H, W = frames.shape[1:3]
OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
def box(p):
    o = p[OVAL]; half, bottom = p[5, 1], o[:, 1].max(); return [int(o[:, 0].min()), int(max(0, 2 * half - bottom)), int(o[:, 0].max()), int(min(H, bottom + a.margin))]
boxes = [box(p) for p in pts]; clock.lap("faces")
whisper = WhisperModel.from_pretrained(M / "whisper-tiny", torch_dtype=dt).to(dev).eval(); ap = AudioProcessor(str(M / "whisper-tiny"))
f, length = ap.get_audio_feature(a.audio); heard = ap.get_whisper_chunk(f, dev, dt, whisper, length, fps=FPS); del whisper; heard = PositionalEncoding()(heard.float()).to(dt); n = len(heard); clock.lap("sound")
vae = AutoencoderKL.from_pretrained(M / "sd-vae-ft-mse", torch_dtype=dt).to(dev)
unet = UNet2DConditionModel(**json.loads((M / "musetalk/musetalkV15/musetalk.json").read_text())); unet.load_state_dict(torch.load(M / "musetalk/musetalkV15/unet.pth", map_location="cpu", weights_only=True, mmap=True)); unet = unet.to(dt).to(dev).eval(); clock.lap("load model")
order = back_and_forth(len(frames), n); faces = []
for at in range(0, n, a.batch):
    idx = order[at:at + a.batch]; c = np.stack([cv2.resize(frames[i][boxes[i][1]:boxes[i][3], boxes[i][0]:boxes[i][2]], (256, 256), interpolation=cv2.INTER_AREA) for i in idx])
    x = torch.from_numpy(c).to(dev).permute(0, 3, 1, 2).to(dt) / 127.5 - 1; half = x.clone(); half[:, :, 128:] = -1
    z = torch.cat([vae.encode(v).latent_dist.sample() * vae.config.scaling_factor for v in (half, x)], 1)
    y = vae.decode(unet(z, torch.zeros(1, device=dev, dtype=torch.long), encoder_hidden_states=heard[at:at + a.batch]).sample / vae.config.scaling_factor).sample
    faces.append(((y.float() + 1) * 127.5).clamp(0, 255).round().byte().permute(0, 2, 3, 1).cpu().numpy())
faces = np.concatenate(faces); clock.lap("generate")
def finish(i):
    j = order[i]; x0, y0, x1, y1 = boxes[j]; f = frames[j].copy(); s = (x1 - x0, y1 - y0); g = cv2.resize(faces[i], s, interpolation=cv2.INTER_CUBIC if s[0] > 256 else cv2.INTER_AREA)
    p = pts[j]; low = [q for q in OVAL if p[q, 1] > p[2, 1]]; hull = cv2.convexHull(np.concatenate([p[low], p[[2, 50, 280]]]).astype(np.float32))
    k = np.zeros((H, W), np.float32); cv2.fillConvexPoly(k, hull.astype(np.int32), 1); k = k[y0:y1, x0:x1]; r = max(2, s[0] // 45); k = cv2.dilate(k, np.ones((r, r))); k[:2] = k[-2:] = 0; k[:, :2] = k[:, -2:] = 0; k = cv2.GaussianBlur(k, (0, 0), r)[..., None]
    q = f[y0:y1, x0:x1]; q[:] = (g * k + q * (1 - k)).round(); return f
from concurrent.futures import ThreadPoolExecutor
w = Writer(a.out, W, H, a.audio)
with ThreadPoolExecutor(8) as ex:
    for f in ex.map(finish, range(n)): w.add(f)
w.close(); clock.lap("write"); clock.report(a.out, n, batch=a.batch, fp32=a.fp32)
