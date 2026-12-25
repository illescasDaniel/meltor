"""LatentSync 1.5 (256) or 1.6 (512) with MediaPipe in place of InsightFace, one frame at a time through the VAE and the two guidance passes after each other.
latentsync16.py <video> <audio> <out.mp4> [--model latentsync16] [--size 512] [--steps 20] [--guidance 1.5] [--start frame]"""
import argparse, os, sys
import numpy as np, cv2, torch
from common import *
a = argparse.ArgumentParser(); a.add_argument("video"); a.add_argument("audio"); a.add_argument("out"); a.add_argument("--model", default="latentsync16"); a.add_argument("--size", type=int, default=512); a.add_argument("--steps", type=int, default=20); a.add_argument("--guidance", type=float, default=1.5); a.add_argument("--start", type=int, default=0); a.add_argument("--window", type=int, default=16); a.add_argument("--together", action="store_true"); a = a.parse_args()
a.video, a.audio, a.out = map(os.path.abspath, (a.video, a.audio, a.out)); os.chdir(TH / "src/LatentSync"); sys.path.insert(0, ".")
from diffusers import AutoencoderKL, DDIMScheduler
from omegaconf import OmegaConf
from scipy.signal import savgol_filter
from latentsync.models.unet import UNet3DConditionModel
from latentsync.whisper.audio2feature import Audio2Feature
torch.set_grad_enabled(False); clock = Clock(); dev, dt, S = "cuda", torch.float16, a.size; M = TH / "models"
frames = read(a.video)[a.start:]; pts = savgol_filter(landmarks(a.video)[a.start:], 9, 2, axis=0); H, W = frames.shape[1:3]
ratio = S / 256 * 2.8; goal = np.array([[17, 20], [58, 20], [37.5, 40]]) * ratio; size = (int(75 * ratio), int(100 * ratio))
def warp(p):
    q = np.stack([p[[70, 63, 105, 66, 107, 46, 53, 52, 65, 55]].mean(0), p[[300, 293, 334, 296, 336, 276, 283, 282, 295, 285]].mean(0), p[[5, 1, 49, 279]].mean(0)]).astype(np.float64)
    c1, c2 = q.mean(0), goal.mean(0); x, y = q - c1, goal - c2; s1, s2 = x.std(ddof=1), y.std(ddof=1); U, _, V = np.linalg.svd((x / s1).T @ (y / s2)); R = V.T @ U.T
    if np.linalg.det(R) < 0: V[-1] *= -1; R = V.T @ U.T
    m = np.concatenate([s2 / s1 * R, (c2 - s2 / s1 * R @ c1)[:, None]], 1); m[:, 2] += (y / s2)[2] - (x / s1)[2]; return np.diag([S / size[0], S / size[1]]) @ m
mats = [warp(p) for p in pts]; clock.lap("faces")
ear = Audio2Feature(str(M / "latentsync16/whisper/tiny.pt"), dev, num_frames=16); heard = ear.feature2chunks(ear.audio2feat(a.audio), FPS); n = min(len(heard), int(len(sound(a.audio)) / 16000 * FPS)); heard = torch.stack(heard[:n]); del ear; clock.lap("sound")
vae = AutoencoderKL.from_pretrained(M / "sd-vae-ft-mse", torch_dtype=dt).to(dev); cfg = OmegaConf.load("configs/unet/stage2_512.yaml")
unet = UNet3DConditionModel.from_config(OmegaConf.to_container(cfg.model))
sd = torch.load(M / a.model / "latentsync_unet.pt", map_location="cpu", weights_only=True, mmap=True); print(unet.load_state_dict(sd.get("state_dict", sd), strict=False)); del sd; unet = unet.to(dt).to(dev).eval(); clock.lap("load model")
mask = cv2.resize(cv2.imread("latentsync/utils/mask.png"), (S, S), interpolation=cv2.INTER_LANCZOS4)[..., 0].astype(np.float32) / 255; mt = torch.from_numpy(mask).to(dev, dt)[None, None]
k = vae.config.scaling_factor; order = back_and_forth(len(frames), n); g = torch.Generator(dev).manual_seed(1247); noise = torch.randn((1, 4, 1, S // 8, S // 8), generator=g, device=dev, dtype=dt); s = DDIMScheduler.from_pretrained("configs"); faces = []
enc = lambda x: torch.cat([vae.encode(v[None]).latent_dist.sample(g) for v in x]).mul(k).transpose(0, 1)[None]; small = torch.nn.functional.interpolate(mt, size=(S // 8, S // 8))
for at in range(0, n, a.window):
    idx = order[at:at + a.window]; f = len(idx); pad = idx + [idx[-1]] * (a.window - f)
    c = np.stack([cv2.warpAffine(frames[i], mats[i], (S, S), flags=cv2.INTER_AREA, borderMode=cv2.BORDER_REPLICATE) for i in pad]); x = torch.from_numpy(c).to(dev).permute(0, 3, 1, 2).to(dt) / 127.5 - 1
    h = heard[at:at + a.window].to(dev, dt); h = torch.cat([h, h[-1:].repeat(a.window - f, 1, 1)]); fixed = torch.cat([small.expand(a.window, 1, -1, -1).transpose(0, 1)[None], enc(x * mt), enc(x)], 1); z = noise.repeat(1, 1, a.window, 1, 1); s.set_timesteps(a.steps, device=dev)
    for t in s.timesteps:
        q = torch.cat([z, fixed], 1)
        if a.guidance <= 1: e = unet(q, t, encoder_hidden_states=h).sample
        elif a.together: u, e = unet(torch.cat([q, q]), t, encoder_hidden_states=torch.cat([torch.zeros_like(h), h])).sample.chunk(2); e = u + a.guidance * (e - u)
        else: u = unet(q, t, encoder_hidden_states=torch.zeros_like(h)).sample; e = u + a.guidance * (unet(q, t, encoder_hidden_states=h).sample - u)
        z = s.step(e, t, z).prev_sample
    y = torch.cat([vae.decode(v[None] / k).sample for v in z[0].transpose(0, 1)[:f]]); y = y * (1 - mt) + x[:f] * mt; faces.append(((y.float() + 1) * 127.5).clamp(0, 255).round().byte().permute(0, 2, 3, 1).cpu().numpy())
faces = np.concatenate(faces); clock.lap("generate")
soft = cv2.GaussianBlur(cv2.erode(1 - mask, np.ones((S // 40,) * 2)), (0, 0), S / 60); soft[:4] = soft[-4:] = 0; soft[:, :4] = soft[:, -4:] = 0
def finish(i):
    j = order[i]; m = mats[j].astype(np.float32); f = frames[j]; o = dict(flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE); g = cv2.warpAffine(faces[i], m, (W, H), **o); q = cv2.warpAffine(soft, m, (W, H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)[..., None]
    return (g * q + f * (1 - q)).round().clip(0, 255).astype(np.uint8)
from concurrent.futures import ThreadPoolExecutor
w = Writer(a.out, W, H, a.audio)
with ThreadPoolExecutor(8) as ex:
    for at in range(0, n, 64):
        for f in ex.map(finish, range(at, min(n, at + 64))): w.add(f)
w.close(); clock.lap("write"); clock.report(a.out, n, model=a.model, size=S, steps=a.steps, guidance=a.guidance)
