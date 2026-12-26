# SPDX-License-Identifier: Apache-2.0
# Adapted from TBDub (https://github.com/TaoLiveAIGC/TBDub, commit 19e18e4), which comes from X-Dub and DiffSynth-Studio.
# Changed for Meltor: only what the two-step student needs, weights in 8 bits that wait in RAM, plain PyTorch instead of einops
# and diffusers. The licence is in LICENSE-APACHE.
"""TBDub Student: draws a face of 512x512 pixels again so that its mouth says what is heard."""
import json
import struct

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

DIM, HEADS, BLOCKS, CHANNELS = 3072, 24, 30, 48
FRAMES, MOTION = 77, 5              # frames of one window; the first 5 repeat the end of the window before it
STRIDE = FRAMES - MOTION
LATENTS, SIDE = 20, 32              # one latent for the first frame, then one for every four


def attention(q, k, v, heads):
    split = lambda x: x.unflatten(2, (heads, -1)).transpose(1, 2)
    return F.scaled_dot_product_attention(split(q), split(k), split(v)).transpose(1, 2).flatten(2)


class RMSNorm(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.weight = nn.Parameter(torch.empty(dim))

    def forward(self, x):
        y = x.float()
        return (y * torch.rsqrt(y.pow(2).mean(-1, keepdim=True) + 1e-6)).to(x.dtype) * self.weight


class Lin(nn.Module):
    """A linear layer of a block. Its weights come from outside, as int8 with one scale per row."""
    def forward(self, x):
        return F.linear(x, self.w["weight.q"].to(x.dtype) * self.w["weight.s"].to(x.dtype), self.w["bias"])


def rotate(x, freqs):
    x = x.unflatten(2, (HEADS, -1))
    c = torch.view_as_complex(x.to(torch.float64).unflatten(3, (-1, 2)))
    return torch.view_as_real(c * freqs).flatten(3).flatten(2).to(x.dtype)


class Attention(nn.Module):
    def __init__(self):
        super().__init__()
        self.q, self.k, self.v, self.o, self.norm_q, self.norm_k = Lin(), Lin(), Lin(), Lin(), RMSNorm(DIM), RMSNorm(DIM)

    def forward(self, x, y, freqs=None):
        q, k = self.norm_q(self.q(x)), self.norm_k(self.k(y))
        if freqs is not None:
            q, k = rotate(q, freqs), rotate(k, freqs)
        return self.o(attention(q, k, self.v(y), HEADS))


class Block(nn.Module):
    def __init__(self):
        super().__init__()
        self.self_attn, self.cross_attn, self.audio_attn = Attention(), Attention(), Attention()
        self.norm1, self.norm2 = (nn.LayerNorm(DIM, eps=1e-6, elementwise_affine=False) for _ in range(2))
        self.norm3, self.norm4 = (nn.LayerNorm(DIM, eps=1e-6) for _ in range(2))
        self.ffn = nn.Sequential(Lin(), nn.GELU(approximate="tanh"), Lin())
        self.modulation = nn.Parameter(torch.empty(1, 6, DIM))

    def forward(self, x, context, sound, t, freqs):
        shift_a, scale_a, gate_a, shift_f, scale_f, gate_f = (m.squeeze(2) for m in (self.modulation + t).chunk(6, 2))
        y = self.norm1(x) * (1 + scale_a) + shift_a
        x = x + gate_a * self.self_attn(y, y, freqs)
        old, new = x.chunk(2, 1)  # the real picture, and the one that is drawn
        new = new + self.cross_attn(self.norm3(new), context)
        each = new.unflatten(1, (sound.shape[1], -1)).flatten(0, 1)  # every latent hears its own moment
        each = each + self.audio_attn(self.norm4(each), sound.flatten(0, 1))
        x = torch.cat([old, each.unflatten(0, (new.shape[0], -1)).flatten(1, 2)], 1)
        return x + gate_f * self.ffn(self.norm2(x) * (1 + scale_f) + shift_f)


class SoundAttention(nn.Module):
    def __init__(self, dim, heads=24):
        super().__init__()
        self.heads = heads
        self.to_q, self.to_k, self.to_v = (nn.Linear(dim, dim, bias=False) for _ in range(3))
        self.to_out = nn.ModuleList([nn.Linear(dim, dim)])

    def forward(self, x):
        return self.to_out[0](attention(self.to_q(x), self.to_k(x), self.to_v(x), self.heads))


class Gated(nn.Module):
    def __init__(self, a, b):
        super().__init__()
        self.proj = nn.Linear(a, 2 * b)

    def forward(self, x):
        x, gate = self.proj(x).chunk(2, -1)
        return x * F.gelu(gate)


class FeedForward(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.net = nn.ModuleList([Gated(dim, 4 * dim), nn.Identity(), nn.Linear(4 * dim, dim)])

    def forward(self, x):
        return self.net[2](self.net[0](x))


class Position(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.register_buffer("pe", torch.empty(1, 100, dim))

    def forward(self, x):
        return x + self.pe[:, :x.shape[1]]


class SoundLayer(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.norm1, self.pos_embed, self.attn = nn.LayerNorm(dim), Position(dim), SoundAttention(dim)
        self.norm2, self.ff = nn.LayerNorm(dim), FeedForward(dim)

    def forward(self, x):
        x = x + self.attn(self.pos_embed(self.norm1(x)))
        return x + self.ff(self.norm2(x))


class SoundEmbedding(nn.Module):
    def __init__(self, dim=1536):
        super().__init__()
        self.proj_in, self.layers, self.proj_out = nn.Linear(4096, dim), nn.ModuleList([SoundLayer(dim) for _ in range(4)]), nn.Linear(dim, DIM)

    def forward(self, x):
        y = self.proj_in(x.flatten(0, 1))
        for layer in self.layers:
            y = layer(y)
        return self.proj_out(y).unflatten(0, x.shape[:2])


class Head(nn.Module):
    def __init__(self):
        super().__init__()
        self.norm, self.head = nn.LayerNorm(DIM, eps=1e-6, elementwise_affine=False), nn.Linear(DIM, CHANNELS * 4)
        self.modulation = nn.Parameter(torch.empty(1, 2, DIM))

    def forward(self, x, t):
        shift, scale = (m.squeeze(2) for m in (self.modulation[None] + t[:, :, None]).chunk(2, 2))
        return self.head(self.norm(x) * (1 + scale) + shift)


class Around(nn.Module):
    """What is not in the blocks. It stays on the card."""
    def __init__(self):
        super().__init__()
        self.patch_embedding = nn.Conv3d(CHANNELS, DIM, (1, 2, 2), (1, 2, 2))
        self.text_embedding = nn.Sequential(nn.Linear(4096, DIM), nn.GELU(approximate="tanh"), nn.Linear(DIM, DIM))
        self.time_embedding = nn.Sequential(nn.Linear(256, DIM), nn.SiLU(), nn.Linear(DIM, DIM))
        self.time_projection = nn.Sequential(nn.SiLU(), nn.Linear(DIM, DIM * 6))
        self.audio_embedding, self.head = SoundEmbedding(), Head()


def rope(side):
    """Rotations for every place of the real picture and of the new one. The real one lies further down and to the right."""
    dim = DIM // HEADS

    def table(n):
        turns = 1.0 / (10000.0 ** (torch.arange(0, n, 2)[: n // 2].double() / n))
        angles = torch.outer(torch.arange(1024, dtype=torch.float64), turns)
        return torch.polar(torch.ones_like(angles), angles)
    time, place = table(dim - 2 * (dim // 3)), table(dim // 3)

    def at(shift):
        near, all_ = place[shift:shift + side], (LATENTS, side, side, -1)
        return torch.cat([time[:LATENTS, None, None].expand(all_), near[None, :, None].expand(all_), near[None, None].expand(all_)], 3)
    return torch.cat([at(side), at(0)]).flatten(0, 2)[:, None]


class Tensors:
    """A .safetensors file, one tensor at a time. The library maps the whole file, and that counts as memory of the process."""
    TYPES = {"BF16": torch.bfloat16, "F32": torch.float32, "I8": torch.int8}

    def __init__(self, path):
        self.file = open(path, "rb", buffering=0)
        n, = struct.unpack("<Q", self.file.read(8))
        self.start, self.names = 8 + n, {k: v for k, v in json.loads(self.file.read(n)).items() if k != "__metadata__"}

    def size(self, name):
        a, b = self.names[name]["data_offsets"]
        return b - a

    def view(self, name, raw):
        return raw.view(self.TYPES[self.names[name]["dtype"]]).view(self.names[name]["shape"])

    def read(self, name, out=None):
        """The tensor, in `out` if there is one: bytes of its size."""
        a, b = self.names[name]["data_offsets"]
        out = torch.empty(b - a, dtype=torch.uint8) if out is None else out
        view, at = memoryview(out.numpy()), 0
        self.file.seek(self.start + a)
        while at < b - a:
            got = self.file.readinto(view[at:])
            if not got:
                raise SystemExit("the file of the model ends early. Remove it and set it up again: npx meltor-plugin-talking-head remove")
            at += got
        return self.view(name, out)


def to_int8(source, target):
    """The weights of the blocks in 8 bits, with one scale per row; the rest as it is. One tensor in memory at a time."""
    tensors, header, parts, at = Tensors(source), {}, [], 0
    names = {torch_type: name for name, torch_type in Tensors.TYPES.items()}
    small = lambda k, t: k.startswith("blocks.") and k.endswith("weight") and len(t["shape"]) == 2
    for k, t in sorted(tensors.names.items()):
        rows, size = t["shape"], t["data_offsets"][1] - t["data_offsets"][0]
        for name, kind, shape, n in [(k + ".q", torch.int8, rows, rows[0] * rows[1]), (k + ".s", torch.float32, [rows[0], 1], rows[0] * 4)] if small(k, t) else [(k, Tensors.TYPES[t["dtype"]], rows, size)]:
            header[name] = {"dtype": names[kind], "shape": shape, "data_offsets": [at, at + n]}
            at += n
        parts.append(k)
    head = json.dumps(header, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 8)
    raw = lambda t: t.contiguous().view(torch.uint8).numpy().tobytes()
    with open(target, "wb") as f:
        f.write(struct.pack("<Q", len(head)) + head)
        for k in parts:
            t = tensors.read(k)
            if small(k, tensors.names[k]):
                w = t.float()
                scale = w.abs().amax(1, keepdim=True).clamp_min(1e-12) / 127
                f.write(raw((w / scale).round().clamp(-127, 127).to(torch.int8)))
                f.write(raw(scale))
            else:
                f.write(raw(t))


class Student:
    """The 30 blocks wait in RAM. Each crosses to the card while the one before it works."""
    def __init__(self, weights, prompt, device="cuda"):
        self.device, self.side = device, torch.cuda.Stream()
        self.tensors, self.blocks = Tensors(weights), []
        names, around = [[] for _ in range(BLOCKS)], {}
        for k in self.tensors.names:
            if k.startswith("blocks."):
                names[int(k.split(".", 2)[1])].append(k)
            else:
                around[k] = self.tensors.read(k).to(device)
        for all_ in names:  # each in one piece of memory that stays in its place, so the card fetches it by itself. pin_memory() would take a third more
            places, at = {}, 0
            for k in all_:
                places[k] = at, at + self.tensors.size(k)
                at += -(-self.tensors.size(k) // 64) * 64
            raw = torch.empty(at, dtype=torch.uint8)
            torch.cuda.cudart().cudaHostRegister(raw.data_ptr(), at, 0)  # without it all works too, only slower
            for k, (a, b) in places.items():
                self.tensors.read(k, raw[a:b])
            self.blocks.append((raw, places))
        with torch.device("meta"):
            self.net, self.block = Around(), Block()  # one block, which gets the weights of each in turn
        self.net.load_state_dict(around, assign=True)
        self.context = self.net.text_embedding(torch.load(prompt, map_location=device, weights_only=True).to(torch.bfloat16))
        self.freqs, self.ready = rope(SIDE // 2).to(device), {}

    def send(self, i):
        if i < BLOCKS and i not in self.ready:
            with torch.cuda.stream(self.side):
                self.ready[i] = self.blocks[i][0].to(self.device, non_blocking=True), self.side.record_event()

    def put(self, i, raw):
        layers = {}
        for whole, (a, b) in self.blocks[i][1].items():
            k, v = whole.split(".", 2)[2], self.tensors.view(whole, raw[a:b])
            name, _, end = k.partition(".weight.") if ".weight." in k else k.rpartition(".")
            layers.setdefault(name, {})[f"weight.{end}" if ".weight." in k else end] = v
        for name, own in layers.items():
            m = self.block.get_submodule(name)
            if isinstance(m, Lin):
                m.w = own
            else:
                for k, v in own.items():
                    setattr(m, k, nn.Parameter(v, requires_grad=False))

    def look(self, x, old, sound, time):
        """The direction from noise to the picture, for the latents `x` of the new picture."""
        net, places, half = self.net, (SIDE // 2) ** 2, LATENTS * (SIDE // 2) ** 2
        when = torch.zeros(2 * LATENTS, dtype=torch.float64, device=x.device)
        when[LATENTS + 2:] = time  # the real picture, and the end of the window before, are finished
        wave = torch.outer(when, torch.pow(10000, -torch.arange(128, dtype=torch.float64, device=x.device).div(128)))
        t = net.time_embedding(torch.cat([wave.cos(), wave.sin()], 1).to(x.dtype))
        t6 = net.time_projection(t).unflatten(1, (6, DIM))[None].repeat_interleave(places, 1)
        heard, y = net.audio_embedding(sound.to(x)), net.patch_embedding(torch.cat([old, x], 2)).flatten(2).transpose(1, 2)
        here = torch.cuda.current_stream()
        for i in range(BLOCKS):
            self.send(i)
            raw, sent = self.ready.pop(i)
            self.send(i + 1)
            here.wait_event(sent)
            raw.record_stream(here)
            self.put(i, raw)
            y = self.block(y, self.context, heard, t6, self.freqs)
        y = net.head(y[:, half:], t[None].repeat_interleave(places, 1)[:, half:]).view(1, LATENTS, SIDE // 2, SIDE // 2, 2, 2, CHANNELS)
        return y.permute(0, 6, 1, 2, 4, 3, 5).reshape(1, CHANNELS, LATENTS, SIDE, SIDE)

    def draw(self, old, motion, sound, seed):
        """Latents of one window. `old`: those of the real picture; `motion`: the last two of the window before."""
        x = torch.randn((1, CHANNELS, LATENTS, SIDE, SIDE), generator=torch.Generator("cpu").manual_seed(seed)).to(self.device, torch.bfloat16)
        x[:, :, :2] = motion
        for now, following in ((1.0, 0.5), (0.5, 0.0)):
            x = x + self.look(x, old, sound, now * 1000) * (following - now)
            x[:, :, :2] = motion
        for edge in (0, -1):  # the border is the real picture's, so that no seam shows
            x[:, :, 2:, edge], x[:, :, 2:, :, edge] = old[:, :, 2:, edge], old[:, :, 2:, :, edge]
        return x


# What is heard: four layers of HuBERT, 50 times a second.

def hear(folder, sound, device="cuda", piece=60, around=2, rate=16000):
    """Features of `sound` (16 kHz, mean 0 and variance 1, with silence at its end), as [time, layer, 1024]. Long sound goes in pieces."""
    from transformers import HubertConfig, HubertModel
    config = HubertConfig.from_pretrained(folder)
    config.num_hidden_layers = 13  # of 24: layers 9 to 12 are used
    model = HubertModel(config)
    names, wanted = {"weight_g": "parametrizations.weight.original0", "weight_v": "parametrizations.weight.original1"}, model.state_dict()
    renamed = lambda k: k[: k.rfind(".") + 1] + names.get(k[k.rfind(".") + 1:], k[k.rfind(".") + 1:])
    model.load_state_dict({renamed(k): v for k, v in torch.load(f"{folder}/pytorch_model.bin", map_location="cpu", weights_only=True).items() if renamed(k) in wanted})
    model = model.to(device).eval()
    out = []
    for a in range(0, len(sound), piece * rate):
        before, end = min(a, around * rate), a + piece * rate
        last = end >= len(sound) - rate  # no piece shorter than a second
        x = torch.from_numpy(sound[a - before:None if last else end + around * rate].astype(np.float32))[None].to(device)
        y = torch.stack(model(x, output_hidden_states=True).hidden_states[9:13], 2)[0].float().cpu()[before // 320:]
        out.append(y if last else y[:piece * 50])
        if last:
            break
    return torch.cat(out)


def moments(heard, first):
    """What each latent of a window hears that starts at frame `first`: [1, 20, 8, 4096]."""
    at = [[2 * first + k for k in range(-6, 2)]] + [[2 * (first + 4 * i + 1) + k for k in range(8)] for i in range(LATENTS - 1)]
    return heard[torch.tensor(at).clamp(0, len(heard) - 1)].transpose(2, 3).flatten(2)[None]


# Where the face is: a square around it that hardly moves.

def _odd(n, size, least):
    n = max(least, min(n, size) - (min(n, size) % 2 == 0))
    return n if n <= size else size - (size % 2 == 0)


def _mean(x, n):
    """The mean of n neighbours, of fewer at the ends."""
    total, i = np.concatenate([np.zeros((1, *x.shape[1:])), np.cumsum(x, 0, dtype=np.float64)]), np.arange(len(x))
    a, b = np.maximum(0, i - n // 2), np.minimum(len(x), i + n // 2 + 1)
    return (total[b] - total[a]) / (b - a).reshape(-1, *[1] * (x.ndim - 1))


def _savgol(x, n, mode):
    """Savitzky-Golay: the middle of a parabola through n neighbours."""
    if n < 3:
        return x
    k = np.arange(n) - n // 2
    kernel = np.linalg.pinv(np.stack([np.ones(n), k, k * k], 1))[0]
    padded = np.pad(x, [(n // 2, n // 2)] + [(0, 0)] * (x.ndim - 1), mode=mode)
    return np.tensordot(np.lib.stride_tricks.sliding_window_view(padded, n, 0), kernel, (-1, 0))


def squares(points, width, height):
    """`points`: [frame, point, xy] in pixels. For every frame a square [x0, y0, x1, y1] in whole pixels."""
    n, limit, p = len(points), np.array([width, height], np.float64), points.astype(np.float64)
    if n >= 5:
        for i in range(5):
            p = _savgol(p, _odd(_odd(15, n, 5) + 4 * i, n, 5), "reflect")
    for k in (17, 7):
        p = _mean(p, min(k, n))
    p = np.clip(p, 0, limit)
    low, high = p.min(1), p.max(1)

    def inside(centre, side):
        side = np.minimum(side, limit.min())[:, None]
        a = np.clip(centre - side / 2, 0, limit - side)
        return np.concatenate([a, a + side], 1)
    box = _mean(inside((low + high) / 2, (high - low).max(1) * 1.45), min(7, n))
    around, side = np.concatenate([box[:, :2].min(0), box[:, 2:].max(0)]), box[:, 2] - box[:, 0]
    still = (np.abs(box - around) <= np.tile(around[2:] - around[:2], 2) * 0.16).all()
    box = _mean(box, 5)
    if still:  # one square for all frames
        a, b = box[:, :2].min(0), box[:, 2:].max(0)
        box = np.repeat(inside(((a + b) / 2)[None], np.array([(b - a).max()])), n, 0)
    else:  # it follows the face, in one size unless the face comes nearer
        smooth = lambda x: _mean(_mean(_mean(_savgol(_mean(x, 15), _odd(25, n, 3), "edge"), 11), 7), 3)
        steady = (np.abs(side - side.mean()) <= side.mean() * 0.1).all()
        side = box[:, 2] - box[:, 0]
        box = inside(smooth((box[:, :2] + box[:, 2:]) / 2), np.full(n, side.max()) if steady else smooth(side[:, None])[:, 0])
    return np.concatenate([np.maximum(0, np.floor(box[:, :2] + 1e-6)), np.minimum(limit, np.ceil(box[:, 2:] - 1e-6))], 1).astype(int)


if __name__ == "__main__":
    import sys
    to_int8(*sys.argv[1:])
