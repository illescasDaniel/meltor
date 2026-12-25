"""TBDub Student (Wan 2.2 5B, two steps) for a small graphics card.
tbdub.py <video> <audio> <out.mp4> [--weights bf16|int8] [--resident N] [--steps 2] [--seed 42] [--start frame] [--audio-scale 1.0: more follows the sound more, at twice the time] [--encoder wan|taew2_2] [--decoder wan|taew2_2|taew2_2_super]
The 30 blocks wait in RAM and cross to the card one ahead of their use; N of them stay there. Everything else loads only while it is needed."""
import argparse, sys
import numpy as np, cv2, torch
import torch.nn as nn, torch.nn.functional as F
from common import *
sys.path[:0] = [str(TH / "src/TBDub"), str(TH / "src/taehv")]
from safetensors import safe_open
from safetensors.torch import load_file
from diffsynth.configs.model_configs import MODEL_CONFIGS
from diffsynth.models.tbdub_dit import TBDubDiT
from diffsynth.models.wan_video_vae import WanVideoVAE38, CausalConv3d
from diffsynth.pipelines.tbdub import model_fn_wan_video, replace_latent_borders
from diffsynth.thirdparties.audio_processor import HubertProcessor
from diffsynth.diffusion.flow_match import FlowMatchScheduler
from diffsynth.core.loader.model import load_model
from diffsynth.core.vram.initialization import skip_model_initialization
from diffsynth.models.wan_video_vae import unpatchify
import preprocessing as pre
from strips import in_strips
a = argparse.ArgumentParser(); a.add_argument("video"); a.add_argument("audio"); a.add_argument("out")
a.add_argument("--weights", default="int8"); a.add_argument("--resident", type=int, default=0); a.add_argument("--steps", type=int, default=2); a.add_argument("--seed", type=int, default=42); a.add_argument("--start", type=int, default=0); a.add_argument("--audio-scale", type=float, default=1.0); a.add_argument("--encoder", default="wan"); a.add_argument("--decoder", default="wan")
a = a.parse_args()
M, dev, bf = TH / "models/tbdub", "cuda", torch.bfloat16
torch.set_grad_enabled(False); clock = Clock()

wav = sound(a.audio); n = int(len(wav) / 16000 * FPS); CLIP, MOTION, STRIDE = 77, 5, 72; clips = max(1, -(-n // STRIDE))
frames = read(a.video, start=a.start, count=clips * STRIDE); pts = landmarks(a.video)[a.start:][:len(frames)]; H, W = frames.shape[1:3]
boxes = pre.build_face_bbox_from_landmarks(pts / np.array([W, H], np.float32), W, H); boxes, _ = pre.process_bbox(boxes, W, H, force_fix=False)
order = back_and_forth(len(frames), clips * STRIDE)
crop = lambda i: cv2.resize(frames[i][boxes[i][1]:boxes[i][3], boxes[i][0]:boxes[i][2]], (512, 512), interpolation=cv2.INTER_AREA if boxes[i][2] - boxes[i][0] > 512 else cv2.INTER_CUBIC)
ref = np.stack([crop(i) for i in order]); model_ref = np.concatenate([np.repeat(ref[:1], MOTION, 0), ref]); clock.lap("faces")

hub = HubertProcessor(model_path=str(M / "hubert-large-ll60k"), num_frames=CLIP, embedding_num_layers=4, device=dev, layer_indices=(9, 10, 11, 12)).eval()
feat = hub.audio2feat(str(Path(a.audio).resolve()), use_cache=False)
audio = [hub.crop_overlap_audio_window(feat, c * STRIDE - MOTION)[None].to(bf) for c in range(clips)]; del hub; torch.cuda.empty_cache(); clock.lap("sound")


def small(name):
    """TAEHV, the small stand-in for the Wan VAE."""
    from taehv import TAEHV
    return TAEHV(str(TH / f"models/taehv/{name}.pth")).to(dev, bf).eval()
if "wan" in (a.encoder, a.decoder): vae = load_model(WanVideoVAE38, str(M / "Wan2.2_VAE.safetensors"), torch_dtype=bf, device=dev, state_dict_converter=lambda s: {"model." + k: v for k, v in s.items()}); in_strips(vae, CausalConv3d)
px = lambda x: torch.from_numpy(np.ascontiguousarray(x)).to(dev).to(bf).permute(3, 0, 1, 2)[None] * (2 / 255) - 1
if a.encoder == "wan": encode = lambda x: vae.encode(px(x), device=dev).to(bf)
else: tae = small(a.encoder); encode = lambda x: tae.encode_video((px(x).transpose(1, 2) + 1) / 2, parallel=False, show_progress_bar=False).transpose(1, 2)
refs = [encode(model_ref[c * STRIDE:c * STRIDE + CLIP]) for c in range(clips)]; motion = encode(model_ref[:MOTION]); encode = tae = None
if "wan" in (a.encoder, a.decoder): vae.to("cpu")
torch.cuda.empty_cache(); clock.lap("encode")


class Lin(nn.Module):
    """A linear layer whose weights are put there from outside, as bfloat16 or as int8 with a scale per row."""
    def forward(self, x):
        w = self.w.get("weight"); return F.linear(x, w if w is not None else self.w["weight.q"].to(x.dtype) * self.w["weight.s"].to(x.dtype), self.w["bias"])

class Streamed:
    """Blocks in pinned RAM. use(i) returns block i with its weights on the card and has started to send block i + 1."""
    def __init__(self, blocks, tensors, resident):
        self.blocks, self.side, self.ready = blocks, torch.cuda.Stream(), {}; self.resident = resident
        self.ram = [{k: (v.to(dev) if i < resident else v.pin_memory()) for k, v in t.items()} for i, t in enumerate(tensors)]
    def send(self, i):
        if i in self.ready or i >= len(self.blocks): return
        if i < self.resident: self.ready[i] = (self.ram[i], None); return
        with torch.cuda.stream(self.side): w = {k: v.to(dev, non_blocking=True) for k, v in self.ram[i].items()}; self.ready[i] = (w, self.side.record_event())
    def put(self, i, w):
        for name, m in self.blocks[i].named_modules():
            own = {k[len(name) + 1:]: v for k, v in w.items() if k.rpartition(".")[0] == name or k.startswith(name + ".weight.")} if name else {}
            if isinstance(m, Lin): m.w = own
            elif own:
                for k, v in own.items(): setattr(m, k, nn.Parameter(v, requires_grad=False))
        self.blocks[i].modulation = nn.Parameter(w["modulation"], requires_grad=False)
    def __iter__(self):
        for i, b in enumerate(self.blocks):
            self.send(i); w, ev = self.ready.pop(i); self.send(i + 1)
            if ev is not None:
                torch.cuda.current_stream().wait_event(ev)
                for v in w.values(): v.record_stream(torch.cuda.current_stream())
            self.put(i, w); yield b
            if i >= self.resident:
                for m in b.modules():
                    if isinstance(m, Lin): m.w = None

with skip_model_initialization(): dit = TBDubDiT(**next(c for c in MODEL_CONFIGS if c["model_name"] == "wan_video_dit")["extra_kwargs"])
path = M / ("tbdub_student.safetensors" if a.weights == "bf16" else "tbdub_student_int8.safetensors")
blocks = [dict() for _ in dit.blocks]
with safe_open(str(path), "pt") as f:
    rest = {}
    for k in f.keys():
        if k.startswith("blocks."): _, i, name = k.split(".", 2); blocks[int(i)][name] = f.get_tensor(k)
        else: rest[k] = f.get_tensor(k).to(dev)
body = dit.blocks; dit.blocks = nn.ModuleList(); dit.load_state_dict(rest, assign=True); del rest
for b in body:
    for name, m in list(b.named_modules()):
        if isinstance(m, nn.Linear): parent, _, leaf = name.rpartition("."); setattr(b.get_submodule(parent), leaf, Lin()) if not leaf.isdigit() else b.get_submodule(parent).__setitem__(int(leaf), Lin())
del dit.blocks; stream = Streamed(body, blocks, a.resident); del blocks; object.__setattr__(dit, "blocks", stream)
clock.lap("load model")

prompt = torch.load(M / "null_prompt_emb.pt", map_location=dev, weights_only=True).to(bf)
s = FlowMatchScheduler("Wan"); s.set_timesteps(a.steps, denoising_strength=1.0, shift=1.0); parts = []
for c in range(clips):
    x = torch.randn((1, 48, 20, 32, 32), generator=torch.Generator("cpu").manual_seed(a.seed + c)).to(dev, bf); x[:, :, :2] = motion
    for i, t in enumerate(s.timesteps):
        look = lambda heard: model_fn_wan_video(dit, latents=x, timestep=t[None].to(dev, bf), ref_latents=refs[c], context=prompt, audio_feats=heard, motion_latents=motion, use_motion_latents=True)
        heard = audio[c].to(dev); v = look(heard)
        if a.audio_scale != 1: deaf = look(torch.zeros_like(heard)); v = deaf + a.audio_scale * (v - deaf)
        x = s.step(v, s.timesteps[i], x); x[:, :, :2] = motion
    x = replace_latent_borders(x, refs[c], start_frame=2, border_width=1); x[:, :, :2] = motion
    parts.append(x if c == 0 else x[:, :, 2:]); motion = x[:, :, -2:].clone()
stream.ram.clear(); stream.ready.clear(); del stream, dit, body; torch.cuda.empty_cache(); torch._C._host_emptyCache(); clock.lap("generate")

# The decoder keeps its own short memory, so the frames can leave the card one latent at a time.
z, video = torch.cat(parts, 2), []
if a.decoder == "wan":
    vae.to(dev); m = vae.model; m.clear_cache()
    z = z / vae.scale[1].to(z).view(1, -1, 1, 1, 1) + vae.scale[0].to(z).view(1, -1, 1, 1, 1); z = m.conv2(z)
    for i in range(z.shape[2]):
        m._conv_idx = [0]
        o, m._feat_map, m._conv_idx = m.decoder(z[:, :, i:i + 1], feat_cache=m._feat_map, feat_idx=m._conv_idx, **({"first_chunk": True} if i == 0 else {}))
        video.append(((unpatchify(o, patch_size=2)[0].float().clamp(-1, 1) + 1) * 127.5).round().byte().permute(1, 2, 3, 0).cpu().numpy())
else:
    from taehv import StreamingTAEHV
    t = StreamingTAEHV(small(a.decoder)); keep = lambda f: video.append((f[0].float() * 255).round().byte().permute(0, 2, 3, 1).cpu().numpy())
    for i in range(z.shape[2]):
        f = t.decode(z[:, :, i:i + 1].transpose(1, 2))
        while f is not None: keep(f); f = t.decode()
video = np.concatenate(video)[MOTION:][:n]; clock.lap("decode")

def finish(i):
    """Colour of the source crop, then a soft border, then back into the frame."""
    j = order[i]; lab = lambda x: cv2.cvtColor(x.astype(np.float32) / 255, cv2.COLOR_RGB2LAB); g, r = lab(video[i]), lab(ref[i])
    g = (g - g.mean((0, 1))) * (r.std((0, 1)) / g.std((0, 1))) + r.mean((0, 1)); g = cv2.cvtColor(g.astype(np.float32), cv2.COLOR_LAB2RGB).clip(0, 1) * 255
    k = np.zeros((512, 512), np.float32); k[40:-40, 40:-40] = 1; k = cv2.GaussianBlur(k, (0, 0), 12)
    x0, y0, x1, y1 = boxes[j]; size = (x1 - x0, y1 - y0); k = cv2.resize(k, size)[..., None]; g = cv2.resize(g, size, interpolation=cv2.INTER_CUBIC if size[0] > 512 else cv2.INTER_AREA)
    f = frames[j].copy(); p = f[y0:y1, x0:x1]; p[:] = (g * k + p * (1 - k)).round().clip(0, 255); return f
from concurrent.futures import ThreadPoolExecutor
w = Writer(a.out, W, H, a.audio)
with ThreadPoolExecutor(8) as ex:
    for at in range(0, n, 64):
        for f in ex.map(finish, range(at, min(n, at + 64))): w.add(f)
w.close(); clock.lap("write"); clock.report(a.out, n, weights=a.weights, resident=a.resident, steps=a.steps, audio_scale=a.audio_scale, encoder=a.encoder, decoder=a.decoder)
